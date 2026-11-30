import {
  and,
  asc,
  bookings,
  db as defaultDb,
  eq,
  events,
  inArray,
  isNotNull,
  lte,
  ne,
  notInArray,
  organizationMembers,
  organizations,
  or,
  payments,
  sql,
  type Booking,
  type Event,
} from '@volley-time/db'

import { AUDIT_ACTIONS } from '../audit/actions'
import { auditService } from '../audit/service'
import { EventNotFoundError } from '../events/errors'
import { orgNotDeletedSql } from '../organization-lifecycle/live'
import {
  actorUserId,
  getDb,
  inTransaction,
  systemContext,
  type ServiceContext,
} from '../shared/context'

import {
  AlreadyBookedError,
  AttendanceTooEarlyError,
  AttendanceWindowClosedError,
  BookingNotFoundError,
  EventNotBookableError,
  MultiSeatDisabledError,
  WalkInNotMemberError,
} from './errors'
import { isMultiSeatEnabled } from './multi-seat-capability'
import { SaveAttendanceInput, type AttendanceMark } from './schemas'

/** Отметка открыта всем, кто вправе, с начала события до +24 ч; потом — только управляющим. */
export const ATTENDANCE_WINDOW_MS = 24 * 3600_000
/** Записи, которые отмечаются в `marks` (как в 5.13.4). */
const MARKABLE_STATUSES = ['confirmed', 'attended', 'no_show'] as const
type AttendanceSource = NonNullable<Booking['attendanceSource']>
type DbOrTx = ReturnType<typeof getDb>

export interface AttendanceRow {
  bookingId: number
  userId: number
  status: 'attended' | 'no_show'
  attendance: { seats: AttendanceMark[]; source: AttendanceSource; markedAt: string }
}

export interface AttendanceSaved {
  saved: number
  bookings: AttendanceRow[]
}

/** Сводный статус записи: хотя бы одно место пришло (вовремя или опоздав) — посещение. */
export function bookingStatusOf(seats: readonly AttendanceMark[]): 'attended' | 'no_show' {
  return seats.some((s) => s !== 'no_show') ? 'attended' : 'no_show'
}

interface SavedMark {
  bookingId: number
  userId: number
  status: 'attended' | 'no_show'
  seats: AttendanceMark[]
  source: AttendanceSource
  previous: Booking['status'] | null
}

/** Записать `attendance.saved` (P-09 и гипотезы читают журнал): одна запись на пакет. */
async function recordSaved(
  ctx: ServiceContext,
  orgId: number,
  eventId: number,
  source: 'manual' | 'auto',
  marks: SavedMark[],
) {
  await auditService.record(ctx, {
    organizationId: orgId,
    action: AUDIT_ACTIONS.ATTENDANCE_SAVED,
    entityType: 'event',
    entityId: eventId,
    newValue: { source, marks },
  })
}

function assertMarkableEvent(event: Event) {
  if (event.status === 'cancelled') throw new EventNotBookableError('cancelled')
  // черновик игроки не видят: отмечать на нём некого
  if (event.status === 'draft') throw new EventNotBookableError('draft')
  if (event.priceMode === 'split' && !event.pricingSettledAt)
    throw new EventNotBookableError('pricing not settled')
}

/**
 * Посещаемость события (30.2.1, P-19): отметки «пришёл / опоздал / не пришёл» по записи и по
 * каждому месту, «пришёл без записи» и автоматический no-show. Деньги не меняются: отметка не
 * создаёт, не списывает и не возвращает оплату. Права (управляющий или тренер события) проверяет
 * вызывающий; окно отметки — здесь, по флагу `manager`.
 */
export const attendanceService = {
  /**
   * Сохранить пакет отметок в одной транзакции под блокировкой события (тот же ключ, что у записи
   * и отмены): ошибка любой строки — ничего не сохраняется; повторная отметка перезаписывает места
   * и автора; параллельные отметки сериализуются, побеждает последняя.
   */
  async save(
    ctx: ServiceContext,
    orgId: number,
    eventId: number,
    input: unknown,
    opts: { manager: boolean; now?: Date },
  ): Promise<AttendanceSaved> {
    const data = SaveAttendanceInput.parse(input)
    const now = opts.now ?? new Date()
    return inTransaction(ctx, async (txCtx) => {
      const db = getDb(txCtx)
      await db.execute(sql`SELECT pg_advisory_xact_lock(${eventId})`)
      const event = await db.query.events.findFirst({
        where: and(eq(events.id, eventId), eq(events.organizationId, orgId)),
      })
      if (!event) throw new EventNotFoundError(eventId)
      assertMarkableEvent(event)
      if (event.startsAt > now) throw new AttendanceTooEarlyError()
      if (!opts.manager && now.getTime() > event.startsAt.getTime() + ATTENDANCE_WINDOW_MS)
        throw new AttendanceWindowClosedError()

      const author = actorUserId(txCtx)
      const saved: SavedMark[] = []
      const write = async (
        booking: Pick<Booking, 'id' | 'userId' | 'status'>,
        seats: AttendanceMark[],
        source: AttendanceSource,
        extra: Partial<typeof bookings.$inferInsert> = {},
      ) => {
        const status = bookingStatusOf(seats)
        await db
          .update(bookings)
          .set({
            ...extra,
            status,
            // очередная часть мест после начала события уже не продвигается
            waitlistSeats: 0,
            attendanceSeats: seats,
            attendanceSource: source,
            attendanceMarkedByUserId: author,
            attendanceMarkedAt: now,
            updatedAt: now,
          })
          .where(eq(bookings.id, booking.id))
        saved.push({
          bookingId: booking.id,
          userId: booking.userId,
          status,
          seats,
          source,
          previous: booking.status,
        })
      }

      // marks — записи этого события этой группы
      if (data.marks.length > 0) {
        const ids = data.marks.map((m) => m.bookingId)
        const rows = await db
          .select({
            id: bookings.id,
            userId: bookings.userId,
            status: bookings.status,
            seats: bookings.seats,
            source: bookings.attendanceSource,
            paymentStatus: payments.status,
          })
          .from(bookings)
          .leftJoin(
            payments,
            and(eq(payments.id, bookings.paymentId), eq(payments.bookingId, bookings.id)),
          )
          .where(
            and(
              inArray(bookings.id, ids),
              eq(bookings.eventId, eventId),
              eq(bookings.organizationId, orgId),
            ),
          )
        if (rows.length !== ids.length) throw new BookingNotFoundError(ids.join(','))
        const byId = new Map(rows.map((r) => [r.id, r]))
        for (const m of data.marks) {
          const r = byId.get(m.bookingId)!
          if (
            !(MARKABLE_STATUSES as readonly string[]).includes(r.status) ||
            (event.priceMode === 'split' && r.paymentStatus !== 'succeeded')
          )
            throw new EventNotBookableError('cannot mark attendance for this booking')
          const seats = 'seats' in m ? m.seats : Array<AttendanceMark>(r.seats).fill(m.status)
          if (seats.length !== r.seats)
            throw new EventNotBookableError('seat marks must match booking seats')
          await write(r, seats, r.source === 'walk_in' ? 'walk_in' : 'manual')
        }
      }

      // walkIns — «пришёл без записи»: запись задним числом без платежа, абонемента и доли
      if (data.walkIns.length > 0) {
        const userIds = data.walkIns.map((w) => w.userId)
        const members = await db
          .select({ userId: organizationMembers.userId })
          .from(organizationMembers)
          .where(
            and(
              eq(organizationMembers.organizationId, orgId),
              inArray(organizationMembers.userId, userIds),
              eq(organizationMembers.status, 'active'),
            ),
          )
        if (members.length !== userIds.length) throw new WalkInNotMemberError()
        // несколько мест — та же возможность, что у записи (ADR v3, правила совместимости)
        if (
          data.walkIns.some((w) => (w.seats ?? 1) > 1) &&
          !isMultiSeatEnabled(process.env.EVENT_MULTI_SEAT_ENABLED)
        )
          throw new MultiSeatDisabledError()
        const existing = await db
          .select()
          .from(bookings)
          .where(and(eq(bookings.eventId, eventId), inArray(bookings.userId, userIds)))
        const byUser = new Map(existing.map((b) => [b.userId, b]))
        // запись задним числом — вне расчёта денег (D-14 и 30.2.1 «Не делать»)
        const detached = {
          method: 'cash' as const,
          subscriptionId: null,
          paymentId: null,
          allocatedAmount: null,
        }
        for (const w of data.walkIns) {
          const b = byUser.get(w.userId)
          if (!b) {
            const seatCount = w.seats ?? 1
            const [created] = await db
              .insert(bookings)
              .values({
                eventId,
                userId: w.userId,
                organizationId: orgId,
                status: 'attended',
                ...detached,
                seats: seatCount,
                bookedAt: now,
                confirmedAt: now,
              })
              .returning({ id: bookings.id, userId: bookings.userId })
            await write(
              { ...created!, status: 'attended' },
              Array<AttendanceMark>(seatCount).fill(w.status),
              'walk_in',
            )
            saved.at(-1)!.previous = null
            continue
          }
          if (b.status !== 'cancelled' && b.status !== 'waitlisted') throw new AlreadyBookedError()
          const seatCount = w.seats ?? (b.status === 'waitlisted' ? b.seats : 1)
          await write(b, Array<AttendanceMark>(seatCount).fill(w.status), 'walk_in', {
            ...detached,
            seats: seatCount,
            cancelledAt: null,
            confirmedAt: now,
          })
        }
      }

      await recordSaved(txCtx, orgId, eventId, 'manual', saved)
      return {
        saved: saved.length,
        bookings: saved.map((s) => ({
          bookingId: s.bookingId,
          userId: s.userId,
          status: s.status,
          attendance: { seats: s.seats, source: s.source, markedAt: now.toISOString() },
        })),
      }
    })
  },

  /**
   * Автоматический no-show (шаг планировщика): записи `confirmed`, не отмеченные через 24 ч после
   * начала события, становятся `no_show` всеми местами. Только группы со включённой настройкой и
   * события, начавшиеся не раньше её включения (история не переписывается). Повторный и
   * параллельный проходы идемпотентны: под блокировкой события берутся только `confirmed`.
   * Возвращает число отмеченных записей.
   */
  async autoMarkNoShows(now: Date, limit = 100): Promise<number> {
    const cutoff = new Date(now.getTime() - ATTENDANCE_WINDOW_MS)
    // в выборке только события, где есть что отмечать: в split нужна оплаченная доля. Иначе
    // «застрявшие» события (подтверждённые записи без оплаченной доли) занимали бы весь лимит
    const due = await defaultDb
      .select({ id: events.id, organizationId: events.organizationId })
      .from(events)
      .innerJoin(organizations, eq(organizations.id, events.organizationId))
      .where(
        and(
          notInArray(events.status, ['draft', 'cancelled']),
          lte(events.startsAt, cutoff),
          isNotNull(organizations.autoNoShowSince),
          sql`${events.startsAt} >= ${organizations.autoNoShowSince}`,
          ne(organizations.status, 'archived'),
          orgNotDeletedSql(events.organizationId),
          or(eq(events.priceMode, 'fixed'), isNotNull(events.pricingSettledAt)),
          sql`EXISTS (
            SELECT 1 FROM ${bookings}
            LEFT JOIN ${payments}
              ON ${payments.id} = ${bookings.paymentId} AND ${payments.bookingId} = ${bookings.id}
            WHERE ${bookings.eventId} = ${events.id}
              AND ${bookings.status} = 'confirmed'
              AND (${events.priceMode} <> 'split' OR ${payments.status} = 'succeeded')
          )`,
        ),
      )
      // самые старые — первыми: ничто не вытесняет остальные из-за лимита
      .orderBy(asc(events.startsAt), asc(events.id))
      .limit(limit)
    let total = 0
    for (const row of due) {
      try {
        total += await defaultDb.transaction((tx) =>
          markEventNoShows(systemContext(tx), tx, row.organizationId, row.id),
        )
      } catch (e) {
        // сбой одного события не останавливает остальные; оно вернётся на следующем проходе
        console.error('[scheduler] auto no-show failed', { eventId: row.id, error: e })
      }
    }
    return total
  },
}

async function markEventNoShows(
  ctx: ServiceContext,
  db: DbOrTx,
  orgId: number,
  eventId: number,
): Promise<number> {
  await db.execute(sql`SELECT pg_advisory_xact_lock(${eventId})`)
  const event = await db.query.events.findFirst({ where: eq(events.id, eventId) })
  if (!event || event.status === 'cancelled' || event.status === 'draft') return 0
  if (event.priceMode === 'split' && !event.pricingSettledAt) return 0
  const now = new Date()
  const rows = await db
    .select({ id: bookings.id, userId: bookings.userId, seats: bookings.seats })
    .from(bookings)
    .leftJoin(
      payments,
      and(eq(payments.id, bookings.paymentId), eq(payments.bookingId, bookings.id)),
    )
    .where(
      and(
        eq(bookings.eventId, eventId),
        eq(bookings.status, 'confirmed'),
        // в split — только с оплаченной долей, как ручная отметка
        event.priceMode === 'split' ? eq(payments.status, 'succeeded') : undefined,
      ),
    )
  if (rows.length === 0) return 0
  const marks: SavedMark[] = []
  for (const r of rows) {
    const seats = Array<AttendanceMark>(r.seats).fill('no_show')
    const updated = await db
      .update(bookings)
      .set({
        status: 'no_show',
        waitlistSeats: 0,
        attendanceSeats: seats,
        attendanceSource: 'auto',
        attendanceMarkedByUserId: null,
        attendanceMarkedAt: now,
        updatedAt: now,
      })
      .where(and(eq(bookings.id, r.id), eq(bookings.status, 'confirmed')))
      .returning({ id: bookings.id })
    if (updated.length === 0) continue
    marks.push({
      bookingId: r.id,
      userId: r.userId,
      status: 'no_show',
      seats,
      source: 'auto',
      previous: 'confirmed',
    })
  }
  if (marks.length > 0) await recordSaved(ctx, orgId, eventId, 'auto', marks)
  return marks.length
}

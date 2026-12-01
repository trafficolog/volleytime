/**
 * Отметка посещаемости (30.2.1, P-19): модель экрана «Отметить пришедших» для Mini App и кабинета.
 * Только представление и сборка тела PATCH …/attendance: правила (окно, права, места) проверяет
 * сервер, здесь они лишь объясняются. Денег нет ни в одном типе: тренер видит тот же экран.
 */

import { formatDay, formatTime } from '@volley-time/shared'

export type AttendanceMark = 'attended' | 'late' | 'no_show'
/** Место записи в черновике: `null` — ещё не отмечено. */
export type SeatDraft = (AttendanceMark | null)[]

export const MARK_LABELS: Record<AttendanceMark, string> = {
  attended: 'Пришёл',
  late: 'Опоздал',
  no_show: 'Не пришёл',
}
/** Подписи легенды над строками состава (M-26): строчными, как в макете. */
export const MARK_LEGEND: Record<AttendanceMark, string> = {
  attended: 'пришёл',
  late: 'опоздал',
  no_show: 'не пришёл',
}
export const MARK_ICONS: Record<AttendanceMark, 'check' | 'clock' | 'close'> = {
  attended: 'check',
  late: 'clock',
  no_show: 'close',
}
export const MARKS: AttendanceMark[] = ['attended', 'late', 'no_show']

/** Отметка открыта с начала события до +24 ч; позже — только управляющим (как на сервере). */
export const ATTENDANCE_WINDOW_MS = 24 * 3600_000

export type AttendanceWindow =
  | { state: 'early'; opensAt: Date }
  | { state: 'open'; closesAt: Date }
  | { state: 'manager_only' }
  | { state: 'closed' }

export function attendanceWindowOf(
  startsAt: Date | string,
  now: Date,
  manager: boolean,
): AttendanceWindow {
  const start = new Date(startsAt)
  if (now < start) return { state: 'early', opensAt: start }
  const closesAt = new Date(start.getTime() + ATTENDANCE_WINDOW_MS)
  if (now <= closesAt) return { state: 'open', closesAt }
  return manager ? { state: 'manager_only' } : { state: 'closed' }
}

export const canMarkIn = (window: AttendanceWindow) =>
  window.state === 'open' || window.state === 'manager_only'

export function windowNote(window: AttendanceWindow, tz: string): string {
  switch (window.state) {
    case 'early':
      return `Отметка откроется с начала события — в ${formatTime(window.opensAt, tz)}`
    case 'open':
      return `Отметка открыта до ${formatDay(window.closesAt, tz)}, ${formatTime(window.closesAt, tz)}`
    case 'manager_only':
      return 'Прошло больше суток: отметить может только организатор — это вы'
    case 'closed':
      return 'Окно отметки закрыто: прошло больше 24 часов. Попросите организатора внести отметки'
  }
}

export interface AttendanceRowLike {
  id: number
  status: string
  /** Сервер решает, можно ли отметить запись (тот же предикат, что у PATCH); денег тут нет. */
  markable: boolean
  seats: number
  attendance: { seats: AttendanceMark[] | null; source: 'manual' | 'walk_in' | 'auto' | null }
  user: { id: number; name: string | null; telegramUsername: string | null }
}

/** Запись, из-за которой сервер отклонил пакет (422 `booking.event_not_bookable` с `bookingId`). */
export function rejectedBookingId(e: unknown): number | undefined {
  const id = (e as { data?: { data?: { bookingId?: unknown } } } | null)?.data?.data?.bookingId
  return typeof id === 'number' ? id : undefined
}

/** Места из сохранённой отметки; у записей до 30.2.1 — по статусу записи; иначе не отмечено. */
export function initialSeats(row: Pick<AttendanceRowLike, 'seats' | 'status' | 'attendance'>) {
  if (row.attendance.seats && row.attendance.seats.length === row.seats)
    return [...row.attendance.seats] as SeatDraft
  if (row.status === 'attended') return Array<AttendanceMark>(row.seats).fill('attended')
  if (row.status === 'no_show') return Array<AttendanceMark>(row.seats).fill('no_show')
  return Array<AttendanceMark | null>(row.seats).fill(null)
}

/**
 * Статичный вид отметки (окно закрыто для тренера): одна отметка на все места — её название и
 * вид; места по-разному — перечисление; ничего не отмечено — «Не отмечен».
 */
export function staticMarkOf(draft: SeatDraft): { mark: AttendanceMark | null; text: string } {
  if (draft.every((s) => s === null)) return { mark: null, text: 'Не отмечен' }
  if (draft.every((s) => s === draft[0])) return { mark: draft[0]!, text: MARK_LABELS[draft[0]!] }
  return {
    mark: null,
    text: draft.map((s, i) => `${i + 1}: ${s ? MARK_LABELS[s] : '—'}`).join(' · '),
  }
}

/** Кнопка строки: все места разом; повторное нажатие снимает отметку. */
export function setAllSeats(draft: SeatDraft, mark: AttendanceMark): SeatDraft {
  const same = draft.every((s) => s === mark)
  return draft.map(() => (same ? null : mark))
}

export function setSeat(draft: SeatDraft, index: number, mark: AttendanceMark): SeatDraft {
  return draft.map((s, i) => (i === index ? (s === mark ? null : mark) : s))
}

const isComplete = (d: SeatDraft) => d.every((s) => s !== null)
const sameSeats = (a: SeatDraft, b: SeatDraft) =>
  a.length === b.length && a.every((s, i) => s === b[i])

/** Пришли — хотя бы одно место пришло (вовремя или опоздав), как статус записи на сервере. */
export function countsOf(drafts: SeatDraft[]) {
  let came = 0
  let absent = 0
  for (const d of drafts) {
    if (!isComplete(d)) continue
    if (d.some((s) => s !== 'no_show')) came++
    else absent++
  }
  return { came, absent, unmarked: drafts.length - came - absent, total: drafts.length }
}

export interface WalkInDraft {
  userId: number
  status: 'attended' | 'late'
  seats: number
}

export type AttendancePayload =
  { ok: true; body: { marks?: object[]; walkIns?: object[] } } | { ok: false; incomplete: number[] }

/**
 * Тело PATCH: только изменённые и полностью отмеченные записи. Частично отмеченная запись
 * (часть мест без отметки) пакет не пропускает — иначе на сервере она получила бы неверный итог.
 */
export function buildAttendancePayload(
  rows: Pick<AttendanceRowLike, 'id' | 'status' | 'seats' | 'attendance'>[],
  drafts: Record<number, SeatDraft>,
  walkIns: WalkInDraft[],
): AttendancePayload {
  const marks: object[] = []
  const incomplete: number[] = []
  for (const r of rows) {
    const draft = drafts[r.id]
    if (!draft || sameSeats(draft, initialSeats(r))) continue
    if (draft.every((s) => s === null)) continue
    if (!isComplete(draft)) {
      incomplete.push(r.id)
      continue
    }
    marks.push(
      draft.every((s) => s === draft[0])
        ? { bookingId: r.id, status: draft[0] }
        : { bookingId: r.id, seats: draft },
    )
  }
  if (incomplete.length > 0) return { ok: false, incomplete }
  return {
    ok: true,
    body: {
      ...(marks.length > 0 || walkIns.length === 0 ? { marks } : {}),
      ...(walkIns.length > 0
        ? {
            walkIns: walkIns.map((w) => ({
              userId: w.userId,
              status: w.status,
              ...(w.seats > 1 ? { seats: w.seats } : {}),
            })),
          }
        : {}),
    },
  }
}

/** «Пришёл без записи»: активные участники без живой записи (отменённая и очередь допустимы). */
export function walkInCandidates<M extends { user: { id: number } }>(
  members: M[],
  bookings: { status: string; user: { id: number } }[],
  alreadyAdded: number[],
): M[] {
  const blocked = new Set(
    bookings
      .filter((b) => b.status !== 'cancelled' && b.status !== 'waitlisted')
      .map((b) => b.user.id),
  )
  for (const id of alreadyAdded) blocked.add(id)
  return members.filter((m) => !blocked.has(m.user.id))
}

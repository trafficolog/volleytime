import {
  and,
  asc,
  eq,
  events,
  gte,
  inArray,
  isNull,
  ne,
  organizationMembers,
  organizations,
  sql,
} from '@volley-time/db'
import { z } from 'zod'

import { getDb, type ServiceContext } from '../shared/context'

import { eventService } from './service'

/** Запрос «Мои тренировки» (30.1.3, M-25): `from` — начало периода, `organizationId` — одна группа. */
export const CoachEventsQuery = z
  .object({
    from: z.coerce.date().optional(),
    organizationId: z.coerce.number().int().positive().optional(),
  })
  .strict()

/** Тренировка в списке тренера: состав и посещаемость без сумм (тренер без флага денег не видит). */
export interface CoachEventView {
  id: number
  organizationId: number
  title: string
  startsAt: Date
  endsAt: Date
  status: string
  capacity: number
  taken: number
  locationText: string | null
  venue: { name: string; address: string | null } | null
}

/**
 * События, где пользователь — тренер (`events.coach_user_ids`), в группах, где он действующий
 * участник (30.1.3, M-25). Черновики и отменённые не входят; идущее событие остаётся до конца.
 */
export async function listCoachEvents(
  ctx: ServiceContext,
  query: unknown,
): Promise<CoachEventView[]> {
  const opts = CoachEventsQuery.parse(query ?? {})
  const db = getDb(ctx)
  const conds = [
    eq(organizationMembers.userId, ctx.userId),
    eq(organizationMembers.status, 'active'),
    ne(organizations.status, 'archived'),
    isNull(organizations.deletedAt),
    sql`${ctx.userId} = ANY(${events.coachUserIds})`,
    inArray(events.status, ['published', 'closed', 'finished']),
    gte(events.endsAt, opts.from ?? new Date()),
  ]
  if (opts.organizationId) conds.push(eq(events.organizationId, opts.organizationId))
  const rows = await db
    .select({
      id: events.id,
      organizationId: events.organizationId,
      title: events.title,
      startsAt: events.startsAt,
      endsAt: events.endsAt,
      status: events.status,
      capacity: events.capacity,
      locationText: events.locationText,
    })
    .from(events)
    .innerJoin(organizations, eq(organizations.id, events.organizationId))
    .innerJoin(
      organizationMembers,
      and(
        eq(organizationMembers.organizationId, events.organizationId),
        eq(organizationMembers.userId, ctx.userId),
      ),
    )
    .where(and(...conds))
    .orderBy(asc(events.startsAt), asc(events.id))
    .limit(100)
  const stats = await eventService.statsFor(
    ctx,
    rows.map((r) => r.id),
  )
  return rows.map((r) => ({
    ...r,
    taken: stats.get(r.id)?.taken ?? 0,
    venue: stats.get(r.id)?.venue ?? null,
  }))
}

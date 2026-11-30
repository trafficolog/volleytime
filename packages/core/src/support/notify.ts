import {
  and,
  eq,
  inArray,
  isNotNull,
  platformStaff,
  users,
  type DbOrTx,
  type SupportTicketRow,
} from '@volley-time/db'
import { PLATFORM_POLICIES, type PlatformRole } from '@volley-time/shared'

import type { NotificationType } from '../notifier/templates'
import { enqueueNotifications, type NotifyJobInput } from '../scheduler/journal'

import type { SupportJobParams } from './delivery'

/**
 * Постановка уведомлений поддержки (29.1.2) в транзакции бизнес-операции: задача появляется только
 * вместе с изменением обращения, отправка — планировщиком после коммита. Ключ дедупликации
 * журнала делает повторную постановку no-op. Обращение группы уведомляет только автора.
 */

/** Команда поддержки с Telegram: активные Owner, Admin, Support. */
async function supportTeam(db: DbOrTx): Promise<number[]> {
  const rows = await db
    .select({ id: users.id })
    .from(platformStaff)
    .innerJoin(users, eq(users.id, platformStaff.userId))
    .where(
      and(
        inArray(platformStaff.role, [...(PLATFORM_POLICIES.support as readonly PlatformRole[])]),
        eq(users.isActive, true),
        isNotNull(users.telegramUserId),
      ),
    )
  return rows.map((r) => r.id)
}

/** Уведомление автору обращения; без автора-пользователя (гость сайта) — `userId` 0, письмо. */
export async function notifySupportAuthor(
  db: DbOrTx,
  t: SupportTicketRow,
  type: NotificationType,
  key: string,
  now: Date,
  params: Omit<SupportJobParams, 'ticketId'> = {},
): Promise<void> {
  await enqueueNotifications(db, [
    {
      type,
      dedupKey: `${type}:ticket:${t.id}:${key}`,
      userId: t.authorUserId ?? 0,
      params: { ticketId: t.id, ...params },
      runAt: now,
    },
  ])
}

/**
 * Уведомление команде: исполнителю, если он есть и может работать с поддержкой, иначе всей
 * команде. Состав проверяется ещё раз при отправке (сотрудника могли отключить).
 */
export async function notifySupportTeam(
  db: DbOrTx,
  t: Pick<SupportTicketRow, 'id' | 'assigneeUserId'>,
  type: NotificationType,
  key: string,
  now: Date,
): Promise<void> {
  const team = await supportTeam(db)
  const recipients =
    t.assigneeUserId !== null && team.includes(t.assigneeUserId) ? [t.assigneeUserId] : team
  const jobs: NotifyJobInput[] = recipients.map((userId) => ({
    type,
    dedupKey: `${type}:ticket:${t.id}:${key}:user:${userId}`,
    userId,
    params: { ticketId: t.id },
    runAt: now,
  }))
  if (jobs.length > 0) await enqueueNotifications(db, jobs)
}

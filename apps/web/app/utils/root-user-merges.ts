import {
  USER_MERGE_UNDO_DAYS,
  type UserDuplicateAccount,
  type UserDuplicateReason,
  type UserMergeConflict,
  type UserMergeConflictReason,
  type UserMergeMovedCounts,
  type UserMergeSummary,
} from '@volley-time/shared'

import { apiErrorCode, apiErrorStatus } from '~/utils/api-error'
import { pluralRu } from '~/utils/desktop-players'

/** Склейка дублей в Root Admin (30.4.4, R-11): тексты подсказок, блокировок и истории. */

const DAY_MS = 86_400_000
const NO_NAME = 'Без имени'

const REASON_TEXT: Record<UserDuplicateReason, string> = {
  name: 'одинаковое имя',
  phone: 'один телефон',
}

/** Почему пара похожа на одного человека: «одинаковое имя и один телефон». */
export function pairReasonText(reasons: readonly UserDuplicateReason[]): string {
  const parts = reasons.map((r) => REASON_TEXT[r]).filter(Boolean)
  return parts.length ? parts.join(' и ') : 'похожи'
}

/** Имя и контакт учётной записи в паре: @telegram, иначе email, иначе просто «Telegram». */
export function accountTitle(account: UserDuplicateAccount): { name: string; contact: string } {
  const contact = account.telegramUsername
    ? `@${account.telegramUsername}`
    : (account.email ?? (account.telegramLinked ? 'Telegram' : ''))
  return { name: account.name.trim() || NO_NAME, contact }
}

/** «Telegram · 14 записей · 2 группы»: способ входа и активность записи. */
export function accountMeta(account: UserDuplicateAccount): string {
  const way =
    account.telegramLinked && account.email
      ? 'Telegram + email'
      : account.telegramLinked
        ? 'Telegram'
        : account.email
          ? 'email'
          : 'нет входа'
  const bookings = `${account.bookings} ${pluralRu(account.bookings, 'запись', 'записи', 'записей')}`
  const groups = account.groups
    ? `${account.groups} ${pluralRu(account.groups, 'группа', 'группы', 'групп')}`
    : 'нет групп'
  return `${way} · ${bookings} · ${groups}`
}

const CONFLICT_TEXT: Record<UserMergeConflictReason, string> = {
  same_event:
    'Обе записи записаны на одно событие: сначала отмените запись одной из учётных записей',
  same_series:
    'Обе записи подписаны на автозапись одной серии: сначала отпишите одну из учётных записей',
  invite_request:
    'Обе записи ждут решения по приглашению на одно событие: дождитесь ответа организатора',
  collection_payment:
    'Обе записи ждут подтверждения взноса в один сбор: сначала подтвердите или отклоните взнос',
  ownership_transfer:
    'У второй записи не завершена передача владения группой: сначала завершите или отмените её',
  both_email: 'У обеих записей есть email: два адреса в одну запись не склеить',
  both_telegram:
    'К обеим записям привязан Telegram: два аккаунта Telegram в одну запись не склеить',
  membership_changed:
    'Изменилось членство в группе после склейки (роль, блокировка или выход): отмена затёрла бы новое',
  ownership_changed:
    'Группа, перешедшая от второй записи, сменила владельца после склейки: отмена затёрла бы новое',
}

export function mergeConflictText(reason: UserMergeConflictReason): string {
  return CONFLICT_TEXT[reason] ?? 'Склейка запрещена правилами платформы'
}

export interface MergeErrorView {
  message: string
  /** Причины отказа по-человечески, по одной на строку; пусто, если отказ не из-за конфликтов. */
  conflicts: string[]
  /** Список мог устареть (запись уже склеена, склейка отменена, запись удалена): перечитать. */
  stale: boolean
}

const ERROR_TEXT: Record<string, { message: string; stale?: boolean }> = {
  'platform.user_merge_conflict': {
    message: 'Действие невозможно: сначала устраните причины ниже',
  },
  'platform.user_merge_staff': {
    message: 'Одна из записей — член команды платформы: такие записи не склеиваются',
  },
  'platform.user_merge_blocked': {
    message: 'Одна из записей заблокирована: сначала разблокируйте её',
  },
  'platform.user_merged': {
    message: 'Одна из записей уже склеена с другой. Список обновлён',
    stale: true,
  },
  'platform.user_merge_self': { message: 'Нужны две разные учётные записи' },
  'platform.user_merge_not_last': {
    message: 'Сначала отмените более позднюю склейку этой основной записи',
  },
  'platform.user_merge_expired': {
    message: `Срок отмены вышел: склейку можно отменить только в течение ${USER_MERGE_UNDO_DAYS} дней`,
    stale: true,
  },
  'platform.user_merge_undone': { message: 'Склейка уже отменена. Список обновлён', stale: true },
  'platform.user_merge_not_found': { message: 'Склейка не найдена. Список обновлён', stale: true },
  'platform.user_not_found': { message: 'Учётная запись не найдена. Список обновлён', stale: true },
}

/** Разбор отказа API склейки или отмены: текст, список причин, нужно ли перечитать списки. */
export function mergeErrorView(
  e: unknown,
  fallback = 'Не удалось выполнить действие',
): MergeErrorView {
  const code = apiErrorCode(e)
  const known = code ? ERROR_TEXT[code] : undefined
  const raw = (e as { data?: { data?: { conflicts?: unknown } } })?.data?.data?.conflicts
  const conflicts = Array.isArray(raw)
    ? (raw as UserMergeConflict[])
        .filter((c) => c && typeof c.reason === 'string')
        .map((c) => mergeConflictText(c.reason))
    : []
  if (known) return { message: known.message, conflicts, stale: known.stale ?? false }
  const status = apiErrorStatus(e)
  if (status === 403) return { message: 'Недостаточно прав', conflicts, stale: false }
  if (status === 401) return { message: 'Нужно войти заново', conflicts, stale: false }
  return { message: fallback, conflicts, stale: false }
}

/** Что перенесла склейка: только ненулевые виды, по-русски. */
export function mergeMovedLines(moved: UserMergeMovedCounts): string[] {
  const lines: string[] = []
  const add = (n: number, label: string, extra = '') => {
    if (n > 0) lines.push(`${label}: ${n}${extra}`)
  }
  add(moved.bookings, 'записей')
  add(moved.payments, 'платежей')
  add(moved.subscriptions, 'абонементов')
  add(moved.autoBookings, 'автозаписей')
  add(moved.inviteRequests, 'заявок по приглашениям')
  add(
    moved.memberships,
    'членств',
    moved.mergedMemberships > 0 ? ` (общих групп: ${moved.mergedMemberships})` : '',
  )
  add(moved.ownedGroups, 'групп во владении')
  add(moved.signInMethods, 'способов входа')
  return lines.length ? lines : ['записей, платежей и членств у второй записи не было']
}

export interface MergeStatusView {
  kind: 'active' | 'undone' | 'expired' | 'blocked'
  text: string
}

/** Состояние склейки в истории: можно отменить, отменена, срок вышел, мешает более поздняя склейка. */
export function mergeStatus(summary: UserMergeSummary, now: Date): MergeStatusView {
  if (summary.undoneAt) return { kind: 'undone', text: 'отменена' }
  if (summary.canUndo) {
    const days = Math.floor((new Date(summary.undoUntil).getTime() - now.getTime()) / DAY_MS)
    return {
      kind: 'active',
      text: days >= 1 ? `можно отменить ещё ${days} дн.` : 'можно отменить: осталось меньше суток',
    }
  }
  if (now.getTime() > new Date(summary.undoUntil).getTime()) {
    return { kind: 'expired', text: 'срок отмены истёк' }
  }
  return { kind: 'blocked', text: 'сначала отмените более позднюю склейку основной записи' }
}

/** «1 декабря, 12:00»: время склейки в поясе просмотра (по умолчанию браузера). */
export function mergeTimeText(iso: string, timeZone?: string): string {
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone,
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso))
}

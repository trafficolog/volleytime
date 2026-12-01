/**
 * Склейка дублей пользователей (30.4.4, R-11): подсказки пар, склейка и её отмена. Доступ —
 * политика `usersManage` (Owner и Admin, решение владельца 2026-12-01).
 */

/** Отмена склейки доступна столько дней после неё. */
export const USER_MERGE_UNDO_DAYS = 7

/**
 * Почему пара похожа на одного человека. Совпадение email не подсказывается: у записи с Telegram
 * тогда свой email, и склейка упрётся в `both_email`.
 */
export const USER_DUPLICATE_REASONS = ['name', 'phone'] as const
export type UserDuplicateReason = (typeof USER_DUPLICATE_REASONS)[number]

/** Учётная запись в подсказке: без телефона и числового Telegram id. */
export interface UserDuplicateAccount {
  id: number
  name: string
  email: string | null
  telegramUsername: string | null
  telegramLinked: boolean
  createdAt: string
  groups: number
  bookings: number
}

/** Пара-кандидат: `accounts[0]` — более старая запись (основная по умолчанию). */
export interface UserDuplicatePair {
  accounts: [UserDuplicateAccount, UserDuplicateAccount]
  reasons: UserDuplicateReason[]
}

export interface UserDuplicatesList {
  pairs: UserDuplicatePair[]
}

/** Почему склейка запрещена (409 `platform.user_merge_conflict`, поле `conflicts`). */
export type UserMergeConflictReason =
  /** Обе записи записаны на одно событие (решение Q3): сначала отменить запись второй. */
  | 'same_event'
  /** Обе подписаны на автозапись одной серии (Q3). */
  | 'same_series'
  /** Обе ждут решения по приглашению на одно событие. */
  | 'invite_request'
  /** Обе ждут подтверждения взноса в один сбор. */
  | 'collection_payment'
  /** У второй записи незавершённая передача владения группой. */
  | 'ownership_transfer'
  /** Email есть у обеих записей. */
  | 'both_email'
  /** Telegram привязан к обеим записям. */
  | 'both_telegram'
  /** Отмена: членство основной в группе изменилось после склейки (блокировка, роль, выход). */
  | 'membership_changed'
  /** Отмена: группа, перешедшая от второй записи, сменила владельца после склейки. */
  | 'ownership_changed'

export interface UserMergeConflict {
  reason: UserMergeConflictReason
  /** id событий, серий, групп или заявок, на которых конфликт; для способов входа — пусто. */
  ids: number[]
}

/** Перенесено склейкой: количество строк по видам. */
export interface UserMergeMovedCounts {
  bookings: number
  payments: number
  subscriptions: number
  autoBookings: number
  inviteRequests: number
  memberships: number
  /** Членства в группах, где были обе записи: одно членство со старшей ролью. */
  mergedMemberships: number
  ownedGroups: number
  signInMethods: number
}

export interface UserMergeSummary {
  id: number
  primary: { id: number; name: string }
  secondary: { id: number; name: string }
  author: { id: number; name: string } | null
  createdAt: string
  /** До какого момента склейку можно отменить. */
  undoUntil: string
  undoneAt: string | null
  /** Отмена доступна сейчас: срок не вышел, не отменена, основная запись не склеена дальше. */
  canUndo: boolean
  moved: UserMergeMovedCounts
}

export interface UserMergesList {
  items: UserMergeSummary[]
}

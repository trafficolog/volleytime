import type { SupportDueState } from './sla'

/**
 * Обращения в поддержку (29.1.1, P-22): одна модель во всех каналах. Значения enum не удаляются
 * (правило 6 ADR v3).
 */
export const SUPPORT_TICKET_STATUSES = ['new', 'in_progress', 'answered', 'solved'] as const
export type SupportTicketStatus = (typeof SUPPORT_TICKET_STATUSES)[number]

/** Канал: Mini App, кабинет, бот, сайт помощи. */
export const SUPPORT_TICKET_CHANNELS = ['mini_app', 'cabinet', 'bot', 'help_site'] as const
export type SupportTicketChannel = (typeof SUPPORT_TICKET_CHANNELS)[number]

/** Тип сообщения: пользователя, ответ поддержки, внутренняя заметка, системное. */
export const SUPPORT_MESSAGE_KINDS = ['user', 'support', 'internal', 'system'] as const
export type SupportMessageKind = (typeof SUPPORT_MESSAGE_KINDS)[number]

/** Роль автора на момент обращения: роль в группе обращения; без группы — `player`. */
export const SUPPORT_AUTHOR_ROLES = ['owner', 'organizer', 'coach', 'player', 'visitor'] as const
export type SupportAuthorRole = (typeof SUPPORT_AUTHOR_ROLES)[number]

export const SUPPORT_TOPIC_MAX = 120
export const SUPPORT_MESSAGE_MAX = 4000
/** «Решено» пользователь может вернуть ответом в течение 7 дней. */
export const SUPPORT_REOPEN_DAYS = 7
/** «Есть ответ» без реакции 3 дня → «решено»; предупреждение за сутки. */
export const SUPPORT_AUTOCLOSE_DAYS = 3
export const SUPPORT_AUTOCLOSE_WARN_DAYS = 2

/**
 * Причина «не доставлено» (29.1.2, R-12): нет ни Telegram, ни email; бот заблокирован, email нет;
 * исчерпаны повторы доставки.
 */
export const SUPPORT_UNDELIVERED_REASONS = ['no_channel', 'bot_blocked', 'failed'] as const
export type SupportUndeliveredReason = (typeof SUPPORT_UNDELIVERED_REASONS)[number]

/** Ссылка на переписку из письма действует 30 дней (29.1.2). */
export const SUPPORT_LINK_TTL_DAYS = 30

export interface SupportMessageView {
  id: number
  kind: SupportMessageKind
  body: string
  author: { id: number; name: string } | null
  createdAt: string
}

/** Обращение в API пользователя: без исполнителя и без внутренних заметок. */
export interface SupportTicketView {
  id: number
  number: string
  topic: string
  channel: SupportTicketChannel
  status: SupportTicketStatus
  authorRole: SupportAuthorRole
  organization: { id: number; name: string } | null
  /** Автор — вошедший пользователь (свои обращения) или `false` — видит владелец группы. */
  mine: boolean
  /** «Решено» ещё можно вернуть ответом. */
  canReopen: boolean
  createdAt: string
  updatedAt: string
  solvedAt: string | null
}

export interface SupportTicketDetail extends SupportTicketView {
  messages: SupportMessageView[]
}

export interface SupportTicketList {
  items: SupportTicketView[]
}

/** Обращение в очереди команды платформы (R-12). */
export interface PlatformSupportTicketRow extends Omit<SupportTicketView, 'mine' | 'canReopen'> {
  author: {
    id: number | null
    name: string
    email: string | null
    telegramUsername: string | null
  }
  assignee: { id: number; name: string } | null
  firstResponseDueAt: string
  firstRespondedAt: string | null
  dueState: SupportDueState
  autocloseWarnedAt: string | null
  lastMessageAt: string
  /** «Не доставлено» (29.1.2): последнее уведомление автору не дошло; `null` — доставлено. */
  undelivered: { at: string; reason: SupportUndeliveredReason } | null
}

export interface PlatformSupportTicketList {
  items: PlatformSupportTicketRow[]
}

export interface PlatformSupportTicketDetail extends PlatformSupportTicketRow {
  messages: SupportMessageView[]
}

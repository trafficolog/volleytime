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

/**
 * Вложения (29.1.3, P-24): только изображения PNG, JPEG, HEIC — проверка по содержимому; до 3 на
 * сообщение, до 10 МБ каждое.
 */
export const SUPPORT_ATTACHMENT_TYPES = ['image/png', 'image/jpeg', 'image/heic'] as const
export type SupportAttachmentType = (typeof SUPPORT_ATTACHMENT_TYPES)[number]
export const SUPPORT_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024
export const SUPPORT_ATTACHMENTS_PER_MESSAGE = 3
/** «К чему относится» — события и абонементы пользователя за последние 30 дней. */
export const SUPPORT_CONTEXT_DAYS = 30
/** Платформа клиента в контексте обращения. */
export const SUPPORT_CONTEXT_PLATFORMS = ['telegram', 'browser'] as const
export type SupportContextPlatform = (typeof SUPPORT_CONTEXT_PLATFORMS)[number]

/** Вложение сообщения: короткоживущая подписанная ссылка; `null` — хранилище не настроено. */
export interface SupportAttachmentView {
  id: number
  contentType: SupportAttachmentType
  size: number
  url: string | null
}

/** Подписанная ссылка на загрузку (`POST /support/uploads`): клиент кладёт объект PUT-запросом. */
export interface SupportUploadTicket {
  id: number
  method: 'PUT'
  uploadUrl: string
  /** Заголовки, которые клиент обязан отправить (входят в подпись). */
  headers: Record<string, string>
  expiresAt: string
}

/** Варианты «К чему относится»: события и абонементы пользователя, без сумм. */
export interface SupportContextOptions {
  events: {
    id: number
    title: string
    startsAt: string
    organization: { id: number; name: string }
  }[]
  subscriptions: {
    id: number
    planName: string
    status: string
    organization: { id: number; name: string }
  }[]
}

/**
 * Контекст обращения (29.1.3): снимок при создании, не меняется. Роль и группа — с сервера;
 * событие и абонемент — проверенные варианты пользователя; без сумм и реквизитов.
 */
export interface SupportTicketContext {
  role: SupportAuthorRole
  organization: { id: number; name: string } | null
  event: SupportContextOptions['events'][number] | null
  subscription: SupportContextOptions['subscriptions'][number] | null
  screen: string | null
  appVersion: string | null
  platform: SupportContextPlatform | null
  capturedAt: string
}

export interface SupportMessageView {
  id: number
  kind: SupportMessageKind
  body: string
  author: { id: number; name: string } | null
  attachments: SupportAttachmentView[]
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
  /** Контекст из приложения (29.1.3); `null` — обращение до 29.1.3 или читает не автор. */
  context: SupportTicketContext | null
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

/** Кому можно передать обращение (29.3.6): только имя и id, без контактов и роли. */
export interface PlatformSupportAssigneeList {
  items: { id: number; name: string }[]
}

export interface PlatformSupportTicketList {
  items: PlatformSupportTicketRow[]
}

export interface PlatformSupportTicketDetail extends PlatformSupportTicketRow {
  /** Контекст из приложения (29.1.3); `null` — обращение до 29.1.3. */
  context: SupportTicketContext | null
  messages: SupportMessageView[]
}

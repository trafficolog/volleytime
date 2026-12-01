import type {
  PlatformSupportTicketRow,
  SupportAuthorRole,
  SupportDueState,
  SupportMessageKind,
  SupportTicketChannel,
  SupportTicketStatus,
} from '@volley-time/shared'

/**
 * Очередь обращений в Root Admin (29.3.2, R-12): оформление ответа `GET /api/platform/support/tickets`
 * и фильтры по уже загруженному списку. Сроки и состояния («близко», «просрочено») считает сервер
 * (29.1.1), здесь они только показываются.
 */

export type QueueTab = 'active' | 'new' | 'mine' | 'all'
export type RoleFilter = 'all' | 'player' | 'coach' | 'organizer'

export const QUEUE_TABS: readonly { key: QueueTab; label: string }[] = [
  { key: 'active', label: 'Активные' },
  { key: 'new', label: 'Новые' },
  { key: 'mine', label: 'Мои' },
  { key: 'all', label: 'Все' },
]

export const ROLE_FILTERS: readonly { key: RoleFilter; label: string }[] = [
  { key: 'all', label: 'Все роли' },
  { key: 'player', label: 'Игроки' },
  { key: 'coach', label: 'Тренеры' },
  { key: 'organizer', label: 'Организаторы' },
]

export interface QueueFilter {
  tab: QueueTab
  role: RoleFilter
  undelivered: boolean
  /** Id вошедшего члена команды; `null`, пока роль не загружена. */
  meId: number | null
}

const MINUTE = 60_000
const DAY_MINUTES = 24 * 60

function matchesRole(authorRole: SupportAuthorRole, role: RoleFilter): boolean {
  if (role === 'all') return true
  if (role === 'organizer') return authorRole === 'owner' || authorRole === 'organizer'
  return authorRole === role
}

function matchesTab(t: PlatformSupportTicketRow, tab: QueueTab, meId: number | null): boolean {
  if (tab === 'all') return true
  if (t.status === 'solved') return false
  if (tab === 'active') return true
  if (tab === 'new') return t.status === 'new'
  // «Мои»: свои обращения; просроченное без исполнителя не прячется — его не взял никто
  if (t.assignee === null) return t.dueState === 'overdue'
  return meId !== null && t.assignee.id === meId
}

export function filterQueue(
  items: readonly PlatformSupportTicketRow[],
  f: QueueFilter,
): PlatformSupportTicketRow[] {
  return items.filter(
    (t) =>
      matchesTab(t, f.tab, f.meId) &&
      matchesRole(t.authorRole, f.role) &&
      (!f.undelivered || t.undelivered !== null),
  )
}

function rank(t: PlatformSupportTicketRow): number {
  if (t.status === 'solved') return 4
  if (t.dueState === 'overdue') return 0
  if (t.dueState === 'near') return 1
  if (t.dueState === 'ok') return 2
  return 3
}

/** Просроченные и близкие к сроку сверху, затем по сроку; решённые в конце. */
export function sortQueue(items: readonly PlatformSupportTicketRow[]): PlatformSupportTicketRow[] {
  return [...items].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      Date.parse(a.firstResponseDueAt) - Date.parse(b.firstResponseDueAt) ||
      a.id - b.id,
  )
}

export interface QueueCounters {
  new: number
  inProgress: number
  waiting: number
  /** Из «в работе»: близко к сроку и просрочено. */
  near: number
  overdue: number
  /** Медиана первого ответа за 7 дней, минуты; `null` — ответов не было. */
  medianFirstResponseMinutes: number | null
}

export function queueCounters(
  items: readonly PlatformSupportTicketRow[],
  nowMs: number,
): QueueCounters {
  const c: QueueCounters = {
    new: 0,
    inProgress: 0,
    waiting: 0,
    near: 0,
    overdue: 0,
    medianFirstResponseMinutes: null,
  }
  const since = nowMs - 7 * DAY_MINUTES * MINUTE
  const responses: number[] = []
  for (const t of items) {
    if (t.status === 'new') c.new += 1
    else if (t.status === 'in_progress') c.inProgress += 1
    else if (t.status === 'answered') c.waiting += 1
    if (t.status === 'in_progress') {
      if (t.dueState === 'near') c.near += 1
      else if (t.dueState === 'overdue') c.overdue += 1
    }
    if (t.firstRespondedAt) {
      const answered = Date.parse(t.firstRespondedAt)
      if (answered >= since)
        responses.push(Math.max(0, Math.round((answered - Date.parse(t.createdAt)) / MINUTE)))
    }
  }
  if (responses.length > 0) {
    responses.sort((a, b) => a - b)
    const mid = Math.floor(responses.length / 2)
    c.medianFirstResponseMinutes =
      responses.length % 2 === 1
        ? responses[mid]!
        : Math.round((responses[mid - 1]! + responses[mid]!) / 2)
  }
  return c
}

/** «25 мин», «3 ч», «1 д» — сколько обращение ждёт. */
export function waitText(sinceIso: string, nowMs: number): string {
  const minutes = Math.max(1, Math.floor((nowMs - Date.parse(sinceIso)) / MINUTE))
  if (minutes < 60) return `${minutes} мин`
  if (minutes < DAY_MINUTES) return `${Math.floor(minutes / 60)} ч`
  return `${Math.floor(minutes / DAY_MINUTES)} д`
}

/** «1 ч 40 мин» — длительность для медианы. */
export function durationText(minutes: number): string {
  if (minutes < 60) return `${minutes} мин`
  if (minutes < DAY_MINUTES) {
    const h = Math.floor(minutes / 60)
    const m = minutes % 60
    return m === 0 ? `${h} ч` : `${h} ч ${m} мин`
  }
  return `${Math.floor(minutes / DAY_MINUTES)} д`
}

export type DueTone = 'ok' | 'warn' | 'danger' | 'muted'

const DUE: Record<SupportDueState, { label: string; tone: DueTone }> = {
  ok: { label: 'в срок', tone: 'ok' },
  near: { label: 'осталось 1 ч', tone: 'warn' },
  overdue: { label: 'просрочено', tone: 'danger' },
  met: { label: 'ответили в срок', tone: 'muted' },
  missed: { label: 'ответили позже срока', tone: 'muted' },
}

export function dueInfo(state: SupportDueState): { label: string; tone: DueTone } {
  return DUE[state]
}

const ROLE: Record<SupportAuthorRole, string> = {
  owner: 'организатор',
  organizer: 'организатор',
  coach: 'тренер',
  player: 'игрок',
  visitor: 'посетитель',
}

export function roleLabel(role: SupportAuthorRole): string {
  return ROLE[role]
}

const CHANNEL: Record<SupportTicketChannel, string> = {
  mini_app: 'Mini App',
  cabinet: 'Кабинет',
  bot: 'Бот',
  help_site: 'help.volleytime.by',
}

export function channelLabel(channel: SupportTicketChannel): string {
  return CHANNEL[channel]
}

export const STATUS_CHIPS = {
  new: { label: 'новое', chip: '' },
  in_progress: { label: 'в работе', chip: 'vt-chip--amber' },
  answered: { label: 'ждём вас', chip: 'vt-chip--amber' },
  solved: { label: 'решено', chip: 'vt-chip--grass' },
} as const

export const UNDELIVERED_TEXT = {
  no_channel: 'у автора нет Telegram и email',
  bot_blocked: 'бот заблокирован, email нет',
  failed: 'не удалось отправить, повторы исчерпаны',
} as const

/** Подпись счётчика «в работе»: сколько близко к сроку и просрочено. */
export function inProgressHint(c: Pick<QueueCounters, 'near' | 'overdue'>): string {
  const parts: string[] = []
  if (c.overdue > 0) parts.push(`${c.overdue} просрочено`)
  if (c.near > 0) parts.push(`${c.near} близко к сроку`)
  return parts.length > 0 ? parts.join(' · ') : 'все в срок'
}

/**
 * Карточка обращения (29.3.3, R-13): `GET/PATCH /api/platform/support/tickets/{id}`,
 * `POST …/messages`. Сроки и состояния считает сервер, здесь они только показываются.
 */

export function ticketHref(id: number): string {
  return `/root/support/${id}`
}

/** Статусы в выпадающем списке боковой панели: подписи макета. */
export const STATUS_OPTIONS: readonly { value: SupportTicketStatus; label: string }[] = [
  { value: 'new', label: 'новое' },
  { value: 'in_progress', label: 'в работе' },
  { value: 'answered', label: 'ждём пользователя' },
  { value: 'solved', label: 'решено' },
]

const MESSAGE_TIME = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Minsk',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** «2 дек., 00:14» — время сообщения в часовом поясе платформы, а не машины. */
export function messageTime(iso: string): string {
  return MESSAGE_TIME.format(new Date(iso))
}

export const MESSAGE_KIND_LABEL: Record<SupportMessageKind, string> = {
  user: 'Пользователь',
  support: 'Ответ поддержки',
  internal: 'Внутренняя заметка',
  system: 'Система',
}

const PAST_LIMIT = 5

/** Прошлые обращения того же автора (по id входа): новые первыми, без самого обращения. */
export function pastTickets(
  items: readonly PlatformSupportTicketRow[],
  ticket: Pick<PlatformSupportTicketRow, 'id' | 'author'>,
  limit = PAST_LIMIT,
): PlatformSupportTicketRow[] {
  if (ticket.author.id === null) return []
  return items
    .filter((t) => t.id !== ticket.id && t.author.id === ticket.author.id)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id)
    .slice(0, limit)
}

/** Куда уходит ответ поддержки — подпись канала в боковой панели. */
export function deliveryHint(channel: SupportTicketChannel): string {
  if (channel === 'help_site') return 'ответ уходит на email'
  if (channel === 'bot') return 'ответ уходит в бот'
  return 'ответ уходит в бот и в «Мои обращения»'
}

const FAILURE: Record<string, string> = {
  'support.ticket_solved': 'Обращение уже решено: ответить пользователю нельзя, верните статус.',
  'support.assignee_invalid': 'Этот исполнитель недоступен: выберите члена команды поддержки.',
  'support.ticket_not_found': 'Обращение не найдено.',
  validation_failed: 'Проверьте текст: он не должен быть пустым или длиннее 4000 символов.',
}

export function ticketFailureMessage(code: string | null | undefined): string {
  return (code && FAILURE[code]) || 'Не удалось выполнить действие. Попробуйте ещё раз.'
}

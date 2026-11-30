/**
 * Сроки поддержки (29.1.1, P-22; решение владельца 2026-11-30). Срок первого ответа — 4 рабочих
 * часа поддержки в часовом поясе платформы `Europe/Minsk`: пн–пт 9:00–20:00, сб–вс 10:00–18:00,
 * праздников нет. Вне часов работы счётчик стоит. Срок считается при создании и хранится
 * (`first_response_due_at`): смена часов в R-14 (29.3.4) старые обращения не пересчитывает.
 */
export const SUPPORT_TIMEZONE = 'Europe/Minsk'
export const SUPPORT_FIRST_RESPONSE_HOURS = 4
/** «Близко к сроку» — за 1 рабочий час. */
export const SUPPORT_NEAR_DUE_MINUTES = 60

/** Часы работы по дню недели ISO (1 — пн … 7 — вс): [начало, конец) в минутах от полуночи. */
export type SupportWorkingHours = Record<1 | 2 | 3 | 4 | 5 | 6 | 7, readonly [number, number]>

export const SUPPORT_WORKING_HOURS: SupportWorkingHours = {
  1: [9 * 60, 20 * 60],
  2: [9 * 60, 20 * 60],
  3: [9 * 60, 20 * 60],
  4: [9 * 60, 20 * 60],
  5: [9 * 60, 20 * 60],
  6: [10 * 60, 18 * 60],
  7: [10 * 60, 18 * 60],
}

const MINUTE = 60_000

interface LocalParts {
  y: number
  m: number
  d: number
  minutes: number
  weekday: 1 | 2 | 3 | 4 | 5 | 6 | 7
}

const formatters = new Map<string, Intl.DateTimeFormat>()
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    formatters.set(tz, f)
  }
  return f
}

function localParts(at: Date, tz: string): LocalParts & { seconds: number } {
  const p = Object.fromEntries(
    formatter(tz)
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  )
  const y = Number(p.year)
  const m = Number(p.month)
  const d = Number(p.day)
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  return {
    y,
    m,
    d,
    minutes: Number(p.hour) * 60 + Number(p.minute),
    seconds: Number(p.second) + (at.getTime() % 1000) / 1000,
    weekday: (dow === 0 ? 7 : dow) as LocalParts['weekday'],
  }
}

/** Момент для местной даты и минуты дня (смещение пояса берётся на этот момент). */
function localInstant(y: number, m: number, d: number, minutes: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d, 0, minutes)
  const p = localParts(new Date(guess), tz)
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, 0, p.minutes)
  return new Date(guess - (asUtc - guess))
}

function nextDayStart(p: LocalParts, hours: SupportWorkingHours, tz: string): Date {
  const next = new Date(Date.UTC(p.y, p.m - 1, p.d + 1))
  const dow = next.getUTCDay()
  const weekday = (dow === 0 ? 7 : dow) as LocalParts['weekday']
  return localInstant(
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
    hours[weekday][0],
    tz,
  )
}

/**
 * Проход по рабочим окнам от `from`: `visit(start, minutesAvailable)` получает начало рабочего
 * отрезка и его длину в минутах; возвращает `true`, чтобы остановиться.
 */
function walkWorkingWindows(
  from: Date,
  visit: (start: Date, available: number) => boolean,
  hours: SupportWorkingHours,
  tz: string,
): void {
  let cursor = from
  // не больше года окон: защита от бесконечного цикла при пустом расписании
  for (let i = 0; i < 400; i++) {
    const p = localParts(cursor, tz)
    const [open, close] = hours[p.weekday]
    const now = p.minutes + p.seconds / 60
    if (now >= close || open >= close) {
      cursor = nextDayStart(p, hours, tz)
      continue
    }
    const start = now < open ? localInstant(p.y, p.m, p.d, open, tz) : cursor
    const available = close - Math.max(now, open)
    if (visit(start, available)) return
    cursor = nextDayStart(p, hours, tz)
  }
  throw new Error('support working hours are empty')
}

/** Прибавить рабочие часы поддержки к моменту. */
export function addSupportHours(
  from: Date,
  hoursToAdd: number,
  hours: SupportWorkingHours = SUPPORT_WORKING_HOURS,
  tz: string = SUPPORT_TIMEZONE,
): Date {
  let remaining = hoursToAdd * 60
  let result = from
  walkWorkingWindows(
    from,
    (start, available) => {
      if (remaining <= available) {
        result = new Date(start.getTime() + remaining * MINUTE)
        return true
      }
      remaining -= available
      return false
    },
    hours,
    tz,
  )
  return result
}

/** Рабочие минуты поддержки между `from` и `to` (0, если `to` не позже `from`). */
export function supportBusinessMinutesBetween(
  from: Date,
  to: Date,
  hours: SupportWorkingHours = SUPPORT_WORKING_HOURS,
  tz: string = SUPPORT_TIMEZONE,
): number {
  if (to.getTime() <= from.getTime()) return 0
  let total = 0
  walkWorkingWindows(
    from,
    (start, available) => {
      if (start.getTime() >= to.getTime()) return true
      const end = start.getTime() + available * MINUTE
      total += (Math.min(end, to.getTime()) - start.getTime()) / MINUTE
      return end >= to.getTime()
    },
    hours,
    tz,
  )
  return Math.round(total)
}

/**
 * Состояние срока первого ответа: `ok`, `near` (осталось ≤ 1 рабочего часа), `overdue` (срок
 * прошёл, ответа нет), `met` / `missed` — ответ дан в срок / после срока.
 */
export type SupportDueState = 'ok' | 'near' | 'overdue' | 'met' | 'missed'

export function supportDueState(
  t: { dueAt: Date; respondedAt: Date | null },
  now: Date,
): SupportDueState {
  if (t.respondedAt) return t.respondedAt.getTime() <= t.dueAt.getTime() ? 'met' : 'missed'
  if (now.getTime() >= t.dueAt.getTime()) return 'overdue'
  return supportBusinessMinutesBetween(now, t.dueAt) <= SUPPORT_NEAR_DUE_MINUTES ? 'near' : 'ok'
}

/** Номер обращения для людей: `S-0042` (последовательность, не id строки). */
export function formatSupportTicketNumber(n: number): string {
  return `S-${String(n).padStart(4, '0')}`
}

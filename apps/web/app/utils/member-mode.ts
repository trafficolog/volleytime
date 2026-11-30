import { dateToZonedInput, formatDay, formatTime } from '@volley-time/shared'

import type { TabItem } from '~/components/vt/TabBar.vue'

/** Режим Mini App (30.1.3, M-25): «Играю», «Управляю», «Веду». */
export type MemberMode = 'play' | 'manage' | 'coach'

/** Строка GET /api/me/memberships (30.1.1, 30.1.3). */
export interface MyMembership {
  organizationId: number
  organizationName: string
  role: string
  roles: string[]
  canAcceptPayment: boolean
  modes: MemberMode[]
  lastMode: MemberMode | null
}

/** Тренировка из GET /api/me/coach/events: состав без сумм. */
export interface CoachEvent {
  id: number
  organizationId: number
  title: string
  startsAt: string
  endsAt: string
  status: string
  capacity: number
  taken: number
  locationText: string | null
  venue: { name: string; address: string | null } | null
}

export const MODE_LABEL: Record<MemberMode, string> = {
  play: 'Играю',
  manage: 'Управляю',
  coach: 'Веду',
}
const ROLE_LABEL: Record<string, string> = {
  owner: 'владелец',
  organizer: 'организатор',
  coach: 'тренер',
  player: 'игрок',
}

const isMode = (value: unknown): value is MemberMode =>
  value === 'play' || value === 'manage' || value === 'coach'

/** Рабочий режим роли: первый вход в группу открывает его («Управляю» или «Веду»). */
export function workingMode(modes: readonly MemberMode[]): MemberMode {
  if (modes.includes('manage')) return 'manage'
  if (modes.includes('coach')) return 'coach'
  return 'play'
}

/**
 * Режим в группе: ссылка из бота (`requested`), выбор в этой сессии, сохранённый на членстве,
 * иначе рабочий режим роли. Режим, которого роль в этой группе не даёт, пропускается.
 */
export function resolveMode(
  membership: MyMembership | null | undefined,
  opts: { requested?: unknown; session?: unknown },
): MemberMode {
  if (!membership) return 'play'
  const allowed = (value: unknown): value is MemberMode =>
    isMode(value) && membership.modes.includes(value)
  for (const candidate of [opts.requested, opts.session, membership.lastMode]) {
    if (allowed(candidate)) return candidate
  }
  return workingMode(membership.modes)
}

/** Пункты переключателя; у игрока без других ролей переключателя нет. */
export function modeOptions(membership: MyMembership | null | undefined) {
  if (!membership || membership.modes.length < 2) return []
  return membership.modes.map((value) => ({ value, label: MODE_LABEL[value] }))
}

/** «VolleyTime Минск · владелец» — левая часть полосы режима. */
export function modeBarLabel(membership: MyMembership): string {
  const role = ROLE_LABEL[membership.role] ?? membership.role
  return `${membership.organizationName} · ${role}`
}

/** Стартовый экран режима: «Играю» и «Управляю» — главная группы, «Веду» — «Сегодня» тренера. */
export function modeHome(base: string, mode: MemberMode): string {
  return mode === 'coach' ? `${base}/coach` : base
}

/** Таб-бар режима «Веду»: «Сегодня · Состав · Расписание»; без кассы, отчётов и сборов. */
export function coachTabItems(base: string, rosterTo: string | null): TabItem[] {
  return [
    { kind: 'link', to: `${base}/coach`, label: 'Сегодня', icon: 'home' },
    { kind: 'link', to: rosterTo ?? `${base}/coach/roster`, label: 'Состав', icon: 'users' },
    { kind: 'link', to: `${base}/coach/schedule`, label: 'Расписание', icon: 'calendar' },
  ]
}

const ORG_API = /^\/api\/organizations\/(\d+)(?:[/?#]|$)/

/** Запрос группы в режиме «Играю»: ему нужен заголовок `X-VT-Mode: play` (30.1.1). */
export function isPlayModeRequest(url: string, modes: Readonly<Record<string, MemberMode>>) {
  const match = ORG_API.exec(url)
  return !!match && modes[match[1]!] === 'play'
}

/** «Иван Петров» → «Иван П.». */
export function shortName(name: string | null | undefined): string | null {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return null
  return parts.length === 1 ? parts[0]! : `${parts[0]} ${parts[1]!.charAt(0)}.`
}

/** Подсказка о деньгах на экранах тренера: без сумм, только кто ведёт оплату. */
export function coachMoneyHint(canAcceptPayment: boolean, organizer: string | null): string {
  if (canAcceptPayment) {
    return `${organizer ?? 'Организатор'} разрешил вам принимать оплату на зале. Каждая подтверждённая оплата попадёт в кассу группы с вашим именем.`
  }
  // «Иван П.» уже оканчивается точкой
  const who = organizer ? ` ${organizer}`.replace(/\.$/, '') : ''
  return `Оплату и кассу ведёт организатор${who}. Вам видны состав и посещаемость.`
}

const dayKey = (d: Date | string, tz: string) => dateToZonedInput(d, tz).slice(0, 10)
const WEEK_MS = 7 * 86_400_000

/** «Ср, 28 мая» — дата с заглавной буквы. */
export function capitalDay(d: Date | string, tz: string): string {
  const s = formatDay(d, tz)
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** «20:00–22:00» */
export function timeRange(e: Pick<CoachEvent, 'startsAt' | 'endsAt'>, tz: string): string {
  return `${formatTime(e.startsAt, tz)}–${formatTime(e.endsAt, tz)}`
}

/** Место тренировки: зал или текст места. */
export function eventPlace(e: Pick<CoachEvent, 'venue' | 'locationText'>): string {
  return e.venue?.name ?? e.locationText ?? ''
}

/** Сегодня ли событие в поясе группы. */
export function isToday(e: Pick<CoachEvent, 'startsAt'>, now: Date, tz: string): boolean {
  return dayKey(e.startsAt, tz) === dayKey(now, tz)
}

/**
 * День тренера (экран «Сегодня»): ближайшая тренировка с подписью «начало через N мин» или
 * «идёт сейчас», число тренировок сегодня и остальные тренировки на ближайшие 7 дней.
 */
export function coachToday(events: readonly CoachEvent[], now: Date, tz: string) {
  const upcoming = events
    .filter((e) => Date.parse(e.endsAt) > now.getTime())
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
  const next = upcoming[0] ?? null
  const todayCount = upcoming.filter((e) => isToday(e, now, tz)).length
  let startLabel = ''
  if (next) {
    const minutes = Math.ceil((Date.parse(next.startsAt) - now.getTime()) / 60_000)
    if (minutes <= 0) startLabel = 'Вы тренер · идёт сейчас'
    else if (isToday(next, now, tz)) {
      startLabel =
        minutes < 60
          ? `Вы тренер · начало через ${minutes} мин`
          : `Вы тренер · сегодня в ${formatTime(next.startsAt, tz)}`
    } else
      startLabel = `Вы тренер · ${formatDay(next.startsAt, tz)}, ${formatTime(next.startsAt, tz)}`
  }
  const week = upcoming.slice(1).filter((e) => Date.parse(e.startsAt) - now.getTime() < WEEK_MS)
  return { next, todayCount, startLabel, week }
}

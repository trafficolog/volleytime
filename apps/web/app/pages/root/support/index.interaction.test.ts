// @vitest-environment happy-dom
import type { PlatformSupportTicketRow } from '@volley-time/shared'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, Suspense } from 'vue'

import SupportQueue from './index.vue'

import ErrorState from '~/components/ErrorState.vue'
import SkeletonList from '~/components/SkeletonList.vue'
import { stubPlatformStaff, staffMe } from '~/test-support/platform-staff'

const API = '/api/platform/support/tickets'
const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString()
const apiFetch = vi.fn()
const navigateTo = vi.fn()
let wrapper: VueWrapper | undefined

const NuxtLink = defineComponent({
  props: { to: { type: String, default: '' } },
  setup:
    (p, { slots }) =>
    () =>
      h('a', { href: p.to }, slots.default?.()),
})

const ME = staffMe('support').userId

function ticket(
  id: number,
  over: Partial<PlatformSupportTicketRow> = {},
): PlatformSupportTicketRow {
  return {
    id,
    number: `S-${String(1000 + id)}`,
    topic: `Тема обращения ${id}`,
    channel: 'mini_app',
    status: 'new',
    authorRole: 'player',
    organization: { id: 1, name: 'VolleyTime Минск' },
    createdAt: iso(25),
    updatedAt: iso(25),
    solvedAt: null,
    author: {
      id: 100 + id,
      name: `Автор ${id}`,
      email: `author${id}@example.test`,
      telegramUsername: `author_${id}`,
    },
    assignee: null,
    firstResponseDueAt: new Date(NOW + 180 * 60_000).toISOString(),
    firstRespondedAt: null,
    dueState: 'ok',
    autocloseWarnedAt: null,
    lastMessageAt: iso(25),
    undelivered: null,
    ...over,
  }
}

const OK_NEW = ticket(1)
const NEAR = ticket(2, {
  status: 'in_progress',
  dueState: 'near',
  assignee: { id: ME, name: 'Анна' },
  authorRole: 'coach',
  channel: 'cabinet',
  lastMessageAt: iso(3 * 60),
})
const OVERDUE_FREE = ticket(3, {
  dueState: 'overdue',
  authorRole: 'owner',
  channel: 'bot',
  createdAt: iso(300),
  lastMessageAt: iso(300),
})
const OVERDUE_OTHER = ticket(4, {
  status: 'in_progress',
  dueState: 'overdue',
  assignee: { id: 999, name: 'Сергей' },
})
const ANSWERED = ticket(5, {
  status: 'answered',
  dueState: 'met',
  firstRespondedAt: iso(20),
  createdAt: iso(120),
  lastMessageAt: iso(20),
  undelivered: { at: iso(10), reason: 'no_channel' },
})
const SOLVED = ticket(6, {
  status: 'solved',
  dueState: 'met',
  firstRespondedAt: iso(200),
  createdAt: iso(260),
  solvedAt: iso(100),
})
const GUEST = ticket(7, {
  authorRole: 'visitor',
  channel: 'help_site',
  organization: null,
  author: { id: null, name: 'Лена', email: 'lena@example.test', telegramUsername: null },
})
const ITEMS = [OK_NEW, NEAR, OVERDUE_FREE, OVERDUE_OTHER, ANSWERED, SOLVED, GUEST]

type Handler = (init?: { query?: Record<string, string> }) => unknown
let handlers: Record<string, Handler>

beforeEach(() => {
  apiFetch.mockReset()
  navigateTo.mockReset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  handlers = { [API]: () => ({ items: ITEMS }) }
  apiFetch.mockImplementation(async (url: string, init?: Parameters<Handler>[0]) => {
    const handler = handlers[url]
    if (!handler) throw new Error(`unexpected ${url}`)
    return handler(init)
  })
  vi.stubGlobal('definePageMeta', () => undefined)
  vi.stubGlobal('useHead', () => undefined)
  vi.stubGlobal('navigateTo', navigateTo)
  vi.stubGlobal('createError', (e: unknown) => Object.assign(new Error('createError'), e))
  stubPlatformStaff('support')
  vi.stubGlobal('$fetch', apiFetch)
  vi.stubGlobal('computed', computed)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function render() {
  wrapper = mount(
    defineComponent({ render: () => h(Suspense, null, { default: () => h(SupportQueue) }) }),
    {
      attachTo: document.body,
      global: {
        components: { ErrorState, SkeletonList, NuxtLink },
        stubs: { VtIcon: true },
      },
    },
  )
  await flushPromises()
  return wrapper
}

const row = (w: VueWrapper, id: number) => w.get(`[data-ticket="${id}"]`)
const ids = (w: VueWrapper) =>
  w.findAll('[data-ticket]').map((r) => Number(r.attributes('data-ticket')))
const tab = (w: VueWrapper, key: string) => w.get(`[data-testid="tab-${key}"]`)

describe('root «Поддержка»: очередь обращений (29.3.2, R-12)', () => {
  it('loads the queue once and shows active tickets, the most urgent first', async () => {
    const w = await render()
    expect(apiFetch).toHaveBeenCalledTimes(1)
    expect(apiFetch).toHaveBeenCalledWith(API, { query: { status: 'all' } })
    // просроченные, близкие к сроку, остальные; решённых нет на вкладке «Активные»
    expect(ids(w)).toEqual([3, 4, 2, 1, 7, 5])
    expect(tab(w, 'active').attributes('aria-pressed')).toBe('true')
  })

  it('shows counters: new, in progress, waiting for the user, median first response', async () => {
    const w = await render()
    const kpis = w.get('[data-testid="mod-kpis"]').text()
    expect(kpis).toContain('Новые')
    expect(kpis).toContain('В работе')
    expect(kpis).toContain('Ждут пользователя')
    expect(kpis).toContain('Первый ответ')
    // новых: 1, 3, 7 → 3; в работе: 2, 4 → 2 (1 просрочено, 1 близко); ждёт: 5 → 1
    expect(w.get('[data-kpi="new"]').text()).toContain('3')
    expect(w.get('[data-kpi="in-progress"]').text()).toContain('2')
    expect(w.get('[data-kpi="in-progress"]').text()).toContain('1 просрочено · 1 близко к сроку')
    expect(w.get('[data-kpi="waiting"]').text()).toContain('1')
    // ответили: №5 за 100 мин, №6 за 60 мин → медиана 80 мин
    expect(w.get('[data-kpi="median"]').text()).toContain('1 ч 20 мин')
  })

  it('renders number, topic, author with role and organization, channel, status, wait and due', async () => {
    const w = await render()
    const r = row(w, 3).text()
    expect(r).toContain('S-1003')
    expect(r).toContain('Тема обращения 3')
    expect(r).toContain('Автор 3')
    expect(r).toContain('организатор')
    expect(r).toContain('VolleyTime Минск')
    expect(r).toContain('Бот')
    expect(r).toContain('новое')
    expect(r).toContain('5 ч')
    expect(r).toContain('просрочено')
    expect(row(w, 2).text()).toContain('осталось 1 ч')
    expect(row(w, 2).text()).toContain('в работе')
    expect(row(w, 2).text()).toContain('Анна')
    expect(row(w, 2).text()).toContain('Кабинет')
    expect(row(w, 1).text()).toContain('в срок')
    expect(row(w, 3).attributes('data-due')).toBe('overdue')
  })

  it('does not show contacts of registered users; a visitor without login is shown by email', async () => {
    const w = await render()
    const text = w.text()
    expect(text).not.toContain('author1@example.test')
    expect(text).not.toContain('@author_1')
    expect(text).not.toContain('author_2')
    expect(row(w, 7).text()).toContain('без входа')
    expect(row(w, 7).text()).toContain('lena@example.test')
    expect(row(w, 7).text()).toContain('help.volleytime.by')
  })

  it('marks a ticket whose answer was not delivered', async () => {
    const w = await render()
    expect(row(w, 5).get('[data-testid="undelivered"]').text()).toContain('не доставлено')
    expect(row(w, 1).find('[data-testid="undelivered"]').exists()).toBe(false)
  })

  it('«Мои»: own tickets and an overdue one without an assignee cannot be hidden', async () => {
    const w = await render()
    await tab(w, 'mine').trigger('click')
    expect(ids(w)).toEqual([3, 2])
    expect(ids(w)).not.toContain(4)
  })

  it('«Мои» keeps the unassigned overdue ticket while the role is still loading', async () => {
    stubPlatformStaff('pending')
    const w = await render()
    await tab(w, 'mine').trigger('click')
    expect(ids(w)).toEqual([3])
  })

  it('«Новые» and «Все» (the latter includes solved)', async () => {
    const w = await render()
    await tab(w, 'new').trigger('click')
    expect(ids(w)).toEqual([3, 1, 7])
    await tab(w, 'all').trigger('click')
    expect(ids(w)).toEqual([3, 4, 2, 1, 7, 5, 6])
    expect(tab(w, 'all').attributes('aria-pressed')).toBe('true')
  })

  it('filters by the author role and by «не доставлено»', async () => {
    const w = await render()
    await w.get('[data-testid="role-coach"]').trigger('click')
    expect(ids(w)).toEqual([2])
    await w.get('[data-testid="role-organizer"]').trigger('click')
    expect(ids(w)).toEqual([3])
    await w.get('[data-testid="role-player"]').trigger('click')
    expect(ids(w)).toEqual([4, 1, 5])
    await w.get('[data-testid="role-all"]').trigger('click')
    await w.get('[data-testid="undelivered-toggle"]').trigger('click')
    expect(ids(w)).toEqual([5])
    expect(w.get('[data-testid="undelivered-toggle"]').attributes('aria-pressed')).toBe('true')
  })

  it('every row opens the ticket card (29.3.3) from its topic', async () => {
    const w = await render()
    for (const id of ids(w)) {
      const link = row(w, id).get(`a[href="/root/support/${id}"]`)
      expect(link.text()).toContain(`Тема обращения ${id}`)
    }
  })

  it('has no buttons that change a ticket: the queue only reads', async () => {
    const w = await render()
    expect(w.findAll('[data-ticket] button')).toHaveLength(0)
  })

  it('empty queue, error with retry, 401 to login, 403 as access denied', async () => {
    handlers[API] = () => ({ items: [] })
    const w = await render()
    expect(w.get('[data-testid="queue-empty"]').text()).toContain('Обращений нет')
    w.unmount()
    wrapper = undefined

    let fail = true
    handlers[API] = () => {
      if (fail) throw Object.assign(new Error('x'), { statusCode: 500 })
      return { items: ITEMS }
    }
    const w2 = await render()
    expect(w2.text()).toContain('Не удалось загрузить обращения')
    fail = false
    await w2.get('button.vt-btn').trigger('click')
    await flushPromises()
    expect(w2.find('[data-ticket="1"]').exists()).toBe(true)
    w2.unmount()
    wrapper = undefined

    handlers[API] = () => {
      throw Object.assign(new Error('x'), { statusCode: 401 })
    }
    await render()
    expect(navigateTo).toHaveBeenCalledWith('/auth/login')
  })

  it('a role without access (403 from the API) gets the access denied error, not an empty queue', async () => {
    handlers[API] = () => {
      throw Object.assign(new Error('x'), { statusCode: 403 })
    }
    const errors: unknown[] = []
    wrapper = mount(
      defineComponent({
        render: () => h(Suspense, null, { default: () => h(SupportQueue) }),
      }),
      {
        attachTo: document.body,
        global: {
          components: { ErrorState, SkeletonList, NuxtLink },
          stubs: { VtIcon: true },
          config: { errorHandler: (e) => errors.push(e) },
        },
      },
    )
    await flushPromises()
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ statusCode: 403, message: 'Нет доступа к разделу' })
    expect(wrapper.findAll('[data-ticket]')).toHaveLength(0)
  })
})

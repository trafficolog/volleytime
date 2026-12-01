// @vitest-environment happy-dom
import type {
  UserDuplicatePair,
  UserMergeSummary,
  UserMergesList,
  UserDuplicatesList,
} from '@volley-time/shared'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, Suspense } from 'vue'

import Duplicates from './duplicates.vue'

import { stubPlatformStaff, type StaffState } from '~/test-support/platform-staff'

/** «Возможные дубли» и история склеек в Root Admin (30.4.4, R-11): только Owner и Admin (usersManage). */

const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const DAY = 86_400_000
const DUPLICATES = '/api/platform/users/duplicates'
const DISMISS = '/api/platform/users/duplicates/dismiss'
const MERGE = '/api/platform/users/merge'
const MERGES = '/api/platform/users/merges'
const apiFetch = vi.fn()
const navigateTo = vi.fn()
const toastShow = vi.fn()
let wrapper: VueWrapper | undefined

const PAIR_1: UserDuplicatePair = {
  accounts: [
    {
      id: 1,
      name: 'Маша Волкова',
      email: null,
      telegramUsername: 'm_volk',
      telegramLinked: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      groups: 2,
      bookings: 14,
    },
    {
      id: 2,
      name: 'Maria Volk',
      email: 'maria@vt.by',
      telegramUsername: null,
      telegramLinked: false,
      createdAt: '2026-03-01T00:00:00.000Z',
      groups: 1,
      bookings: 3,
    },
  ],
  reasons: ['name', 'phone'],
}
const PAIR_2: UserDuplicatePair = {
  accounts: [
    { ...PAIR_1.accounts[0], id: 10, name: 'Сергей Богдан', telegramUsername: 'sergey_b' },
    { ...PAIR_1.accounts[1], id: 11, name: 'Sergey B.', email: 's.bogdan@vt.by' },
  ],
  reasons: ['phone'],
}

function merge(id: number, over: Partial<UserMergeSummary> = {}): UserMergeSummary {
  return {
    id,
    primary: { id: 20, name: 'Олег Ким' },
    secondary: { id: 21, name: 'Oleg K.' },
    author: { id: 9, name: 'Анна Админ' },
    createdAt: new Date(NOW - 2 * DAY).toISOString(),
    undoUntil: new Date(NOW + 5 * DAY).toISOString(),
    undoneAt: null,
    canUndo: true,
    moved: {
      bookings: 4,
      payments: 2,
      subscriptions: 1,
      autoBookings: 0,
      inviteRequests: 0,
      memberships: 1,
      mergedMemberships: 0,
      ownedGroups: 0,
      signInMethods: 1,
    },
    ...over,
  }
}
const ACTIVE = merge(5)
const UNDONE = merge(4, { undoneAt: new Date(NOW - DAY).toISOString(), canUndo: false })
const EXPIRED = merge(3, {
  createdAt: new Date(NOW - 9 * DAY).toISOString(),
  undoUntil: new Date(NOW - 2 * DAY).toISOString(),
  canUndo: false,
})
const SUPERSEDED = merge(2, { canUndo: false })

type Handler = (init?: { method?: string; body?: unknown }) => unknown
let handlers: Record<string, Handler>
let pairs: UserDuplicatePair[]
let merges: UserMergeSummary[]

function apiError(status: number, code: string, extra: Record<string, unknown> = {}) {
  return Object.assign(new Error(code), { statusCode: status, data: { data: { code, ...extra } } })
}

beforeEach(() => {
  apiFetch.mockReset()
  navigateTo.mockReset()
  toastShow.mockReset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  pairs = [PAIR_1, PAIR_2]
  merges = [ACTIVE, UNDONE, EXPIRED, SUPERSEDED]
  handlers = {
    [DUPLICATES]: () => ({ pairs }) satisfies UserDuplicatesList,
    [MERGES]: () => ({ items: merges }) satisfies UserMergesList,
  }
  apiFetch.mockImplementation(async (url: string, init?: Parameters<Handler>[0]) => {
    const handler = handlers[url]
    if (!handler) throw new Error(`unexpected ${url}`)
    return handler(init)
  })
  vi.stubGlobal('definePageMeta', () => undefined)
  vi.stubGlobal('useHead', () => undefined)
  vi.stubGlobal('navigateTo', navigateTo)
  vi.stubGlobal('createError', (e: unknown) => Object.assign(new Error('createError'), e))
  vi.stubGlobal('useToast', () => ({ show: toastShow }))
  vi.stubGlobal('$fetch', apiFetch)
  stubPlatformStaff('owner')
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function render(role: StaffState = 'owner') {
  stubPlatformStaff(role)
  wrapper = mount(
    defineComponent({ render: () => h(Suspense, null, { default: () => h(Duplicates) }) }),
    {
      attachTo: document.body,
      global: { stubs: { VtIcon: true, NuxtLink: { template: '<a><slot /></a>' } } },
    },
  )
  await flushPromises()
  return wrapper
}

const calls = (url: string, method?: string) =>
  apiFetch.mock.calls.filter(
    ([u, init]) => u === url && (method ? (init as { method?: string })?.method === method : true),
  )
const pair = (w: VueWrapper, key: string) => w.get(`[data-pair="${key}"]`)
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')
const q = <T extends HTMLElement>(selector: string) => document.body.querySelector<T>(selector)
async function click(el: Element | null) {
  expect(el).not.toBeNull()
  ;(el as HTMLElement).click()
  await flushPromises()
}

describe('root «Возможные дубли» (30.4.4, R-11)', () => {
  it('shows pairs: both accounts, the reason, sign-in method and activity', async () => {
    const w = await render()
    expect(calls(DUPLICATES)).toHaveLength(1)
    expect(w.findAll('[data-pair]')).toHaveLength(2)
    const p = pair(w, '1-2').text()
    expect(p).toContain('Маша Волкова')
    expect(p).toContain('@m_volk')
    expect(p).toContain('Telegram · 14 записей · 2 группы')
    expect(p).toContain('Maria Volk')
    expect(p).toContain('maria@vt.by')
    expect(p).toContain('email · 3 записи · 1 группа')
    expect(p).toContain('одинаковое имя и один телефон')
    expect(pair(w, '10-11').text()).toContain('один телефон')
  })

  it('does not show phone or numeric Telegram id', async () => {
    const w = await render()
    expect(w.text()).not.toMatch(/\+375|telegramUserId|phone/)
  })

  it('empty list and load error with retry', async () => {
    pairs = []
    let w = await render()
    expect(w.get('[data-testid="pairs-empty"]').text()).toContain('Дублей не найдено')
    w.unmount()
    wrapper = undefined
    pairs = [PAIR_1]
    handlers[DUPLICATES] = () => {
      throw apiError(500, 'internal_error')
    }
    w = await render()
    expect(w.text()).toContain('Не удалось загрузить')
    handlers[DUPLICATES] = () => ({ pairs })
    await w.get('[data-testid="duplicates-error"] button').trigger('click')
    await flushPromises()
    expect(w.findAll('[data-pair]')).toHaveLength(1)
  })

  it('«Разные люди» hides the pair after the request', async () => {
    const w = await render()
    handlers[DISMISS] = () => ({ dismissed: true })
    await pair(w, '1-2').get('[data-testid="pair-dismiss"]').trigger('click')
    await flushPromises()
    expect(calls(DISMISS, 'POST')).toHaveLength(1)
    expect(calls(DISMISS)[0]![1]).toMatchObject({ method: 'POST', body: { userIds: [1, 2] } })
    expect(w.findAll('[data-pair]').map((e) => e.attributes('data-pair'))).toEqual(['10-11'])
  })

  it('«Разные люди»: a failure keeps the pair and says why', async () => {
    const w = await render()
    handlers[DISMISS] = () => {
      throw apiError(500, 'internal_error')
    }
    await pair(w, '1-2').get('[data-testid="pair-dismiss"]').trigger('click')
    await flushPromises()
    expect(w.findAll('[data-pair]')).toHaveLength(2)
    expect(w.get('[role="alert"]').text()).toContain('Не удалось')
  })

  it('«Объединить» opens a dialog: the older account is the primary by default, with a summary', async () => {
    const w = await render()
    await pair(w, '1-2').get('[data-testid="pair-merge"]').trigger('click')
    await flushPromises()
    const d = dialog()!
    expect(d.textContent).toContain('Объединить в «Маша Волкова»?')
    expect(q<HTMLInputElement>('input[name="merge-primary"][value="1"]')!.checked).toBe(true)
    expect(q<HTMLInputElement>('input[name="merge-primary"][value="2"]')!.checked).toBe(false)
    // сводка: что перенесётся и что останется
    expect(d.textContent).toContain('Записи, платежи, абонементы и членства')
    expect(d.textContent).toContain('Оба способа входа останутся рабочими')
    expect(d.textContent).toContain('Сессии второй записи закроются')
    expect(d.textContent).toContain('7 дней')
    expect(d.textContent).toContain('журнал')
    expect(calls(MERGE)).toHaveLength(0)
  })

  it('choosing the other primary swaps who is merged into whom', async () => {
    const w = await render()
    handlers[MERGE] = () => merge(9)
    await pair(w, '1-2').get('[data-testid="pair-merge"]').trigger('click')
    await flushPromises()
    const second = q<HTMLInputElement>('input[name="merge-primary"][value="2"]')!
    second.click()
    second.dispatchEvent(new Event('change', { bubbles: true }))
    await flushPromises()
    expect(dialog()!.textContent).toContain('Объединить в «Maria Volk»?')
    await click(q('[data-testid="merge-confirm"]'))
    expect(calls(MERGE)[0]![1]).toMatchObject({
      method: 'POST',
      body: { primaryUserId: 2, secondaryUserId: 1 },
    })
  })

  it('a successful merge closes the dialog, drops the pair, reloads history and confirms', async () => {
    const w = await render()
    handlers[MERGE] = () => merge(9)
    await pair(w, '1-2').get('[data-testid="pair-merge"]').trigger('click')
    await flushPromises()
    const before = calls(MERGES).length
    await click(q('[data-testid="merge-confirm"]'))
    expect(calls(MERGE)[0]![1]).toMatchObject({
      method: 'POST',
      body: { primaryUserId: 1, secondaryUserId: 2 },
    })
    expect(dialog()).toBeNull()
    expect(w.findAll('[data-pair]').map((e) => e.attributes('data-pair'))).toEqual(['10-11'])
    expect(calls(MERGES).length).toBe(before + 1)
    expect(toastShow).toHaveBeenCalledWith(expect.stringContaining('записано в журнал'))
  })

  it('a refused merge lists every blocking reason in plain words and keeps the pair', async () => {
    const w = await render()
    handlers[MERGE] = () => {
      throw apiError(409, 'platform.user_merge_conflict', {
        conflicts: [
          { reason: 'same_event', ids: [7] },
          { reason: 'both_email', ids: [] },
        ],
      })
    }
    await pair(w, '1-2').get('[data-testid="pair-merge"]').trigger('click')
    await flushPromises()
    await click(q('[data-testid="merge-confirm"]'))
    expect(dialog()).not.toBeNull()
    const items = [...document.body.querySelectorAll('[data-testid="merge-conflicts"] li')].map(
      (li) => li.textContent,
    )
    expect(items).toHaveLength(2)
    expect(items[0]).toContain('одно событие')
    expect(items[1]).toContain('email')
    expect(w.findAll('[data-pair]')).toHaveLength(2)
  })

  it('a stale pair (already merged elsewhere) refreshes the list', async () => {
    const w = await render()
    handlers[MERGE] = () => {
      throw apiError(409, 'platform.user_merged')
    }
    await pair(w, '1-2').get('[data-testid="pair-merge"]').trigger('click')
    await flushPromises()
    pairs = [PAIR_2]
    await click(q('[data-testid="merge-confirm"]'))
    expect(dialog()!.textContent).toContain('уже склеена')
    expect(calls(DUPLICATES).length).toBe(2)
    expect(w.findAll('[data-pair]')).toHaveLength(1)
  })

  it('history: who, when, what moved, and the status of each merge', async () => {
    const w = await render()
    expect(calls(MERGES)).toHaveLength(1)
    const rows = w.findAll('[data-merge]')
    expect(rows.map((r) => r.attributes('data-merge'))).toEqual(['5', '4', '3', '2'])
    const a = w.get('[data-merge="5"]').text()
    expect(a).toContain('Oleg K.')
    expect(a).toContain('Олег Ким')
    expect(a).toContain('Анна Админ')
    expect(a).toContain('записей: 4')
    expect(a).toContain('платежей: 2')
    expect(a).toContain('5 дн.')
    expect(w.get('[data-merge="4"]').text()).toContain('отменена')
    expect(w.get('[data-merge="3"]').text()).toContain('срок отмены истёк')
    expect(w.get('[data-merge="2"]').text()).toContain('более позднюю')
  })

  it('«Отменить» only where the server allows it', async () => {
    const w = await render()
    expect(w.get('[data-merge="5"]').find('[data-testid="undo-open"]').exists()).toBe(true)
    for (const id of ['4', '3', '2']) {
      expect(w.get(`[data-merge="${id}"]`).find('[data-testid="undo-open"]').exists()).toBe(false)
    }
  })

  it('undo asks for confirmation, then restores and reloads both lists', async () => {
    const w = await render()
    handlers[`${MERGES}/5/undo`] = () => ({
      ...ACTIVE,
      undoneAt: new Date(NOW).toISOString(),
      canUndo: false,
    })
    await w.get('[data-merge="5"] [data-testid="undo-open"]').trigger('click')
    await flushPromises()
    expect(dialog()!.textContent).toContain('Отменить склейку')
    expect(dialog()!.textContent).toContain('Oleg K.')
    expect(calls(`${MERGES}/5/undo`)).toHaveLength(0)
    const dupBefore = calls(DUPLICATES).length
    const mergesBefore = calls(MERGES).length
    await click(q('[data-testid="undo-confirm"]'))
    expect(calls(`${MERGES}/5/undo`, 'POST')).toHaveLength(1)
    expect(dialog()).toBeNull()
    expect(calls(DUPLICATES).length).toBe(dupBefore + 1)
    expect(calls(MERGES).length).toBe(mergesBefore + 1)
    expect(toastShow).toHaveBeenCalledWith(expect.stringContaining('отменена'))
  })

  it('undo refused out of order or on conflict explains what to do', async () => {
    const w = await render()
    handlers[`${MERGES}/5/undo`] = () => {
      throw apiError(409, 'platform.user_merge_not_last')
    }
    await w.get('[data-merge="5"] [data-testid="undo-open"]').trigger('click')
    await flushPromises()
    await click(q('[data-testid="undo-confirm"]'))
    expect(dialog()!.textContent).toContain('более позднюю склейку')
    handlers[`${MERGES}/5/undo`] = () => {
      throw apiError(409, 'platform.user_merge_conflict', {
        conflicts: [{ reason: 'membership_changed', ids: [3] }],
      })
    }
    await click(q('[data-testid="undo-confirm"]'))
    const items = [...document.body.querySelectorAll('[data-testid="merge-conflicts"] li')]
    expect(items).toHaveLength(1)
    expect(items[0]!.textContent).toContain('членство')
  })

  it('empty history', async () => {
    merges = []
    const w = await render()
    expect(w.get('[data-testid="merges-empty"]').text()).toContain('Склеек пока не было')
  })
})

describe('root «Возможные дубли»: only Owner and Admin (usersManage)', () => {
  it.each(['owner', 'admin'] as const)('%s sees the screen and its buttons', async (role) => {
    const w = await render(role)
    expect(w.findAll('[data-testid="pair-merge"]')).toHaveLength(2)
    expect(w.findAll('[data-testid="pair-dismiss"]')).toHaveLength(2)
    expect(w.findAll('[data-testid="undo-open"]')).toHaveLength(1)
  })

  it.each(['support', 'moderator', 'analyst'] as const)(
    '%s sees no pairs, no history, no buttons and sends no request',
    async (role) => {
      const w = await render(role)
      expect(apiFetch).not.toHaveBeenCalled()
      expect(w.find('[data-testid="merge-forbidden"]').exists()).toBe(true)
      expect(w.findAll('[data-pair]')).toHaveLength(0)
      expect(w.findAll('[data-merge]')).toHaveLength(0)
      expect(w.findAll('button')).toHaveLength(0)
    },
  )

  it.each(['pending', 'error'] as const)(
    'while the role is %s nothing is shown and nothing is requested',
    async (state) => {
      const w = await render(state)
      expect(apiFetch).not.toHaveBeenCalled()
      expect(w.findAll('button')).toHaveLength(0)
      expect(w.findAll('[data-pair]')).toHaveLength(0)
    },
  )

  it('a 403 from the server (role changed meanwhile) shows the access notice, not a list', async () => {
    handlers[DUPLICATES] = () => {
      throw apiError(403, 'forbidden.platform_role')
    }
    const w = await render()
    expect(w.find('[data-testid="merge-forbidden"]').exists()).toBe(true)
    expect(w.findAll('[data-pair]')).toHaveLength(0)
  })

  it('a 401 from the server sends to login', async () => {
    handlers[DUPLICATES] = () => {
      throw apiError(401, 'unauthorized')
    }
    await render()
    expect(navigateTo).toHaveBeenCalledWith('/auth/login')
  })
})

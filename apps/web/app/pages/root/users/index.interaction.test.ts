// @vitest-environment happy-dom
import type { PlatformUserRow, PlatformUsersPage, UserDuplicatePair } from '@volley-time/shared'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, onBeforeUnmount, ref, Suspense, watch } from 'vue'

import UsersIndex from './index.vue'

import { stubPlatformStaff, type StaffState } from '~/test-support/platform-staff'

/** Список пользователей Root Admin: вход в «Возможные дубли» и пометка склеенных записей (30.4.4). */

let wrapper: VueWrapper | undefined
const apiFetch = vi.fn()
let pairs: UserDuplicatePair[] = []
const NOW = '2026-12-01T10:00:00.000Z'

const user = (id: number, over: Partial<PlatformUserRow> = {}): PlatformUserRow => ({
  id,
  name: `Пользователь ${id}`,
  email: `u${id}@vt.by`,
  telegramUsername: null,
  telegramLinked: false,
  groups: 1,
  topRole: 'player',
  bookings: 2,
  lastActivityAt: NOW,
  createdAt: NOW,
  blocked: false,
  isRootAdmin: false,
  mergedIntoUserId: null,
  ...over,
})

const PAGE: PlatformUsersPage = {
  items: [user(5), user(6, { mergedIntoUserId: 5 })],
  counts: { all: 2, telegram: 0, email: 2, active: 2, blocked: 0, newThisWeek: 0 },
  total: 2,
  page: 1,
  pageSize: 20,
}

const account = (id: number, name: string, over = {}) => ({
  id,
  name,
  email: null,
  telegramUsername: null,
  telegramLinked: false,
  createdAt: NOW,
  groups: 1,
  bookings: 2,
  ...over,
})
const pair = (a: number, b: number): UserDuplicatePair => ({
  accounts: [
    account(a, 'Маша Волкова', { telegramUsername: 'm_volk', telegramLinked: true }),
    account(b, 'Maria Volk', { email: 'maria@vt.by' }),
  ],
  reasons: ['name'],
})

beforeEach(() => {
  apiFetch.mockReset().mockImplementation(async () => ({ pairs }))
  pairs = []
  vi.stubGlobal('$fetch', apiFetch)
  vi.stubGlobal('useToast', () => ({ show: vi.fn() }))
  vi.stubGlobal('definePageMeta', () => undefined)
  vi.stubGlobal('useHead', () => undefined)
  vi.stubGlobal('useRoute', () => ({ query: {}, params: {} }))
  vi.stubGlobal('useRouter', () => ({ push: vi.fn(), replace: vi.fn() }))
  vi.stubGlobal('useFetch', async () => ({
    data: ref(PAGE),
    pending: ref(false),
    error: ref(null),
    refresh: vi.fn().mockResolvedValue(undefined),
  }))
  vi.stubGlobal('navigateTo', vi.fn())
  vi.stubGlobal('createError', (e: unknown) => e)
  for (const [name, value] of Object.entries({ computed, watch, ref, onBeforeUnmount })) {
    vi.stubGlobal(name, value)
  }
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

async function render(state: StaffState) {
  stubPlatformStaff(state)
  wrapper = mount(
    defineComponent({ render: () => h(Suspense, null, { default: () => h(UsersIndex) }) }),
    {
      attachTo: document.body,
      global: {
        stubs: {
          VtIcon: true,
          SkeletonList: true,
          ErrorState: true,
          EmptyState: true,
          NuxtLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
        },
      },
    },
  )
  await flushPromises()
  return wrapper
}

const duplicatesLink = (w: VueWrapper) => w.find('a[href="/root/users/duplicates"]')

describe('root «Пользователи»: «Возможные дубли» (30.4.4)', () => {
  it.each(['owner', 'admin'] as const)(
    '%s sees the link to the duplicates screen',
    async (role) => {
      const w = await render(role)
      expect(duplicatesLink(w).exists()).toBe(true)
      expect(duplicatesLink(w).text()).toContain('Возможные дубли')
    },
  )

  it.each(['support', 'moderator', 'analyst', 'pending', 'error'] as StaffState[])(
    '%s does not see the link, the list stays readable',
    async (state) => {
      const w = await render(state)
      expect(duplicatesLink(w).exists()).toBe(false)
      expect(w.findAll('[data-user-row]')).toHaveLength(2)
    },
  )

  it('marks a merged account and links to the one it was merged into', async () => {
    const w = await render('support')
    const rows = w.findAll('[data-user-row]')
    expect(rows[0]!.find('[data-testid="user-merged"]').exists()).toBe(false)
    const mark = rows[1]!.get('[data-testid="user-merged"]')
    expect(mark.text()).toContain('склеена с usr_5')
    expect(mark.find('a').attributes('href')).toBe('/root/users/5')
  })

  it('owner sees the compact «Возможные дубли» card with the first pairs and a link to all', async () => {
    pairs = [pair(1, 2), pair(3, 4), pair(5, 6), pair(7, 8)]
    const w = await render('owner')
    expect(apiFetch).toHaveBeenCalledWith('/api/platform/users/duplicates')
    expect(w.get('[data-testid="duplicates-card"]').text()).toContain('Один человек вошёл')
    expect(w.findAll('[data-pair]')).toHaveLength(3)
    expect(w.get('[data-testid="duplicates-all"]').text()).toContain('Все пары (4)')
  })

  it('the card stays hidden while there are no pairs', async () => {
    const w = await render('admin')
    expect(w.find('[data-testid="duplicates-card"]').exists()).toBe(false)
    expect(w.findAll('[data-user-row]')).toHaveLength(2)
  })

  it.each(['support', 'moderator', 'analyst', 'pending', 'error'] as StaffState[])(
    '%s gets no card and no request for pairs',
    async (state) => {
      pairs = [pair(1, 2)]
      const w = await render(state)
      expect(apiFetch).not.toHaveBeenCalled()
      expect(w.find('[data-testid="duplicates-card"]').exists()).toBe(false)
      expect(w.findAll('[data-pair]')).toHaveLength(0)
    },
  )
})

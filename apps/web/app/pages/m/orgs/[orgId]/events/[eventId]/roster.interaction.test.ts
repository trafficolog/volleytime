// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, onUnmounted, reactive, ref, Suspense, watch } from 'vue'

import Roster from './roster.vue'

import AttendanceMarks from '~/components/AttendanceMarks.vue'
import RosterPaySheet from '~/components/RosterPaySheet.vue'

const path = '/m/orgs/30/events/71/roster'
const route = reactive({ params: { orgId: '30', eventId: '71' }, fullPath: path })
const START = '2026-11-20T17:00:00.000Z'
const event = {
  id: 71,
  organizationId: 30,
  title: 'Основа',
  status: 'published',
  startsAt: START,
  coachUserIds: [5],
}
const bookingRow = {
  id: 1,
  eventId: 71,
  status: 'confirmed',
  markable: true,
  seats: 1,
  waitlistSeats: 0,
  bookedAt: START,
  attendance: { seats: null, source: null, markedAt: null },
  user: { id: 9, name: 'Артём', telegramUsername: null, image: null },
}
let eventData = ref({ event })
let orgData = ref({
  organization: { id: 30 },
  myMember: { role: 'owner', status: 'active', userId: 1 },
})
let rosterFixture: unknown[] = [bookingRow]
let confirmAnswer = true
const levelsData = ref({
  levels: [
    { code: 'v2', title: 'В2', description: '', sortOrder: 2 },
    { code: 'v3', title: 'В3', description: '', sortOrder: 3 },
  ],
})
const apiFetch = vi.fn(async (url: string, options?: { method?: string }) => {
  if (options?.method === 'PATCH') return { saved: 1, bookings: [] }
  if (options?.method === 'POST' && url.endsWith('/payment-confirm')) return { claim: {} }
  if (url.endsWith('/bookings')) return { bookings: rosterFixture }
  throw new Error(`Unexpected GET ${url}`)
})

vi.stubGlobal('definePageMeta', () => undefined)
vi.stubGlobal('useRoute', () => route)
vi.stubGlobal('useOrgTimezone', () => ({ tz: 'Europe/Minsk' }))
vi.stubGlobal('computed', computed)
vi.stubGlobal('ref', ref)
vi.stubGlobal('watch', watch)
vi.stubGlobal('onUnmounted', onUnmounted)
vi.stubGlobal('$fetch', apiFetch)
vi.stubGlobal('apiErrorMessage', (_c: unknown, fallback: string) => fallback)
vi.stubGlobal('apiErrorCode', () => undefined)
vi.stubGlobal('useTelegram', () => ({
  confirm: async () => confirmAnswer,
  haptic: () => undefined,
}))
vi.stubGlobal('useFetch', (url: (() => string) | string) => {
  const u = typeof url === 'function' ? url() : url
  if (u === '/api/levels')
    return { data: levelsData, error: ref(null), status: ref('success'), refresh: vi.fn() }
  if (u.endsWith('/30'))
    return { data: orgData, error: ref(null), status: ref('success'), refresh: vi.fn() }
  return { data: eventData, error: ref(null), status: ref('success'), refresh: vi.fn() }
})

async function render() {
  const host = defineComponent({ render: () => h(Suspense, null, { default: () => h(Roster) }) })
  const wrapper = mount(host, {
    global: {
      components: { AttendanceMarks, RosterPaySheet },
      stubs: {
        NuxtLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
        VtMiniHeader: {
          props: ['title', 'sub', 'back'],
          template: '<header :data-back="back"><h1>{{ title }}</h1></header>',
        },
        VtIcon: { template: '<i />' },
        VtAvatar: { template: '<span />' },
        VtChip: { template: '<span><slot /></span>' },
        VtSheet: {
          props: ['modelValue', 'title'],
          template: '<div v-if="modelValue" role="dialog"><h2>{{ title }}</h2><slot /></div>',
        },
        ErrorState: { props: ['message'], template: '<div role="alert">{{ message }}</div>' },
        SkeletonList: { template: '<div>Loading</div>' },
      },
    },
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-20T18:00:00.000Z'))
  route.params.orgId = '30'
  route.params.eventId = '71'
  eventData = ref({ event })
  orgData = ref({
    organization: { id: 30 },
    myMember: { role: 'owner', status: 'active', userId: 1 },
  })
  rosterFixture = [bookingRow]
  confirmAnswer = true
  apiFetch.mockClear()
})
afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('Mini App roster for attendance (M-26)', () => {
  it('lets the owner mark attendance and links back to management', async () => {
    const w = await render()
    expect(w.text()).toContain('Основа')
    expect(w.find('button[aria-label="Пришёл: Артём"]').exists()).toBe(true)
    expect(w.get('header').attributes('data-back')).toBe('/m/orgs/30/events/71/manage')
    w.unmount()
  })

  it('lets the coach of the event in without any money request or amount', async () => {
    orgData = ref({
      organization: { id: 30 },
      myMember: { role: 'coach', status: 'active', userId: 5 },
    })
    const w = await render()
    expect(w.find('button[aria-label="Пришёл: Артём"]').exists()).toBe(true)
    expect(w.get('header').attributes('data-back')).toBe('/m/orgs/30/events/71')
    const urls = apiFetch.mock.calls.map(([url]) => url)
    expect(urls.some((u) => u.includes('/payments') || u.includes('/price'))).toBe(false)
    // денег нет: ни сумм, ни статусов оплаты, ни счётчика «к оплате»
    expect(w.text()).not.toMatch(/BYN|к оплате|оплачено|Принять|Подтвердить/)
    expect(w.find('[data-testid="pay-line"]').exists()).toBe(false)
    w.unmount()
  })

  it('a coach without the flag sees the hint to ask for payment acceptance, never an amount (30.2.3)', async () => {
    orgData = ref({
      organization: { id: 30 },
      myMember: { role: 'coach', status: 'active', userId: 5, canAcceptPayment: false },
    })
    const w = await render()
    expect(w.get('[data-testid="roster-money-hint"]').text()).toContain(
      'попросите включить приём оплаты',
    )
    w.unmount()
  })

  it('shows level, position chips and the four counters to the owner (30.2.3)', async () => {
    rosterFixture = [
      {
        ...bookingRow,
        level: 'v3',
        position: 'setter',
        pendingPaymentIds: [5],
        paidSeats: 0,
        paymentClaim: null,
      },
    ]
    const w = await render()
    expect(w.text()).toContain('В3')
    expect(w.get('[data-testid="position-chip"]').text()).toBe('связ. 1')
    expect(w.findAll('.attendance__counts .vt-cap').map((e) => e.text())).toContain('к оплате')
    expect(w.find('[data-testid="roster-money-hint"]').exists()).toBe(false)
    w.unmount()
  })

  it('a coach after +24 h sees the closed window', async () => {
    vi.setSystemTime(new Date('2026-11-22T00:00:00.000Z'))
    orgData = ref({
      organization: { id: 30 },
      myMember: { role: 'coach', status: 'active', userId: 5 },
    })
    const w = await render()
    expect(w.text()).toContain('Окно отметки закрыто')
    expect(w.find('button[aria-label="Пришёл: Артём"]').exists()).toBe(false)
    expect(w.find('.attendance__static').exists()).toBe(true)
    w.unmount()
  })

  it.each([
    ['a coach of another event', { role: 'coach', status: 'active', userId: 6 }],
    ['a player', { role: 'player', status: 'active', userId: 9 }],
  ])('refuses %s and loads no roster', async (_name, member) => {
    orgData = ref({ organization: { id: 30 }, myMember: member })
    const w = await render()
    expect(w.text()).toContain('Нужны права')
    expect(w.find('button[aria-label="Пришёл: Артём"]').exists()).toBe(false)
    expect(apiFetch.mock.calls.filter(([url]) => url.endsWith('/bookings'))).toHaveLength(0)
    w.unmount()
  })

  const claimRow = {
    ...bookingRow,
    status: 'pending_payment',
    markable: false,
    pendingPaymentIds: [5],
    paidSeats: 0,
    method: 'transfer',
    paymentClaim: { method: 'transfer', claimedAt: START, amount: 1500, currency: 'BYN' },
  }
  const openSheet = async (w: Awaited<ReturnType<typeof render>>) => {
    await w
      .get('[data-testid="pay-line"]')
      .findAll('button')
      .find((b) => b.text() === 'Подтвердить')!
      .trigger('click')
    await flushPromises()
  }

  it('a coach with the payment flag sees the claim in the row and confirms it in the sheet (30.2.2, 30.2.3)', async () => {
    orgData = ref({
      organization: { id: 30 },
      myMember: { role: 'coach', status: 'active', userId: 5, canAcceptPayment: true },
    })
    rosterFixture = [claimRow]
    const w = await render()
    expect(w.get('[data-testid="pay-line"]').text()).toContain('говорит, что перевёл')
    expect(w.find('[data-testid="roster-money-hint"]').exists()).toBe(false)
    await openSheet(w)
    const sheet = w.get('[role="dialog"]')
    expect(sheet.text()).toContain('15,00')
    apiFetch.mockClear()
    await sheet
      .findAll('button')
      .find((b) => b.text() === 'Перевод пришёл')!
      .trigger('click')
    await flushPromises()
    expect(apiFetch).toHaveBeenCalledWith('/api/organizations/30/bookings/1/payment-confirm', {
      method: 'POST',
      body: { decision: 'confirm' },
    })
    // после решения состав перечитывается, шторка закрыта
    expect(apiFetch.mock.calls.filter(([url]) => url.endsWith('/bookings'))).toHaveLength(1)
    expect(w.find('[role="dialog"]').exists()).toBe(false)
    w.unmount()
  })

  it('rejects the claim after a question, and keeps the sheet on «no» (30.2.2)', async () => {
    rosterFixture = [claimRow]
    const w = await render()
    await openSheet(w)
    const reject = () =>
      w
        .get('[role="dialog"]')
        .findAll('button')
        .find((b) => b.text().includes('Отклонить'))!
    confirmAnswer = false
    apiFetch.mockClear()
    await reject().trigger('click')
    await flushPromises()
    expect(apiFetch.mock.calls.filter(([, o]) => o?.method === 'POST')).toHaveLength(0)
    confirmAnswer = true
    await reject().trigger('click')
    await flushPromises()
    expect(apiFetch).toHaveBeenCalledWith('/api/organizations/30/bookings/1/payment-confirm', {
      method: 'POST',
      body: { decision: 'reject' },
    })
    w.unmount()
  })

  it('an already handled claim (409) refreshes the roster and says so', async () => {
    rosterFixture = [claimRow]
    const w = await render()
    await openSheet(w)
    apiFetch.mockImplementationOnce(async () => {
      throw Object.assign(new Error('conflict'), {
        data: { data: { code: 'payment.not_pending' } },
      })
    })
    await w
      .get('[role="dialog"]')
      .findAll('button')
      .find((b) => b.text() === 'Перевод пришёл')!
      .trigger('click')
    await flushPromises()
    expect(w.text()).toContain('уже обработано')
    expect(w.find('[role="dialog"]').exists()).toBe(false)
    w.unmount()
  })

  it('reloads the roster after saving', async () => {
    const w = await render()
    await w.get('button[aria-label="Пришёл: Артём"]').trigger('click')
    await w
      .findAll('button')
      .find((b) => b.text().startsWith('Сохранить'))!
      .trigger('click')
    await flushPromises()
    expect(apiFetch.mock.calls.filter(([url]) => url.endsWith('/bookings'))).toHaveLength(2)
    w.unmount()
  })
})

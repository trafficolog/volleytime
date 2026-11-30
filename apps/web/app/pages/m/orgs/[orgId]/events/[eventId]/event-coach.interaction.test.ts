// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  computed,
  defineComponent,
  h,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  Suspense,
  watch,
  watchEffect,
} from 'vue'

import Page from './index.vue'

import MyChip from '~/components/vt/MyChip.vue'
import SeatsMini from '~/components/vt/SeatsMini.vue'
import StateChip from '~/components/vt/StateChip.vue'
import { priceFields, type PriceScenario } from '~/utils/__fixtures__/price-fields'
import { apiErrorCode, apiErrorMessage, apiErrorStatus } from '~/utils/api-error'

/**
 * Task 30.2.1 (M-26): тренер события попадает на экран «Состав» из карточки события; игрок и тренер
 * чужого события — нет. Организатор по-прежнему идёт через «Управление».
 */
const route = reactive({ params: { orgId: '30', eventId: '71' }, fullPath: '/m/orgs/30/events/71' })
const pricing: PriceScenario = {
  mode: 'fixed',
  targetAmount: null,
  settledAt: null,
  participantCount: 0,
  minAmount: 1500,
  maxAmount: 1500,
  basis: 'fixed',
  myAllocatedAmount: null,
  myPaymentStatus: null,
}
const fixture = () => ({
  id: 71,
  organizationId: 30,
  title: 'Основа',
  status: 'published',
  joinMode: 'open' as const,
  startsAt: '2027-10-04T16:00:00Z',
  endsAt: '2027-10-04T18:00:00Z',
  capacity: 14,
  taken: 9,
  players: 9,
  freeSeats: 5,
  waitlist: 0,
  price: 1500,
  currency: 'BYN',
  description: null,
  cancellationDeadlineHours: null as number | null,
  bookingOpensAt: null as string | null,
  venue: null,
  locationText: null,
  coachUserIds: [5],
  ...priceFields(pricing),
  myBooking: null,
})
const orgFixture = (role: string, userId: number) => ({
  organization: { id: 30, subscriptionsEnabled: false, maxSeatsPerBooking: 1 },
  myMember: { organizationId: 30, role, status: 'active', userId },
  capabilities: { eventMultiSeat: false, eventScheduler: false },
})
let org = ref(orgFixture('coach', 5))
let wrapper: Awaited<ReturnType<typeof render>> | undefined

async function render() {
  const mounted = mount(
    defineComponent({ render: () => h(Suspense, null, { default: () => h(Page) }) }),
    {
      global: {
        stubs: {
          NuxtLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
          VtMiniHeader: { template: '<header><slot name="right" /></header>' },
          VtChip: { template: '<span><slot /></span>' },
          VtMyChip: MyChip,
          VtStateChip: StateChip,
          VtSeatsMini: SeatsMini,
          VtIcon: true,
          VtMeter: true,
          VtAvatar: true,
          SkeletonList: true,
          VtSheet: true,
          ErrorState: { props: ['message'], template: '<div role="alert">{{ message }}</div>' },
        },
      },
    },
  )
  await flushPromises()
  return mounted
}
const rosterLink = () =>
  wrapper!.findAll('a').find((a) => a.attributes('href')?.endsWith('/roster'))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-10-03T10:00:00Z') })
  org = ref(orgFixture('coach', 5))
  Object.entries({
    computed,
    ref,
    watch,
    watchEffect,
    onMounted,
    onUnmounted,
    createMainButton: () => ({ update: vi.fn(), destroy: vi.fn() }),
    definePageMeta: () => undefined,
    useRoute: () => route,
    useOrgTimezone: () => ({ tz: 'Europe/Minsk' }),
    useTelegram: () => ({
      confirm: vi.fn(async () => true),
      haptic: vi.fn(),
      isTelegram: ref(false),
      webApp: undefined,
    }),
    $fetch: vi.fn(async () => ({})),
    refreshNuxtData: vi.fn(async () => undefined),
    apiErrorCode,
    apiErrorMessage,
    apiErrorStatus,
    useFetch: (url: string | (() => string)) => {
      const path = typeof url === 'function' ? url() : url
      if (path === '/api/levels')
        return { data: ref({ levels: [] }), error: ref(null), pending: ref(false) }
      return {
        data: path.endsWith('/30') ? org : ref({ event: fixture(), roster: [] }),
        error: ref(null),
        pending: ref(false),
        refresh: vi.fn(async () => undefined),
      }
    },
  }).forEach(([name, value]) => vi.stubGlobal(name, value))
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('event card: link to the attendance roster (30.2.1)', () => {
  it('shows «Состав и отметка» to the coach of this event', async () => {
    wrapper = await render()
    expect(rosterLink()?.attributes('href')).toBe('/m/orgs/30/events/71/roster')
    expect(rosterLink()?.text()).toContain('Состав и отметка')
  })

  it('hides it from a coach of another event and from a player', async () => {
    org = ref(orgFixture('coach', 6))
    wrapper = await render()
    expect(rosterLink()).toBeUndefined()
    wrapper.unmount()
    org = ref(orgFixture('player', 5))
    wrapper = await render()
    expect(rosterLink()).toBeUndefined()
  })

  it('the organizer keeps «Управление» only', async () => {
    org = ref(orgFixture('organizer', 1))
    wrapper = await render()
    expect(wrapper.findAll('a').some((a) => a.attributes('href')?.endsWith('/manage'))).toBe(true)
    expect(rosterLink()).toBeUndefined()
  })
})

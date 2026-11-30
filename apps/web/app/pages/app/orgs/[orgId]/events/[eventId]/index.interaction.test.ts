// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, onBeforeUnmount, reactive, ref, Suspense, watch } from 'vue'

import DesktopManage from './index.vue'

import AttendanceMarks from '~/components/AttendanceMarks.vue'
import EventPricingPanel from '~/components/EventPricingPanel.vue'
import OrganizerRosterRow from '~/components/OrganizerRosterRow.vue'
import SeatsMini from '~/components/vt/SeatsMini.vue'
import StateChip from '~/components/vt/StateChip.vue'
import { priceFields } from '~/utils/__fixtures__/price-fields'

const path = '/app/orgs/30/events/71'
const route = reactive({ params: { orgId: '30', eventId: '71' }, path, fullPath: path })
const routerRoute = ref({ params: { orgId: '30', eventId: '71' }, path, fullPath: path })
const pricing = {
  mode: 'split',
  targetAmount: 10000,
  settledAt: null,
  participantCount: 1,
  minAmount: 10000,
  maxAmount: 10000,
  basis: 'current',
  myAllocatedAmount: null,
  myPaymentStatus: null,
}
const event = {
  id: 71,
  organizationId: 30,
  title: 'Split',
  startsAt: '2027-10-01T12:00:00Z',
  status: 'published',
  capacity: 4,
  taken: 1,
  waitlist: 0,
  currency: 'BYN',
  ...priceFields(pricing),
  pricingPermissions: { canChangePriceMode: false, canChangeTargetAmount: true, canSettle: true },
}
const refresh = vi.fn()
let resolvePost: (() => void) | undefined
let fail = false
let hold = false
const defaultFetch = async (_url: string, opts?: { method?: string }): Promise<unknown> => {
  if (!opts?.method) return { bookings: [] }
  if (fail) throw new Error('conflict')
  if (hold)
    await new Promise<void>((resolve) => {
      resolvePost = resolve
    })
  return {}
}
const apiFetch = vi.fn(defaultFetch)
const confirm = vi.fn(() => true)
Object.entries({
  computed,
  ref,
  watch,
  onBeforeUnmount,
  useRoute: () => route,
  useRouter: () => ({ currentRoute: routerRoute }),
  definePageMeta: () => undefined,
  useOrgTimezone: () => ({ tz: ref('Europe/Minsk') }),
  useFetch: async () => ({ data: ref({ event }), pending: ref(false), error: ref(null), refresh }),
  $fetch: apiFetch,
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}).forEach(([key, value]) => vi.stubGlobal(key, value))

async function render() {
  const wrapper = mount(
    defineComponent({ render: () => h(Suspense, null, { default: () => h(DesktopManage) }) }),
    {
      global: {
        components: {
          AttendanceMarks,
          EventPricingPanel,
          OrganizerRosterRow,
          VtChip: { template: '<span class="chip"><slot /></span>' },
          VtIcon: { template: '<i />' },
          VtSeatsMini: SeatsMini,
          VtStateChip: StateChip,
        },
        stubs: {
          NuxtLink: { template: '<a><slot /></a>' },
          VtAvatar: true,
          SkeletonList: true,
          ErrorState: true,
        },
      },
    },
  )
  await flushPromises()
  return wrapper
}
beforeEach(() => {
  apiFetch.mockImplementation(defaultFetch)
  Object.assign(route, { params: { orgId: '30', eventId: '71' }, path, fullPath: path })
  routerRoute.value = { params: { orgId: '30', eventId: '71' }, path, fullPath: path }
  vi.stubGlobal('confirm', confirm)
  confirm.mockReset().mockReturnValue(true)
  apiFetch.mockClear()
  refresh.mockClear()
  fail = false
  hold = false
})
describe('desktop attendance (30.2.1)', () => {
  it('after the start marks attendance with the shared screen instead of inline buttons', async () => {
    const startsAt = new Date(Date.now() - 3600_000).toISOString()
    vi.stubGlobal('useFetch', async () => ({
      data: ref({ event: { ...event, startsAt } }),
      pending: ref(false),
      error: ref(null),
      refresh,
    }))
    apiFetch.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (opts?.method === 'PATCH') return { saved: 1, bookings: [] }
      if (url.endsWith('/bookings'))
        return {
          bookings: [
            {
              id: 5,
              eventId: 71,
              status: 'confirmed',
              markable: true,
              method: 'cash',
              seats: 1,
              waitlistSeats: 0,
              paymentId: null,
              pendingPaymentIds: [],
              paidSeats: 0,
              allocatedAmount: null,
              offer: null,
              attendance: { seats: null, source: null, markedAt: null },
              user: { id: 9, name: 'Артём', telegramUsername: null, image: null },
            },
          ],
        }
      return {}
    })
    const wrapper = await render()
    expect(wrapper.find('button[aria-label^="Был"]').exists()).toBe(false)
    await wrapper.get('button[aria-label="Опоздал: Артём"]').trigger('click')
    await wrapper
      .findAll('button')
      .find((b) => b.text().startsWith('Сохранить отметки'))!
      .trigger('click')
    await flushPromises()
    const patch = apiFetch.mock.calls.find(([, opts]) => opts?.method === 'PATCH')!
    expect(patch[0]).toBe('/api/organizations/30/events/71/attendance')
    expect((patch[1] as { body: unknown }).body).toEqual({
      marks: [{ bookingId: 5, status: 'late' }],
    })
    wrapper.unmount()
    vi.stubGlobal('useFetch', async () => ({
      data: ref({ event }),
      pending: ref(false),
      error: ref(null),
      refresh,
    }))
  })
})
describe('desktop roster next to the attendance section (30.2.1)', () => {
  const booking = (id: number, name: string, over: Record<string, unknown>) => ({
    id,
    eventId: 71,
    status: 'confirmed',
    markable: true,
    method: 'cash',
    seats: 1,
    waitlistSeats: 0,
    paymentId: null,
    pendingPaymentIds: [],
    paidSeats: 0,
    allocatedAmount: null,
    offer: null,
    attendance: { seats: null, source: null, markedAt: null },
    user: { id: id * 10, name, telegramUsername: null, image: null },
    ...over,
  })
  afterEach(() => {
    vi.stubGlobal('useFetch', async () => ({
      data: ref({ event }),
      pending: ref(false),
      error: ref(null),
      refresh,
    }))
  })
  async function renderStarted(rows: object[]) {
    const startsAt = new Date(Date.now() - 3600_000).toISOString()
    vi.stubGlobal('useFetch', async () => ({
      data: ref({ event: { ...event, startsAt } }),
      pending: ref(false),
      error: ref(null),
      refresh,
    }))
    apiFetch.mockImplementation(async (url: string) =>
      url.endsWith('/bookings') ? { bookings: rows } : {},
    )
    return render()
  }

  it('marks attendance in one place: the roster table has no «был / не пришёл» chips', async () => {
    const wrapper = await renderStarted([
      booking(1, 'Артём', {
        status: 'attended',
        attendance: { seats: ['attended'], source: 'manual', markedAt: null },
      }),
      booking(2, 'Никита', {
        status: 'no_show',
        attendance: { seats: ['no_show'], source: 'manual', markedAt: null },
      }),
    ])
    const roster = wrapper.get('.vt-desktop-event-detail__rows')
    expect(roster.text()).not.toContain('был')
    expect(roster.text()).not.toContain('не пришёл')
    // отметка осталась в секции «Посещаемость»
    expect(wrapper.get('.vt-desktop-event-detail__attendance').text()).toContain('Артём')
    expect(wrapper.find('button[aria-label="Пришёл: Артём"]').attributes('aria-pressed')).toBe(
      'true',
    )
    wrapper.unmount()
  })

  it('labels the payment ✓/✕ of a waiting booking so they are not read as attendance', async () => {
    const wrapper = await renderStarted([
      booking(3, 'Лёша', { status: 'pending_payment', markable: false, pendingPaymentIds: [9] }),
    ])
    const roster = wrapper.get('.vt-desktop-event-detail__rows')
    expect(roster.text()).toContain('Оплата')
    expect(roster.find('button[aria-label="Подтвердить оплату: Лёша"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('«Я оплатил» (30.2.2): the row says what the player claims; reject keeps the booking', async () => {
    const claimed = booking(6, 'Оля', {
      status: 'pending_payment',
      markable: false,
      method: 'transfer',
      pendingPaymentIds: [12],
      paymentClaim: {
        method: 'transfer',
        claimedAt: '2027-09-30T10:00:00Z',
        amount: 2500,
        currency: 'BYN',
      },
    })
    apiFetch.mockImplementation(async (url: string, opts?: { method?: string }) =>
      opts?.method ? {} : url.endsWith('/bookings') ? { bookings: [claimed] } : {},
    )
    const wrapper = await render()
    const roster = wrapper.get('.vt-desktop-event-detail__rows')
    expect(roster.text()).toContain('говорит, что перевёл')
    await roster.get('button[aria-label="Отклонить заявление: Оля"]').trigger('click')
    await flushPromises()
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('заявление'))
    expect(apiFetch).toHaveBeenCalledWith('/api/organizations/30/bookings/6/payment-confirm', {
      method: 'POST',
      body: { decision: 'reject' },
    })
    expect(apiFetch).not.toHaveBeenCalledWith(
      '/api/organizations/30/payments/12/reject',
      expect.anything(),
    )
    wrapper.unmount()
  })

  it('confirm of a claimed row keeps the payment route: the claim stays the cashbox source', async () => {
    const claimed = booking(6, 'Оля', {
      status: 'pending_payment',
      markable: false,
      method: 'transfer',
      pendingPaymentIds: [12],
      paymentClaim: {
        method: 'transfer',
        claimedAt: '2027-09-30T10:00:00Z',
        amount: 2500,
        currency: 'BYN',
      },
    })
    apiFetch.mockImplementation(async (url: string, opts?: { method?: string }) =>
      opts?.method ? {} : url.endsWith('/bookings') ? { bookings: [claimed] } : {},
    )
    const wrapper = await render()
    await wrapper
      .get('.vt-desktop-event-detail__rows button[aria-label="Подтвердить оплату: Оля"]')
      .trigger('click')
    await flushPromises()
    expect(apiFetch).toHaveBeenCalledWith('/api/organizations/30/payments/12/confirm', {
      method: 'POST',
    })
    wrapper.unmount()
  })

  it('without a claim the reject keeps the old meaning: the booking is cancelled', async () => {
    const plain = booking(7, 'Лёша', {
      status: 'pending_payment',
      markable: false,
      pendingPaymentIds: [13],
    })
    apiFetch.mockImplementation(async (url: string, opts?: { method?: string }) =>
      opts?.method ? {} : url.endsWith('/bookings') ? { bookings: [plain] } : {},
    )
    const wrapper = await render()
    await wrapper.get('button[aria-label="Отклонить оплату: Лёша"]').trigger('click')
    await flushPromises()
    expect(apiFetch).toHaveBeenCalledWith('/api/organizations/30/payments/13/reject', {
      method: 'POST',
    })
    wrapper.unmount()
  })

  it('before the start the attendance chips are not hidden (no attendance section yet)', async () => {
    vi.stubGlobal('useFetch', async () => ({
      data: ref({ event }),
      pending: ref(false),
      error: ref(null),
      refresh,
    }))
    apiFetch.mockImplementation(async (url: string) =>
      url.endsWith('/bookings') ? { bookings: [booking(4, 'Вика', { status: 'attended' })] } : {},
    )
    const wrapper = await render()
    expect(wrapper.get('.vt-desktop-event-detail__rows').text()).toContain('был')
    wrapper.unmount()
  })
})
describe('desktop settlement full route and lifecycle', () => {
  it('renders the saved timestamp in organization timezone on the desktop surface', async () => {
    vi.stubGlobal('useFetch', async () => ({
      data: ref({
        event: {
          ...event,
          ...priceFields({ ...pricing, settledAt: '2026-10-03T23:15:00Z', basis: 'settled' }),
        },
      }),
      pending: ref(false),
      error: ref(null),
      refresh,
    }))
    const wrapper = await render()
    expect(wrapper.get('time').attributes('datetime')).toBe('2026-10-03T23:15:00Z')
    expect(wrapper.get('time').text()).toContain('02:15')
    expect(wrapper.get('time').text()).toContain('4 октября')
    expect(wrapper.findComponent(EventPricingPanel).text()).not.toContain('≈')
    wrapper.unmount()
    vi.stubGlobal('useFetch', async () => ({
      data: ref({ event }),
      pending: ref(false),
      error: ref(null),
      refresh,
    }))
  })
  it.each([
    ['?other=1', false],
    ['#other', false],
    ['?other=1', true],
    ['#other', true],
  ] as const)(
    'recovers its busy state after confirmation leaves %s (confirmed=%s)',
    async (suffix, ok) => {
      const wrapper = await render()
      const button = wrapper
        .findAll('button')
        .find((b) => b.text() === 'Закрыть запись и распределить')!
      confirm.mockImplementationOnce(() => {
        routerRoute.value.fullPath = `${path}${suffix}`
        route.fullPath = `${path}${suffix}`
        return ok
      })
      await button.trigger('click')
      await flushPromises()
      expect(apiFetch.mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(0)
      expect(refresh).not.toHaveBeenCalled()
      expect(button.attributes('disabled')).toBeUndefined()
      routerRoute.value.fullPath = path
      route.fullPath = path
      await button.trigger('click')
      await flushPromises()
      expect(
        apiFetch.mock.calls.filter(
          ([url, opts]) => url.endsWith('/settle') && opts?.method === 'POST',
        ),
      ).toHaveLength(1)
      wrapper.unmount()
    },
  )
  it.each(['?other=1', '#other'])(
    'cleans up late settlement on retained %s without writing stale data',
    async (suffix) => {
      const wrapper = await render()
      const button = wrapper
        .findAll('button')
        .find((b) => b.text() === 'Закрыть запись и распределить')!
      hold = true
      await button.trigger('click')
      await button.trigger('click')
      expect(apiFetch.mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(1)
      const readsBefore = apiFetch.mock.calls.filter(([, opts]) => !opts?.method).length
      routerRoute.value.fullPath = `${path}${suffix}`
      route.fullPath = `${path}${suffix}`
      resolvePost?.()
      await flushPromises()
      expect(refresh).not.toHaveBeenCalled()
      expect(apiFetch.mock.calls.filter(([, opts]) => !opts?.method)).toHaveLength(readsBefore)
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
      expect(wrapper.text()).toContain('100,00')
      expect(button.attributes('disabled')).toBeUndefined()
      routerRoute.value.fullPath = path
      route.fullPath = path
      hold = false
      await button.trigger('click')
      await flushPromises()
      expect(apiFetch.mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(2)
      expect(refresh).toHaveBeenCalledOnce()
      wrapper.unmount()
    },
  )
  it.each(['edit', 'org', 'event', 'query', 'unmount'])(
    'refuses POST when confirmation leaves %s',
    async (change) => {
      const wrapper = await render()
      confirm.mockImplementationOnce(() => {
        if (change === 'unmount') wrapper.unmount()
        else
          routerRoute.value = {
            params: {
              orgId: change === 'org' ? '31' : '30',
              eventId: change === 'event' ? '72' : '71',
            },
            path: change === 'edit' ? `${path}/edit` : path,
            fullPath:
              change === 'query'
                ? `${path}?other=1`
                : change === 'edit'
                  ? `${path}/edit`
                  : '/app/orgs/31/events/72',
          }
        return true
      })
      const button = wrapper
        .findAll('button')
        .find((b) => b.text() === 'Закрыть запись и распределить')
      expect(button).toBeDefined()
      await button!.trigger('click')
      await flushPromises()
      expect(apiFetch.mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(0)
      if (change !== 'unmount') wrapper.unmount()
    },
  )
  it('sends one POST for double activation and ignores late results after route change', async () => {
    const wrapper = await render()
    hold = true
    const button = wrapper
      .findAll('button')
      .find((b) => b.text() === 'Закрыть запись и распределить')
    expect(button).toBeDefined()
    await button!.trigger('click')
    await button!.trigger('click')
    expect(
      apiFetch.mock.calls.filter(
        ([url, opts]) => url.endsWith('/settle') && opts?.method === 'POST',
      ),
    ).toHaveLength(1)
    routerRoute.value.fullPath = `${path}/edit`
    resolvePost?.()
    await flushPromises()
    expect(refresh).not.toHaveBeenCalled()
    wrapper.unmount()
  })
  it('shows actionable failure and retries GET without replacing existing content with emptiness', async () => {
    const wrapper = await render()
    fail = true
    const button = wrapper
      .findAll('button')
      .find((b) => b.text() === 'Закрыть запись и распределить')
    expect(button).toBeDefined()
    await button!.trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Обновите событие')
    expect(wrapper.text()).toContain('100,00')
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Обновить событие')!
      .trigger('click')
    expect(refresh).toHaveBeenCalledOnce()
    wrapper.unmount()
  })
})

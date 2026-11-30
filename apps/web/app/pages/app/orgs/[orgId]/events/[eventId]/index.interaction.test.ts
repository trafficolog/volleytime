// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, onBeforeUnmount, reactive, ref, Suspense, watch } from 'vue'

import DesktopManage from './index.vue'

import AttendanceMarks from '~/components/AttendanceMarks.vue'
import EventPricingPanel from '~/components/EventPricingPanel.vue'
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

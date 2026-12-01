// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  computed,
  defineComponent,
  h,
  nextTick,
  onUnmounted,
  reactive,
  ref,
  Suspense,
  watch,
} from 'vue'

import Manage from './manage.vue'

import EventPricingPanel from '~/components/EventPricingPanel.vue'
import OrganizerRosterRow from '~/components/OrganizerRosterRow.vue'
import MyChip from '~/components/vt/MyChip.vue'
import SeatsMini from '~/components/vt/SeatsMini.vue'
import StateChip from '~/components/vt/StateChip.vue'
import { priceFields, type PriceScenario } from '~/utils/__fixtures__/price-fields'

const managePath = '/m/orgs/30/events/71/manage'
const route = reactive({ params: { orgId: '30', eventId: '71' }, fullPath: managePath })
const routerRoute = ref({ params: { orgId: '30', eventId: '71' }, fullPath: managePath })
const splitScenario: PriceScenario = {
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
  title: 'Тренировка',
  status: 'published',
  startsAt: '2026-09-27T16:00:00.000Z',
  capacity: 2,
  taken: 1,
  waitlist: 0,
  currency: 'BYN',
  ...priceFields(splitScenario),

  pricingPermissions: { canChangePriceMode: false, canChangeTargetAmount: true, canSettle: true },
  pricingFinancials: { collected: 0, pending: 0, cancelled: 0, refunded: 0, currency: 'BYN' },
}
const booking = {
  id: 5,
  status: 'confirmed',
  method: 'cash',
  user: { id: 9, name: 'Игрок', telegramUsername: null, image: null },
}
const payment = {
  id: 11,
  amount: 2500,
  currency: 'BYN',
  method: 'cash',
  user: booking.user,
  event: { id: 71, title: 'Тренировка', startsAt: event.startsAt },
}
let eventData = ref({ event })
let orgData = ref({ organization: { id: 30 }, myMember: { role: 'owner', status: 'active' } })
let rosterFailure = false
let rosterFixture: (typeof booking)[] = [booking]
let paymentsFixture: (typeof payment)[] = []
let holdPaymentPost = false
let resolvePaymentPost: (() => void) | null = null
let resolveConfirmation: ((value: boolean) => void) | null = null
const confirm = vi.fn(
  (_message: string) => new Promise<boolean>((resolve) => (resolveConfirmation = resolve)),
)
const apiFetch = vi.fn(async (url: string, options?: { method?: string }) => {
  if (options?.method) {
    if (holdPaymentPost && url.endsWith('/confirm'))
      await new Promise<void>((resolve) => (resolvePaymentPost = resolve))
    return {}
  }
  if (url.endsWith('/bookings')) {
    if (rosterFailure) throw new Error('roster unavailable')
    return { bookings: rosterFixture }
  }
  if (url.endsWith('/payments')) return { payments: paymentsFixture }
  throw new Error(`Unexpected GET ${url}`)
})
const refreshEvent = vi.fn()

vi.stubGlobal('definePageMeta', () => undefined)
vi.stubGlobal('useRoute', () => route)
vi.stubGlobal('useRouter', () => ({ currentRoute: routerRoute }))
vi.stubGlobal('useOrgTimezone', () => ({ tz: 'Europe/Minsk' }))
vi.stubGlobal('useTelegram', () => ({ confirm, haptic: vi.fn() }))
vi.stubGlobal('computed', computed)
vi.stubGlobal('ref', ref)
vi.stubGlobal('watch', watch)
vi.stubGlobal('nextTick', nextTick)
vi.stubGlobal('onUnmounted', onUnmounted)
vi.stubGlobal('$fetch', apiFetch)
vi.stubGlobal('apiErrorMessage', (_cause: unknown, fallback: string) => fallback)
vi.stubGlobal('apiErrorCode', () => null)
vi.stubGlobal('useFetch', (url: () => string) => {
  if (url().endsWith('/30'))
    return { data: orgData, error: ref(null), status: ref('success'), refresh: vi.fn() }
  return { data: eventData, error: ref(null), status: ref('success'), refresh: refreshEvent }
})

async function renderManage() {
  const host = defineComponent({
    render: () => h(Suspense, null, { default: () => h(Manage) }),
  })
  const wrapper = mount(host, {
    global: {
      components: { EventPricingPanel, OrganizerRosterRow },
      stubs: {
        NuxtLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
        VtMiniHeader: { template: '<header><slot name="right" /></header>' },
        VtChip: { template: '<span><slot /></span>' },
        VtMyChip: MyChip,
        VtStateChip: StateChip,
        VtSeatsMini: SeatsMini,
        VtIcon: { template: '<span />' },
        VtAvatar: { template: '<span />' },
        ErrorState: { props: ['message'], template: '<div role="alert">{{ message }}</div>' },
        EmptyState: { props: ['title'], template: '<div>{{ title }}</div>' },
        SkeletonList: { template: '<div>Loading</div>' },
      },
    },
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-09-27T12:00:00.000Z'))
  route.params.orgId = '30'
  route.params.eventId = '71'
  route.fullPath = managePath
  routerRoute.value = { params: { orgId: '30', eventId: '71' }, fullPath: managePath }
  eventData = ref({ event })
  orgData = ref({ organization: { id: 30 }, myMember: { role: 'owner', status: 'active' } })
  rosterFailure = false
  rosterFixture = [booking]
  paymentsFixture = []
  holdPaymentPost = false
  resolvePaymentPost = null
  resolveConfirmation = null
  confirm.mockClear()
  apiFetch.mockClear()
  refreshEvent.mockClear()
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('event management interactions', () => {
  it('keeps the queue tile number short: people in the big number, seats in the caption (20.4.11)', async () => {
    eventData = ref({
      event: { ...event, waitlist: 2, waitlistSeats: 3 },
    }) as typeof eventData
    const wrapper = await renderManage()
    const caption = wrapper.findAll('.vt-cap').find((c) => c.text().startsWith('в ожидании'))!
    expect(caption.text()).toBe('в ожидании · 3 места')
    // крупное число — только людей: на 390 px подпись «чел. · места» в text-lg переносилась
    const big = caption.element.previousElementSibling as HTMLElement
    expect(big.textContent!.trim()).toBe('2')
    expect(wrapper.text()).not.toContain('2 чел. · 3 места')
    wrapper.unmount()
  })
  it('shows only "в ожидании" when queued people and seats match', async () => {
    eventData = ref({
      event: { ...event, waitlist: 2, waitlistSeats: 2 },
    }) as typeof eventData
    const wrapper = await renderManage()
    const caption = wrapper.findAll('.vt-cap').find((c) => c.text().startsWith('в ожидании'))!
    expect(caption.text()).toBe('в ожидании')
    expect((caption.element.previousElementSibling as HTMLElement).textContent!.trim()).toBe('2')
    wrapper.unmount()
  })
  it('shows persisted settlement time in the organization timezone and no provisional marker', async () => {
    eventData = ref({
      event: {
        ...event,
        ...priceFields({ ...splitScenario, settledAt: '2026-10-03T23:15:00Z', basis: 'settled' }),
      },
    }) as typeof eventData
    const wrapper = await renderManage()
    expect(wrapper.get('time').attributes('datetime')).toBe('2026-10-03T23:15:00Z')
    expect(wrapper.get('time').text()).toContain('02:15')
    expect(wrapper.get('time').text()).toContain('4 октября')
    expect(wrapper.findComponent(EventPricingPanel).text()).not.toContain('≈')
    wrapper.unmount()
  })
  it('open organizer forecast is approximate and explains one-cent differences', async () => {
    const wrapper = await renderManage()
    expect(wrapper.findComponent(EventPricingPanel).text()).toContain('≈')
    expect(wrapper.findComponent(EventPricingPanel).text()).toContain('одну копейку')
    wrapper.unmount()
  })
  it('settled split payment rejection promises no promotion or redistribution', async () => {
    paymentsFixture = [payment]
    eventData = ref({
      event: {
        ...event,
        status: 'closed',
        ...priceFields({ ...splitScenario, settledAt: '2026-10-03T23:15:00Z', basis: 'settled' }),
      },
    }) as typeof eventData
    const wrapper = await renderManage()
    await wrapper
      .findAll('[role="tab"]')
      .find((tab) => tab.text() === 'Платежи')!
      .trigger('click')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Отклонить')!
      .trigger('click')
    expect(confirm.mock.calls[0]?.[0]).toContain('не продвигается')
    expect(confirm.mock.calls[0]?.[0]).toContain('Доли остальных не изменятся')
    resolveConfirmation?.(false)
    await flushPromises()
    expect(apiFetch.mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(0)
    wrapper.unmount()
  })
  it('«Я оплатил» (30.2.2): shows what the player says; reject drops only the claim', async () => {
    paymentsFixture = [
      {
        ...payment,
        method: 'transfer',
        bookingId: 5,
        claim: {
          method: 'transfer',
          claimedAt: '2026-09-26T10:00:00.000Z',
          amount: 2500,
          currency: 'BYN',
        },
      } as never,
    ]
    eventData = ref({ event: { ...event, status: 'closed' } }) as typeof eventData
    const wrapper = await renderManage()
    await wrapper
      .findAll('[role="tab"]')
      .find((tab) => tab.text() === 'Платежи')!
      .trigger('click')
    expect(wrapper.get('[data-testid="claim-chip"]').text()).toBe('говорит, что перевёл')
    apiFetch.mockClear()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Отклонить')!
      .trigger('click')
    expect(String(confirm.mock.calls.at(-1)?.[0])).toContain('заявление')
    resolveConfirmation?.(true)
    await flushPromises()
    expect(apiFetch).toHaveBeenCalledWith('/api/organizations/30/bookings/5/payment-confirm', {
      method: 'POST',
      body: { decision: 'reject' },
    })
    wrapper.unmount()
  })

  it.each([
    ['?other=1', false],
    ['#other', false],
    ['?other=1', true],
    ['#other', true],
  ] as const)(
    'recovers its busy state after confirmation leaves %s (confirmed=%s)',
    async (suffix, ok) => {
      const wrapper = await renderManage()
      const button = wrapper
        .findAll('button')
        .find((b) => b.text() === 'Закрыть запись и распределить')!
      await button.trigger('click')
      routerRoute.value.fullPath = `${managePath}${suffix}`
      route.fullPath = `${managePath}${suffix}`
      resolveConfirmation?.(ok)
      await flushPromises()
      expect(apiFetch.mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(0)
      expect(refreshEvent).not.toHaveBeenCalled()
      expect(button.attributes('disabled')).toBeUndefined()
      routerRoute.value.fullPath = managePath
      route.fullPath = managePath
      await button.trigger('click')
      resolveConfirmation?.(true)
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
      const wrapper = await renderManage()
      let completePost: (() => void) | undefined
      apiFetch.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => (completePost = resolve))
        return {}
      })
      const button = wrapper
        .findAll('button')
        .find((b) => b.text() === 'Закрыть запись и распределить')!
      await button.trigger('click')
      resolveConfirmation?.(true)
      await flushPromises()
      await button.trigger('click')
      expect(apiFetch.mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(1)
      const readsBefore = apiFetch.mock.calls.filter(([, opts]) => !opts?.method).length
      routerRoute.value.fullPath = `${managePath}${suffix}`
      route.fullPath = `${managePath}${suffix}`
      completePost?.()
      await flushPromises()
      expect(refreshEvent).not.toHaveBeenCalled()
      expect(apiFetch.mock.calls.filter(([, opts]) => !opts?.method)).toHaveLength(readsBefore)
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
      expect(wrapper.text()).toContain('100,00')
      expect(button.attributes('disabled')).toBeUndefined()
      routerRoute.value.fullPath = managePath
      route.fullPath = managePath
      await button.trigger('click')
      resolveConfirmation?.(true)
      await flushPromises()
      expect(apiFetch.mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(2)
      expect(refreshEvent).toHaveBeenCalledOnce()
      wrapper.unmount()
    },
  )
  it('ignores a late settlement response after leaving the full route', async () => {
    const wrapper = await renderManage()
    let resolveSettlement: (() => void) | undefined
    apiFetch.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        resolveSettlement = resolve
      })
      return {}
    })
    const button = wrapper
      .findAll('button')
      .find((b) => b.text() === 'Закрыть запись и распределить')!
    await button.trigger('click')
    resolveConfirmation?.(true)
    await flushPromises()
    routerRoute.value.fullPath = '/m/orgs/30/events/71/edit'
    resolveSettlement?.()
    await flushPromises()
    expect(refreshEvent).not.toHaveBeenCalled()
    wrapper.unmount()
  })
  it('keeps pricing after failed settlement and provides an event GET retry', async () => {
    const wrapper = await renderManage()
    apiFetch.mockRejectedValueOnce(new Error('conflict'))
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Закрыть запись и распределить')!
      .trigger('click')
    resolveConfirmation?.(true)
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Обновите событие')
    expect(wrapper.text()).toContain('100,00')
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Обновить событие')!
      .trigger('click')
    expect(refreshEvent).toHaveBeenCalledOnce()
    wrapper.unmount()
  })
  it.each(['edit', 'org', 'event', 'unmount'])(
    'settlement_is_guarded_by_full_route_and_lifecycle: %s',
    async (change) => {
      const wrapper = await renderManage()
      await wrapper
        .findAll('button')
        .find((button) => button.text() === 'Закрыть запись и распределить')!
        .trigger('click')
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining('100'))
      if (change === 'edit') routerRoute.value.fullPath = '/m/orgs/30/events/71/edit'
      if (change === 'org')
        routerRoute.value = {
          params: { orgId: '31', eventId: '71' },
          fullPath: '/m/orgs/31/events/71/manage',
        }
      if (change === 'event')
        routerRoute.value = {
          params: { orgId: '30', eventId: '72' },
          fullPath: '/m/orgs/30/events/72/manage',
        }
      if (change === 'unmount') wrapper.unmount()
      resolveConfirmation?.(true)
      await flushPromises()
      expect(apiFetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toEqual([])
      if (change !== 'unmount') wrapper.unmount()
    },
  )
  it('coalesces double settlement confirmation into one POST and cancel sends none', async () => {
    const wrapper = await renderManage()
    const settle = wrapper
      .findAll('button')
      .find((button) => button.text() === 'Закрыть запись и распределить')!
    await settle.trigger('click')
    await settle.trigger('click')
    expect(confirm).toHaveBeenCalledTimes(1)
    resolveConfirmation?.(false)
    await flushPromises()
    expect(apiFetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toEqual([])
    await settle.trigger('click')
    resolveConfirmation?.(true)
    await flushPromises()
    expect(
      apiFetch.mock.calls.filter(
        ([url, options]) => url.endsWith('/settle') && options?.method === 'POST',
      ),
    ).toHaveLength(1)
    wrapper.unmount()
  })
  it('after the event starts, sends attendance to the roster screen instead of inline buttons', async () => {
    vi.setSystemTime(new Date('2027-09-27T20:00:00.000Z'))
    const wrapper = await renderManage()
    // отметка — на экране «Состав» (30.2.1): три статуса, места, «пришёл без записи», пакетом
    expect(wrapper.find('button[aria-label="Был"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Не пришёл"]').exists()).toBe(false)
    const link = wrapper.findAll('a').find((a) => a.text().includes('Отметить пришедших'))
    expect(link?.attributes('href')).toBe('/m/orgs/30/events/71/roster')
    expect(wrapper.findAll('button').some((button) => button.text() === 'Отменить событие')).toBe(
      false,
    )
    wrapper.unmount()
  })

  it('does not offer attendance marking before the event starts', async () => {
    const wrapper = await renderManage()
    expect(wrapper.findAll('a').some((a) => a.text().includes('Отметить пришедших'))).toBe(false)
    wrapper.unmount()
  })

  it('does not cancel a different event after the route changes during confirmation', async () => {
    const wrapper = await renderManage()
    const cancel = wrapper.findAll('button').find((button) => button.text() === 'Отменить событие')
    expect(cancel).toBeDefined()
    await cancel!.trigger('click')
    expect(confirm).toHaveBeenCalled()
    route.params.eventId = '72'
    await nextTick()
    resolveConfirmation?.(true)
    await flushPromises()
    expect(apiFetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toEqual([])
    wrapper.unmount()
  })

  it('does not remove a booking through another organization after confirmation', async () => {
    const wrapper = await renderManage()
    await wrapper.get('button[aria-label="Снять с события"]').trigger('click')
    expect(confirm).toHaveBeenCalled()
    route.params.orgId = '31'
    await nextTick()
    resolveConfirmation?.(true)
    await flushPromises()
    expect(apiFetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toEqual([])
    wrapper.unmount()
  })

  it('does not act from an old page instance after the router navigates to another event', async () => {
    const wrapper = await renderManage()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Отменить событие')!
      .trigger('click')
    routerRoute.value = {
      params: { orgId: '30', eventId: '72' },
      fullPath: '/m/orgs/30/events/72/manage',
    }
    await nextTick()
    resolveConfirmation?.(true)
    await flushPromises()
    expect(apiFetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toEqual([])
    wrapper.unmount()
  })

  it('does not cancel the event after leaving manage for edit with the same ids', async () => {
    const wrapper = await renderManage()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Отменить событие')!
      .trigger('click')
    expect(confirm).toHaveBeenCalled()
    routerRoute.value = {
      params: { orgId: '30', eventId: '71' },
      fullPath: '/m/orgs/30/events/71/edit',
    }
    resolveConfirmation?.(true)
    await flushPromises()
    expect(apiFetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toEqual([])
    wrapper.unmount()
  })

  it('does not reject a payment after the manage page unmounts during confirmation', async () => {
    paymentsFixture = [payment]
    const wrapper = await renderManage()
    await wrapper
      .findAll('[role="tab"]')
      .find((tab) => tab.text() === 'Платежи')!
      .trigger('click')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Отклонить')!
      .trigger('click')
    expect(confirm).toHaveBeenCalled()
    wrapper.unmount()
    resolveConfirmation?.(true)
    await flushPromises()
    expect(apiFetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toEqual([])
  })

  it('keeps edit, publish, and cancel available when only the roster GET fails', async () => {
    rosterFailure = true
    eventData = ref({ event: { ...event, status: 'draft' } })
    const wrapper = await renderManage()
    expect(wrapper.get('[role="alert"]').text()).toContain('Не удалось загрузить состав')
    expect(wrapper.get('a[href="/m/orgs/30/events/71/edit"]')).toBeTruthy()
    expect(wrapper.findAll('button').some((button) => button.text() === 'Опубликовать')).toBe(true)
    expect(wrapper.findAll('button').some((button) => button.text() === 'Отменить событие')).toBe(
      true,
    )
    wrapper.unmount()
  })

  it('blocks event cancellation while a payment confirmation is in flight', async () => {
    paymentsFixture = [payment]
    holdPaymentPost = true
    const wrapper = await renderManage()
    await wrapper
      .findAll('[role="tab"]')
      .find((tab) => tab.text() === 'Платежи')!
      .trigger('click')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Подтвердить')!
      .trigger('click')
    await wrapper
      .findAll('[role="tab"]')
      .find((tab) => tab.text() === 'Состав')!
      .trigger('click')
    const cancel = wrapper.findAll('button').find((button) => button.text() === 'Отменить событие')!
    expect(cancel.attributes('disabled')).toBeDefined()
    resolvePaymentPost?.()
    await flushPromises()
    wrapper.unmount()
  })

  it('blocks payment confirmation while event cancellation awaits its prompt', async () => {
    paymentsFixture = [payment]
    const wrapper = await renderManage()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Отменить событие')!
      .trigger('click')
    expect(confirm).toHaveBeenCalled()
    await wrapper
      .findAll('[role="tab"]')
      .find((tab) => tab.text() === 'Платежи')!
      .trigger('click')
    const pay = wrapper.findAll('button').find((button) => button.text() === 'Подтвердить')!
    expect(pay.attributes('disabled')).toBeDefined()
    resolveConfirmation?.(false)
    await flushPromises()
    wrapper.unmount()
  })
})

describe('event management v3: tabs, pending tile and sharing (21.1.1)', () => {
  const tab = (wrapper: Awaited<ReturnType<typeof renderManage>>, name: string) =>
    wrapper.findAll('[role="tab"]').find((t) => t.text() === name)!

  it('offers roster, payments and sharing tabs and moves between them with the keyboard', async () => {
    const wrapper = await renderManage()
    expect(wrapper.findAll('[role="tab"]').map((t) => t.text())).toEqual([
      'Состав',
      'Платежи',
      'Шеринг',
    ])
    expect(tab(wrapper, 'Состав').attributes('aria-selected')).toBe('true')
    await tab(wrapper, 'Состав').trigger('keydown', { key: 'ArrowRight' })
    expect(tab(wrapper, 'Платежи').attributes('aria-selected')).toBe('true')
    await tab(wrapper, 'Платежи').trigger('keydown', { key: 'End' })
    expect(tab(wrapper, 'Шеринг').attributes('aria-selected')).toBe('true')
    await tab(wrapper, 'Шеринг').trigger('keydown', { key: 'ArrowRight' })
    expect(tab(wrapper, 'Шеринг').attributes('aria-selected')).toBe('true')
    await tab(wrapper, 'Шеринг').trigger('keydown', { key: 'Home' })
    expect(tab(wrapper, 'Состав').attributes('aria-selected')).toBe('true')
    wrapper.unmount()
  })

  it('keeps the split distribution (forecast and settle) in the payments tab, not above the tabs', async () => {
    const wrapper = await renderManage()
    const panel = wrapper.findComponent(EventPricingPanel)
    expect(panel.exists()).toBe(true)
    expect(panel.element.closest('[role="tabpanel"]')?.id).toContain('payments-panel')
    expect(panel.text()).toContain('Закрыть запись и распределить')
    wrapper.unmount()
  })

  it('counts "ждут оплаты" from the roster with pendingOf and opens payments on tap', async () => {
    const wrapper = await renderManage()
    const tile = wrapper.get('[data-pending-tile]')
    expect(tile.text()).toContain('0')
    expect(tile.text()).toContain('ждут оплаты')
    await tile.trigger('click')
    expect(tab(wrapper, 'Платежи').attributes('aria-selected')).toBe('true')
    wrapper.unmount()
  })

  it('counts a split booking in pending_payment as waiting for payment', async () => {
    const waiting = {
      status: 'pending_payment',
      seats: 1,
      waitlistSeats: 0,
      paymentId: null,
      pendingPaymentIds: [] as number[],
      paidSeats: 0,
      allocatedAmount: null,
    }
    rosterFixture = [
      { ...booking, ...waiting, id: 6 },
      { ...booking, ...waiting, id: 7 },
      booking,
    ] as unknown as typeof rosterFixture
    const wrapper = await renderManage()
    const tile = wrapper.get('[data-pending-tile]')
    expect(tile.text()).toContain('2')
    expect(tile.text()).toContain('ждут оплаты')
    wrapper.unmount()
  })

  it('shows the public link of the event and copies it', async () => {
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    eventData = ref({ event: { ...event, publicSlug: 'abc123def456' } }) as typeof eventData
    const wrapper = await renderManage()
    await tab(wrapper, 'Шеринг').trigger('click')
    const url = (wrapper.get('#event-share-link').element as HTMLInputElement).value
    expect(url).toMatch(/\/e\/abc123def456$/)
    await wrapper
      .findAll('button')
      .find((button) => button.text().includes('Скопировать'))!
      .trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith(url)
    expect(wrapper.text()).toContain('Ссылка скопирована')
    wrapper.unmount()
  })

  it('tells the organizer to copy by hand when the clipboard is unavailable', async () => {
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: vi.fn(async () => {
          throw new Error('denied')
        }),
      },
    })
    eventData = ref({ event: { ...event, publicSlug: 'abc123def456' } }) as typeof eventData
    const wrapper = await renderManage()
    await tab(wrapper, 'Шеринг').trigger('click')
    await wrapper
      .findAll('button')
      .find((button) => button.text().includes('Скопировать'))!
      .trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('скопируйте вручную')
    wrapper.unmount()
  })
})

// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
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

import Payments from './payments.vue'

const route = reactive({ params: { orgId: '30' }, fullPath: '/m/orgs/30/payments' })
const routerRoute = ref({ params: { orgId: '30' }, fullPath: '/m/orgs/30/payments' })
const payer = { id: 9, name: 'Игрок', telegramUsername: null, image: null }
const payment = {
  id: 11,
  amount: 2500,
  currency: 'BYN',
  method: 'online',
  createdAt: '2026-09-26T10:00:00.000Z',
  user: payer,
  event: { id: 71, title: 'Тренировка', startsAt: '2026-09-27T16:00:00.000Z' },
  plan: null,
}
let pending: (typeof payment)[] = []
let getFailure = 0
let postError: string | null = null
let holdPost = false
let releasePost: (() => void) | null = null
let holdConfirmation = false
let resolveConfirmations: ((value: boolean) => void)[] = []
const askConfirm = vi.fn(() =>
  holdConfirmation
    ? new Promise<boolean>((resolve) => resolveConfirmations.push(resolve))
    : Promise.resolve(true),
)
const haptic = vi.fn()
const apiFetch = vi.fn(async (_url: string, options?: { method?: string }) => {
  if (options?.method === 'POST') {
    if (holdPost) await new Promise<void>((resolve) => (releasePost = resolve))
    if (postError) throw { code: postError }
    return {}
  }
  if (getFailure) throw { statusCode: getFailure }
  return { payments: pending }
})

vi.stubGlobal('definePageMeta', () => undefined)
vi.stubGlobal('useRoute', () => route)
vi.stubGlobal('useRouter', () => ({ currentRoute: routerRoute }))
vi.stubGlobal('useOrgTimezone', () => ({ tz: ref('Europe/Minsk') }))
vi.stubGlobal('useTelegram', () => ({ confirm: askConfirm, haptic }))
vi.stubGlobal('computed', computed)
vi.stubGlobal('ref', ref)
vi.stubGlobal('watch', watch)
vi.stubGlobal('onUnmounted', onUnmounted)
vi.stubGlobal('$fetch', apiFetch)
vi.stubGlobal('apiErrorStatus', (e: { statusCode?: number }) => e.statusCode)
vi.stubGlobal('apiErrorCode', (e: { code?: string }) => e.code)
vi.stubGlobal('apiErrorMessage', () => 'Сбой загрузки')

async function renderPayments() {
  const host = defineComponent({ render: () => h(Suspense, null, { default: () => h(Payments) }) })
  const wrapper = mount(host, {
    global: {
      stubs: {
        VtMiniHeader: { props: ['sub'], template: '<header>{{ sub }}</header>' },
        VtAvatar: { template: '<span />' },
        VtChip: { template: '<span><slot /></span>' },
        VtIcon: { template: '<span />' },
        SkeletonList: { template: '<div>Загрузка</div>' },
        EmptyState: { props: ['title'], template: '<div>{{ title }}</div>' },
        ErrorState: { props: ['message'], template: '<div role="alert">{{ message }}</div>' },
      },
    },
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  route.params.orgId = '30'
  route.fullPath = '/m/orgs/30/payments'
  routerRoute.value = { params: { orgId: '30' }, fullPath: '/m/orgs/30/payments' }
  pending = [{ ...payment }]
  getFailure = 0
  postError = null
  holdPost = false
  releasePost = null
  holdConfirmation = false
  resolveConfirmations = []
  askConfirm.mockClear()
  haptic.mockClear()
  apiFetch.mockClear()
})

describe('general pending payment queue', () => {
  it('shows the actual online method and keeps currency totals separate', async () => {
    pending = [{ ...payment }, { ...payment, id: 12, amount: 3000, currency: 'EUR' }]
    const wrapper = await renderPayments()
    expect(wrapper.text()).toContain('Онлайн')
    expect(wrapper.text()).toContain('25,00 BYN')
    expect(wrapper.text()).toContain('30,00 EUR')
    wrapper.unmount()
  })

  it('summarises the queue in the header and shows the per-seat price of multi-seat bookings (21.1.1)', async () => {
    pending = [
      { ...payment, amount: 6000, seats: 2 } as never,
      { ...payment, id: 12, amount: 1500, seats: 1 } as never,
      { ...payment, id: 13, amount: 1000, seats: 3 } as never,
    ]
    const wrapper = await renderPayments()
    expect(wrapper.get('header').text()).toBe('3 платежа · сумма 85,00 BYN')
    expect(wrapper.text()).toContain('2 места × 30,00 BYN')
    // сумма не делится на места поровну: цену места не выдумываем
    expect(wrapper.text()).toContain('3 места')
    expect(wrapper.text()).not.toContain('3 места ×')
    expect(wrapper.text()).not.toContain('1 место')
    wrapper.unmount()
  })

  it('names the collection on a collection pledge (21.1.5)', async () => {
    pending = [
      {
        ...payment,
        method: 'cash',
        event: null as never,
        collection: { id: 4, title: 'Новый комплект мячей' },
      } as never,
    ]
    const wrapper = await renderPayments()
    expect(wrapper.text()).toContain('Взнос в сбор «Новый комплект мячей»')
    wrapper.unmount()
  })

  it('clears the old queue and blocks its actions during an organization switch', async () => {
    const wrapper = await renderPayments()
    route.params.orgId = '31'
    getFailure = 403
    await nextTick()
    await flushPromises()
    expect(wrapper.text()).not.toContain('Игрок')
    expect(
      wrapper.findAll('button').filter((button) => button.text().includes('Подтвердить')),
    ).toHaveLength(0)
    expect(wrapper.text()).toContain('Подтверждать оплаты могут организаторы')
    wrapper.unmount()
  })

  it('allows only one payment action while a POST is in flight', async () => {
    pending = [
      { ...payment, method: 'cash' },
      { ...payment, id: 12, method: 'cash' },
    ]
    holdPost = true
    const wrapper = await renderPayments()
    const buttons = wrapper
      .findAll('button')
      .filter((button) => button.text().includes('Подтвердить'))
    await buttons[0]!.trigger('click')
    await buttons[1]!.trigger('click')
    expect(apiFetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1)
    releasePost?.()
    await flushPromises()
    wrapper.unmount()
  })

  it('reserves the action before a reject prompt so two prompts cannot post', async () => {
    pending = [{ ...payment }, { ...payment, id: 12 }]
    holdConfirmation = true
    const wrapper = await renderPayments()
    const rejects = wrapper.findAll('button').filter((button) => button.text() === 'Отклонить')
    await rejects[0]!.trigger('click')
    await rejects[1]!.trigger('click')
    const promptCount = askConfirm.mock.calls.length
    for (const resolve of resolveConfirmations) resolve(true)
    await flushPromises()
    expect(promptCount).toBe(1)
    expect(apiFetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1)
    wrapper.unmount()
  })

  it('releases a canceled reject prompt so the next payment can be acted on', async () => {
    pending = [{ ...payment }, { ...payment, id: 12 }]
    holdConfirmation = true
    const wrapper = await renderPayments()
    const rejects = wrapper.findAll('button').filter((button) => button.text() === 'Отклонить')
    await rejects[0]!.trigger('click')
    resolveConfirmations[0]?.(false)
    await flushPromises()
    expect(apiFetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0)
    await rejects[1]!.trigger('click')
    resolveConfirmations[1]?.(true)
    await flushPromises()
    expect(askConfirm).toHaveBeenCalledTimes(2)
    expect(apiFetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toEqual([
      ['/api/organizations/30/payments/12/reject', { method: 'POST' }],
    ])
    wrapper.unmount()
  })

  it('does not reject for the frozen old page after live-router navigation', async () => {
    holdConfirmation = true
    const wrapper = await renderPayments()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Отклонить')!
      .trigger('click')
    routerRoute.value = { params: { orgId: '31' }, fullPath: '/m/orgs/31/payments' }
    await nextTick()
    resolveConfirmations[0]?.(true)
    await flushPromises()
    expect(apiFetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0)
    wrapper.unmount()
  })

  it('does not mutate the frozen old page after a POST returns on another route', async () => {
    holdPost = true
    const wrapper = await renderPayments()
    await wrapper
      .findAll('button')
      .find((button) => button.text().includes('Подтвердить'))!
      .trigger('click')
    expect(apiFetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1)
    routerRoute.value = { params: { orgId: '31' }, fullPath: '/m/orgs/31/payments' }
    await nextTick()
    releasePost?.()
    await flushPromises()
    expect(wrapper.text()).toContain('Игрок')
    wrapper.unmount()
  })

  it('does not reject after its page unmounts before the confirmation resolves', async () => {
    holdConfirmation = true
    const wrapper = await renderPayments()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Отклонить')!
      .trigger('click')
    wrapper.unmount()
    resolveConfirmations[0]?.(true)
    await flushPromises()
    expect(apiFetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0)
  })

  it('does not acknowledge a POST after its page unmounts', async () => {
    holdPost = true
    const wrapper = await renderPayments()
    await wrapper
      .findAll('button')
      .find((button) => button.text().includes('Подтвердить'))!
      .trigger('click')
    wrapper.unmount()
    releasePost?.()
    await flushPromises()
    expect(haptic).not.toHaveBeenCalled()
  })

  it('refreshes the pending queue after an already processed conflict', async () => {
    postError = 'payment.not_pending'
    const wrapper = await renderPayments()
    pending = []
    const confirm = wrapper
      .findAll('button')
      .find((button) => button.text().includes('Подтвердить'))
    await confirm!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Платёж уже обработан — список обновлён')
    expect(wrapper.text()).not.toContain('Игрок')
    wrapper.unmount()
  })
})

describe('«Я оплатил» in the pending queue (30.2.2)', () => {
  const claimed = () => ({
    ...payment,
    method: 'transfer',
    bookingId: 77,
    claim: {
      method: 'transfer',
      claimedAt: '2026-09-26T10:05:00.000Z',
      amount: 2500,
      currency: 'BYN',
    },
  })

  it('marks a claimed payment with what the player says; an unclaimed one has no mark', async () => {
    pending = [claimed() as never, { ...payment, id: 12, method: 'cash', claim: null } as never]
    const wrapper = await renderPayments()
    expect(wrapper.text()).toContain('говорит, что перевёл')
    expect(wrapper.text().match(/говорит, что/g)).toHaveLength(1)
    wrapper.unmount()
  })

  it('confirm of a claimed payment keeps the existing payment route', async () => {
    pending = [claimed() as never]
    const wrapper = await renderPayments()
    await wrapper
      .findAll('button')
      .find((b) => b.text().includes('Подтвердить'))!
      .trigger('click')
    await flushPromises()
    expect(apiFetch).toHaveBeenCalledWith('/api/organizations/30/payments/11/confirm', {
      method: 'POST',
    })
    wrapper.unmount()
  })

  it('reject of a claimed payment rejects only the claim: the booking stays', async () => {
    pending = [claimed() as never]
    const wrapper = await renderPayments()
    await wrapper
      .findAll('button')
      .find((b) => b.text().includes('Отклонить'))!
      .trigger('click')
    await flushPromises()
    expect(askConfirm).toHaveBeenCalledTimes(1)
    expect(String((askConfirm.mock.calls as unknown[][])[0]?.[0])).toContain('заявление')
    expect(String((askConfirm.mock.calls as unknown[][])[0]?.[0])).not.toContain(
      'Запись будет отменена',
    )
    expect(apiFetch).toHaveBeenCalledWith('/api/organizations/30/bookings/77/payment-confirm', {
      method: 'POST',
      body: { decision: 'reject' },
    })
    expect(apiFetch).not.toHaveBeenCalledWith(
      '/api/organizations/30/payments/11/reject',
      expect.anything(),
    )
    wrapper.unmount()
  })
})

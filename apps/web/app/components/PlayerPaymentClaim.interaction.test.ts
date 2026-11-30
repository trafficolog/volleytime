// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import PlayerPaymentClaim from './PlayerPaymentClaim.vue'

const fetchMock = vi.fn()
// ответ API: { claim: PaymentClaimView }
const view = (extra: Record<string, unknown> = {}) => ({
  claim: {
    bookingId: 7,
    state: 'unpaid',
    claimMethod: null,
    claimedAt: null,
    amount: 1500,
    currency: 'BYN',
    seats: 1,
    ...extra,
  },
})
const URL = '/api/organizations/30/bookings/7/payment-claim'

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('$fetch', fetchMock)
})
afterEach(() => {
  document.body.innerHTML = ''
})

async function render(first: unknown) {
  fetchMock.mockResolvedValueOnce(first)
  const wrapper = mount(PlayerPaymentClaim, {
    props: { orgId: 30, bookingId: 7, tz: 'Europe/Minsk' },
  })
  await flushPromises()
  return wrapper
}
const btn = (w: Awaited<ReturnType<typeof render>>, text: string) =>
  w.findAll('button').find((b) => b.text().includes(text))

describe('PlayerPaymentClaim', () => {
  it('unpaid: «Не оплачено» and «Я оплатил» offers the two ways, nothing is sent yet', async () => {
    const w = await render(view())
    expect(fetchMock).toHaveBeenCalledWith(URL)
    expect(w.text()).toContain('Не оплачено')
    expect(w.text()).toContain('15,00 BYN')
    await btn(w, 'Я оплатил')!.trigger('click')
    expect(w.text()).toContain('Перевёл на карту')
    expect(w.text()).toContain('Отдам наличными на игре')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('choosing a way sends POST with the method and shows «ждём подтверждения» and «Снять отметку»', async () => {
    const w = await render(view())
    await btn(w, 'Я оплатил')!.trigger('click')
    fetchMock.mockResolvedValueOnce(
      view({ state: 'claimed', claimMethod: 'transfer', claimedAt: new Date().toISOString() }),
    )
    await btn(w, 'Перевёл на карту')!.trigger('click')
    await flushPromises()
    expect(fetchMock).toHaveBeenLastCalledWith(URL, {
      method: 'POST',
      body: { method: 'transfer' },
    })
    expect(w.text()).toContain('ждём подтверждения')
    expect(btn(w, 'Снять отметку')).toBeTruthy()
    expect(btn(w, 'Я оплатил')).toBeUndefined()
    expect(w.emitted('changed')).toBeTruthy()
  })

  it('withdraw sends DELETE and returns to «Не оплачено»', async () => {
    const w = await render(
      view({ state: 'claimed', claimMethod: 'cash', claimedAt: new Date().toISOString() }),
    )
    fetchMock.mockResolvedValueOnce(view())
    await btn(w, 'Снять отметку')!.trigger('click')
    await flushPromises()
    expect(fetchMock).toHaveBeenLastCalledWith(URL, { method: 'DELETE' })
    expect(w.text()).toContain('Не оплачено')
    expect(btn(w, 'Я оплатил')).toBeTruthy()
  })

  it('rejected claim: explains and allows to mark again', async () => {
    const w = await render(view({ state: 'rejected', claimMethod: 'transfer' }))
    expect(w.text()).toContain('не нашёл')
    expect(btn(w, 'Я оплатил')).toBeTruthy()
  })

  it('nothing to claim (confirmed, not required) renders nothing', async () => {
    for (const state of ['confirmed', 'not_required']) {
      const w = await render(view({ state }))
      expect(w.find('[data-testid="payment-claim"]').exists()).toBe(false)
    }
  })

  it('a conflict (already confirmed) reloads the state instead of showing a raw error', async () => {
    const w = await render(view())
    await btn(w, 'Я оплатил')!.trigger('click')
    fetchMock.mockRejectedValueOnce({
      data: { data: { code: 'payment.not_pending' } },
      statusCode: 409,
    })
    fetchMock.mockResolvedValueOnce(view({ state: 'confirmed' }))
    await btn(w, 'Перевёл на карту')!.trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="payment-claim"]').exists()).toBe(false)
    expect(w.emitted('changed')).toBeTruthy()
  })

  it('a failed load shows nothing that blocks the screen', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'))
    const w = mount(PlayerPaymentClaim, { props: { orgId: 30, bookingId: 7, tz: 'Europe/Minsk' } })
    await flushPromises()
    expect(w.find('[data-testid="payment-claim"]').exists()).toBe(false)
  })
})

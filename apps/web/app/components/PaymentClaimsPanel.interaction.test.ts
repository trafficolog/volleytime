// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import PaymentClaimsPanel from './PaymentClaimsPanel.vue'

const fetchMock = vi.fn()
const confirmMock = vi.fn(async () => true)
const row = (id: number, name: string, claim: Record<string, unknown> | null) => ({
  id,
  status: 'pending_payment',
  user: { name, telegramUsername: null, image: null },
  paymentClaim: claim,
})
const claim = (method: 'cash' | 'transfer' = 'transfer') => ({
  method,
  claimedAt: '2026-05-28T16:24:00Z',
  amount: 1500,
  currency: 'BYN',
})

beforeEach(() => {
  fetchMock.mockReset()
  confirmMock.mockClear()
  vi.stubGlobal('$fetch', fetchMock)
  vi.stubGlobal('useTelegram', () => ({ confirm: confirmMock, haptic: vi.fn() }))
})
afterEach(() => {
  document.body.innerHTML = ''
})

const mountPanel = (rows: unknown[]) =>
  mount(PaymentClaimsPanel, {
    props: { orgId: 30, rows: rows as never, tz: 'Europe/Minsk' },
    global: {
      components: { VtAvatar: { template: '<i />' }, VtChip: { template: '<b><slot /></b>' } },
    },
  })
const find = (w: ReturnType<typeof mountPanel>, text: string) =>
  w.findAll('button').find((b) => b.text().includes(text))

describe('PaymentClaimsPanel', () => {
  it('lists only rows with a claim: name, amount, what the player says', () => {
    const w = mountPanel([
      row(1, 'Артём', claim()),
      row(2, 'Мария', null),
      row(3, 'Олег', claim('cash')),
    ])
    const items = w.findAll('[data-testid="claim-row"]')
    expect(items).toHaveLength(2)
    expect(items[0]!.text()).toContain('Артём')
    expect(items[0]!.text()).toContain('15,00 BYN')
    expect(items[0]!.text()).toContain('говорит, что перевёл')
    expect(items[1]!.text()).toContain('отдаст наличными на игре')
    expect(w.text()).not.toContain('Мария')
  })

  it('renders nothing without claims (a coach without the flag never gets any)', () => {
    expect(
      mountPanel([row(2, 'Мария', null)])
        .find('[data-testid="claims-panel"]')
        .exists(),
    ).toBe(false)
    expect(
      mountPanel([{ id: 5, user: { name: 'Х' } }])
        .find('[data-testid="claims-panel"]')
        .exists(),
    ).toBe(false)
  })

  it('confirm posts payment-confirm and tells the page to reload', async () => {
    fetchMock.mockResolvedValueOnce({})
    const w = mountPanel([row(1, 'Артём', claim())])
    await find(w, 'Подтвердить')!.trigger('click')
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledWith('/api/organizations/30/bookings/1/payment-confirm', {
      method: 'POST',
      body: { decision: 'confirm' },
    })
    expect(w.emitted('resolved')).toHaveLength(1)
  })

  it('reject asks first, keeps the booking and posts decision=reject', async () => {
    fetchMock.mockResolvedValueOnce({})
    const w = mountPanel([row(1, 'Артём', claim())])
    await find(w, 'Отклонить')!.trigger('click')
    await flushPromises()
    expect(confirmMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('/api/organizations/30/bookings/1/payment-confirm', {
      method: 'POST',
      body: { decision: 'reject' },
    })
    expect(w.emitted('resolved')).toHaveLength(1)
  })

  it('declining the question sends nothing', async () => {
    confirmMock.mockResolvedValueOnce(false)
    const w = mountPanel([row(1, 'Артём', claim())])
    await find(w, 'Отклонить')!.trigger('click')
    await flushPromises()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a race (409) reloads the list with a clear message', async () => {
    fetchMock.mockRejectedValueOnce({
      data: { data: { code: 'payment.not_pending' } },
      statusCode: 409,
    })
    const w = mountPanel([row(1, 'Артём', claim())])
    await find(w, 'Подтвердить')!.trigger('click')
    await flushPromises()
    expect(w.text()).toContain('уже обработан')
    expect(w.emitted('resolved')).toHaveLength(1)
  })
})

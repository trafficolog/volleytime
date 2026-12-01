// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  computed,
  defineComponent,
  h,
  onBeforeUnmount,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  Suspense,
  watch,
} from 'vue'

import Payments from './payments.vue'

import Icon from '~/components/vt/Icon.vue'
import { useDesktopFinanceTimezone } from '~/composables/useDesktopFinanceTimezone'

const route = reactive({
  params: { orgId: '30' },
  path: '/app/orgs/30/payments',
  fullPath: '/app/orgs/30/payments',
})
const pendingRow = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  status: 'pending',
  amount: 2500,
  currency: 'BYN',
  method: 'transfer',
  createdAt: '2026-05-28T10:00:00Z',
  bookingId: id * 10,
  user: { id: id + 100, name: 'Игрок ' + id, telegramUsername: null, image: null },
  event: { id: 1, title: 'Основа', startsAt: '2026-05-28T16:00:00Z' },
  plan: null,
  claim: null,
  ...extra,
})
let pending: ReturnType<typeof pendingRow>[] = []
const calls: { url: string; opts?: { method?: string; body?: unknown } }[] = []
const request = vi.fn(async (url: string, opts?: { method?: string; body?: unknown }) => {
  calls.push({ url, opts })
  if (url === '/api/organizations/30') return { organization: { defaultTimezone: 'Europe/Minsk' } }
  if (url === '/api/organizations/30/payments') return { payments: pending }
  if (url === '/api/organizations/30/payments/history') return { payments: [], nextCursor: null }
  return {}
})
const confirmMock = vi.fn(() => true)

Object.entries({
  computed,
  ref,
  reactive,
  watch,
  onBeforeUnmount,
  onMounted,
  onUnmounted,
  useRoute: () => route,
  definePageMeta: () => undefined,
  useRequestFetch: () => request,
  useDesktopFinanceTimezone,
  apiErrorStatus: () => undefined,
  apiErrorCode: () => undefined,
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}).forEach(([key, value]) => vi.stubGlobal(key, value))

async function render() {
  const wrapper = mount(
    defineComponent({ render: () => h(Suspense, null, { default: () => h(Payments) }) }),
    {
      attachTo: document.body,
      global: {
        components: { VtIcon: Icon },
        stubs: {
          NuxtLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
          VtAvatar: true,
          VtChip: { template: '<span><slot /></span>' },
          ErrorState: true,
          EmptyState: true,
        },
      },
    },
  )
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  calls.length = 0
  confirmMock.mockClear()
  vi.stubGlobal('confirm', confirmMock)
  Object.defineProperty(window, 'confirm', { value: confirmMock, configurable: true })
  route.path = '/app/orgs/30/payments'
  pending = []
})

describe('desktop payments · «Я оплатил» (30.2.2)', () => {
  it('shows what the player claims on a claimed row only', async () => {
    pending = [
      pendingRow(1, {
        claim: {
          method: 'transfer',
          claimedAt: '2026-05-28T10:05:00Z',
          amount: 2500,
          currency: 'BYN',
        },
      }),
      pendingRow(2),
    ]
    const wrapper = await render()
    const chips = wrapper.findAll('[data-testid="claim-chip"]')
    expect(chips).toHaveLength(1)
    expect(chips[0]!.text()).toBe('говорит, что перевёл')
    wrapper.unmount()
  })

  it('rejects only the claim of a claimed row; the booking stays', async () => {
    pending = [
      pendingRow(1, {
        claim: { method: 'cash', claimedAt: '2026-05-28T10:05:00Z', amount: 2500, currency: 'BYN' },
      }),
    ]
    const wrapper = await render()
    await wrapper.get('button[aria-label="Отклонить заявление Игрок 1"]').trigger('click')
    await flushPromises()
    expect(confirmMock).toHaveBeenCalledWith(expect.stringContaining('заявление'))
    const post = calls.find((c) => c.opts?.method === 'POST')!
    expect(post.url).toBe('/api/organizations/30/bookings/10/payment-confirm')
    expect(post.opts!.body).toEqual({ decision: 'reject' })
    expect(calls.some((c) => c.url.endsWith('/reject'))).toBe(false)
    expect(wrapper.get('[role="status"]').text()).toBe('Заявление отклонено.')
    wrapper.unmount()
  })

  it('an unclaimed row keeps the old reject (cancels the booking) and confirm', async () => {
    pending = [pendingRow(2)]
    const wrapper = await render()
    await wrapper.get('button[aria-label="Отклонить оплату Игрок 2"]').trigger('click')
    await flushPromises()
    expect(calls.find((c) => c.opts?.method === 'POST')!.url).toBe(
      '/api/organizations/30/payments/2/reject',
    )
    calls.length = 0
    await wrapper.get('button[aria-label="Подтвердить оплату Игрок 2"]').trigger('click')
    await flushPromises()
    expect(calls.find((c) => c.opts?.method === 'POST')!.url).toBe(
      '/api/organizations/30/payments/2/confirm',
    )
    wrapper.unmount()
  })
})

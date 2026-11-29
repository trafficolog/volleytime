// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  computed,
  defineComponent,
  h,
  onUnmounted,
  reactive,
  ref,
  Suspense,
  watch,
} from 'vue'

import Page from './auto-booking.vue'

import Toggle from '~/components/vt/Toggle.vue'
import { apiErrorCode, apiErrorMessage, apiErrorStatus } from '~/utils/api-error'

const route = reactive({
  params: { orgId: '30', eventId: '71' },
  fullPath: '/m/orgs/30/events/71/auto-booking',
})
const FUTURE = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()

const dateRow = (over: Record<string, unknown> = {}) => ({
  eventId: 71,
  seriesDate: '2099-06-05',
  startsAt: FUTURE(10),
  bookingOpensAt: null,
  eventStatus: 'published',
  state: 'pending',
  bookingId: null,
  bookingStatus: null,
  reason: null,
  limitReached: false,
  manual: false,
  ...over,
})
const view = (over: Record<string, unknown> = {}) => ({
  seriesId: 9,
  enabled: true,
  limit: 8,
  subscription: null as null | { method: string; subscriptionId: number | null; createdAt: string },
  dates: [dateRow()],
  ...over,
})
const subscribed = (over: Record<string, unknown> = {}) =>
  view({
    subscription: { method: 'cash', subscriptionId: null, createdAt: '2027-01-01T00:00:00Z' },
    ...over,
  })

let eventPayload: Record<string, unknown> | null
let autoPayload: ReturnType<typeof view>
let subsPayload: { subscriptions: unknown[] }
const fetchMock = vi.fn()
const refresh = vi.fn(async () => undefined)
let wrapper: ReturnType<typeof mount> | undefined

async function render() {
  const mounted = mount(
    defineComponent({ render: () => h(Suspense, null, { default: () => h(Page) }) }),
    {
      global: {
        stubs: {
          NuxtLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
          VtMiniHeader: {
            props: ['title', 'sub'],
            template: '<header><h1>{{ title }}</h1><p>{{ sub }}</p></header>',
          },
          VtToggle: Toggle,
          VtIcon: true,
          SkeletonList: true,
          VtSheet: {
            props: ['modelValue', 'title'],
            template: '<div v-if="modelValue" role="dialog"><slot /></div>',
          },
          ErrorState: { props: ['message'], template: '<div role="alert">{{ message }}</div>' },
        },
      },
    },
  )
  await flushPromises()
  return mounted
}
const btn = (label: string) => wrapper!.findAll('button').find((b) => b.text().startsWith(label))
const dialog = () => wrapper!.find('[role="dialog"]')

beforeEach(() => {
  eventPayload = {
    id: 71,
    organizationId: 30,
    title: 'Основа · Пятница',
    seriesId: 9,
    priceMode: 'fixed',
    price: 1500,
    currency: 'BYN',
  }
  autoPayload = view()
  subsPayload = { subscriptions: [] }
  fetchMock.mockReset().mockImplementation(async (url: string, opts?: { method?: string }) => {
    if (url.endsWith('/subscriptions/my')) return subsPayload
    if (opts?.method === 'PUT') return subscribed()
    if (opts?.method === 'DELETE') return view()
    if (opts?.method === 'POST') return autoPayload
    return {}
  })
  refresh.mockClear()
  route.params = { orgId: '30', eventId: '71' }
  Object.entries({
    computed,
    ref,
    watch,
    onUnmounted,
    definePageMeta: () => undefined,
    useRoute: () => route,
    useOrgTimezone: () => ({ tz: ref('Europe/Minsk') }),
    $fetch: fetchMock,
    apiErrorCode,
    apiErrorStatus,
    apiErrorMessage,
    useFetch: (url: string | (() => string)) => {
      const path = typeof url === 'function' ? url() : url
      if (path.endsWith('/auto-booking'))
        return { data: ref(autoPayload), error: ref(null), pending: ref(false), refresh }
      if (path.endsWith('/organizations/30'))
        return {
          data: ref({
            organization: { id: 30, subscriptionsEnabled: true },
            myMember: { organizationId: 30, role: 'player', status: 'active' },
          }),
          error: ref(null),
          pending: ref(false),
        }
      return {
        data: ref(eventPayload ? { event: eventPayload } : null),
        error: ref(eventPayload ? null : { statusCode: 404 }),
        pending: ref(false),
        refresh,
      }
    },
  }).forEach(([name, value]) => vi.stubGlobal(name, value))
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.unstubAllGlobals()
})

describe('Mini App: автозапись на серию (M-30)', () => {
  it('заголовок с названием серии и пояснение переключателя', async () => {
    wrapper = await render()
    expect(wrapper.text()).toContain('Автозапись')
    expect(wrapper.text()).toContain('Серия «Основа · Пятница»')
    expect(wrapper.text()).toContain('Запись создаётся в момент открытия, до общей очереди')
    expect(wrapper.get('[role="switch"]').attributes('aria-checked')).toBe('false')
    // без подписки список дат не показываем
    expect(wrapper.text()).not.toContain('Ближайшие')
  })

  it('событие вне серии: нечего включать', async () => {
    eventPayload = { ...eventPayload, seriesId: null }
    wrapper = await render()
    expect(wrapper.text()).toContain('не входит в серию')
    expect(wrapper.find('[role="switch"]').exists()).toBe(false)
  })

  it('организатор не включил автозапись: переключатель закрыт с объяснением', async () => {
    autoPayload = view({ enabled: false, limit: null })
    wrapper = await render()
    expect(wrapper.get('[role="switch"]').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('Организатор пока не включил автозапись для этой серии')
  })

  it('честные статусы дат и кнопки по состоянию', async () => {
    autoPayload = subscribed({
      dates: [
        dateRow({ eventId: 1, state: 'booked', bookingId: 3, bookingStatus: 'confirmed' }),
        dateRow({ eventId: 2, state: 'skipped' }),
        dateRow({ eventId: 3, state: 'failed', reason: 'subscription.not_enough_sessions' }),
        dateRow({ eventId: 4, state: 'booked', manual: true, bookingStatus: 'confirmed' }),
        dateRow({ eventId: 5, bookingOpensAt: FUTURE(3) }),
        dateRow({ eventId: 6, eventStatus: 'closed', state: 'booked', bookingStatus: 'confirmed' }),
      ],
    })
    wrapper = await render()
    const rows = wrapper.findAll('[data-date-row]')
    expect(rows).toHaveLength(6)
    const text = (i: number) => rows[i]!.text()
    expect(text(0)).toContain('записаны автоматически')
    expect(text(0)).toContain('Пропустить')
    expect(text(1)).toContain('пропускаете')
    expect(text(1)).toContain('Вернуть')
    expect(text(2)).toContain('не удалось записать')
    expect(text(2)).toContain('В абонементе не осталось занятий.')
    expect(text(2)).toContain('Вернуть')
    expect(text(3)).toContain('записаны вручную')
    expect(text(4)).toContain('ожидает открытия')
    expect(text(5)).toContain('записаны автоматически')
    expect(rows[5]!.findAll('button')).toHaveLength(0)
  })

  it('включение: лист способа оплаты, PUT с методом, список дат из ответа', async () => {
    wrapper = await render()
    await wrapper.get('[role="switch"]').trigger('click')
    await flushPromises()
    expect(dialog().exists()).toBe(true)
    expect(dialog().text()).toContain('Наличными организатору')
    expect(fetchMock).toHaveBeenCalledWith('/api/organizations/30/subscriptions/my')
    await dialog()
      .findAll('button')
      .find((b) => b.text().startsWith('Включить'))!
      .trigger('click')
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledWith('/api/organizations/30/series/9/auto-booking', {
      method: 'PUT',
      body: { method: 'cash' },
    })
    expect(dialog().exists()).toBe(false)
    expect(wrapper.get('[role="switch"]').attributes('aria-checked')).toBe('true')
    expect(wrapper.text()).toContain('Ближайшие')
  })

  it('абонемент: способ с абонемента уходит с subscriptionId', async () => {
    subsPayload = {
      subscriptions: [
        {
          id: 5,
          organizationId: 30,
          status: 'active',
          totalSessions: 8,
          usedSessions: 2,
          expiresAt: null,
        },
      ],
    }
    wrapper = await render()
    await wrapper.get('[role="switch"]').trigger('click')
    await flushPromises()
    expect(dialog().text()).toContain('С абонемента')
    await dialog().get('input[value="subscription:5"]').setValue(true)
    await dialog()
      .findAll('button')
      .find((b) => b.text().startsWith('Включить'))!
      .trigger('click')
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledWith('/api/organizations/30/series/9/auto-booking', {
      method: 'PUT',
      body: { method: 'subscription', subscriptionId: 5 },
    })
  })

  it('отказ подписки показывает понятное сообщение и не включает переключатель', async () => {
    fetchMock.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (url.endsWith('/subscriptions/my')) return subsPayload
      if (opts?.method === 'PUT')
        throw { statusCode: 409, data: { data: { code: 'series.auto_booking_disabled' } } }
      return {}
    })
    wrapper = await render()
    await wrapper.get('[role="switch"]').trigger('click')
    await flushPromises()
    await dialog()
      .findAll('button')
      .find((b) => b.text().startsWith('Включить'))!
      .trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Организатор выключил автозапись для этой серии')
    expect(wrapper.get('[role="switch"]').attributes('aria-checked')).toBe('false')
  })

  it('«Пропустить» шлёт eventId и skipped, строка берётся из ответа', async () => {
    autoPayload = subscribed({
      dates: [dateRow({ state: 'booked', bookingId: 3, bookingStatus: 'confirmed' })],
    })
    wrapper = await render()
    autoPayload = subscribed({ dates: [dateRow({ state: 'skipped' })] })
    await btn('Пропустить')!.trigger('click')
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledWith('/api/organizations/30/series/9/auto-booking/skip', {
      method: 'POST',
      body: { eventId: 71, skipped: true },
    })
    expect(wrapper.get('[data-date-row]').text()).toContain('пропускаете')
    expect(btn('Вернуть')).toBeDefined()
  })

  it('«Вернуть» шлёт skipped=false', async () => {
    autoPayload = subscribed({ dates: [dateRow({ state: 'skipped' })] })
    wrapper = await render()
    autoPayload = subscribed({
      dates: [dateRow({ state: 'booked', bookingId: 3, bookingStatus: 'confirmed' })],
    })
    await btn('Вернуть')!.trigger('click')
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledWith('/api/organizations/30/series/9/auto-booking/skip', {
      method: 'POST',
      body: { eventId: 71, skipped: false },
    })
    expect(wrapper.get('[data-date-row]').text()).toContain('записаны автоматически')
  })

  it('запись закрылась, пока экран был открыт: сообщение и перечитывание списка', async () => {
    autoPayload = subscribed({
      dates: [dateRow({ state: 'booked', bookingId: 3, bookingStatus: 'confirmed' })],
    })
    wrapper = await render()
    fetchMock.mockRejectedValueOnce({
      statusCode: 409,
      data: { data: { code: 'series.auto_booking_closed' } },
    })
    await btn('Пропустить')!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Запись на эту дату уже закрыта')
    expect(refresh).toHaveBeenCalled()
  })

  it('выключение: DELETE, записи остаются — об этом сказано', async () => {
    autoPayload = subscribed()
    wrapper = await render()
    await wrapper.get('[role="switch"]').trigger('click')
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledWith('/api/organizations/30/series/9/auto-booking', {
      method: 'DELETE',
    })
    expect(wrapper.get('[role="switch"]').attributes('aria-checked')).toBe('false')
    expect(wrapper.text()).toContain('Уже созданные записи остаются')
  })

  it('текущий способ оплаты виден, «Изменить» открывает лист', async () => {
    autoPayload = subscribed()
    wrapper = await render()
    expect(wrapper.text()).toContain('Наличными организатору')
    await btn('Изменить')!.trigger('click')
    await flushPromises()
    expect(dialog().exists()).toBe(true)
    expect(dialog().text()).toContain('Сохранить')
  })

  it('двойной клик по «Пропустить» не шлёт второй запрос, пока первый идёт', async () => {
    autoPayload = subscribed({
      dates: [dateRow({ state: 'booked', bookingId: 3, bookingStatus: 'confirmed' })],
    })
    wrapper = await render()
    let release!: (v: unknown) => void
    fetchMock.mockImplementationOnce(() => new Promise((r) => (release = r)))
    const b = btn('Пропустить')!
    await b.trigger('click')
    await b.trigger('click')
    expect(fetchMock.mock.calls.filter(([, o]) => o?.method === 'POST')).toHaveLength(1)
    release(autoPayload)
    await flushPromises()
  })
})

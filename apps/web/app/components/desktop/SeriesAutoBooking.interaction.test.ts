// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, onMounted, ref, watch } from 'vue'

import SeriesAutoBooking from './SeriesAutoBooking.vue'

import Toggle from '~/components/vt/Toggle.vue'
import { apiErrorMessage } from '~/utils/api-error'

const fetchMock = vi.fn()
let limit: number | null
let wrapper: ReturnType<typeof mount> | undefined

const seriesBody = () => ({ series: { id: 9, autoBookingLimit: limit }, events: [] })

async function render() {
  wrapper = mount(SeriesAutoBooking, {
    props: { orgId: 30, seriesId: 9 },
    global: { stubs: { VtToggle: Toggle } },
  })
  await flushPromises()
  return wrapper
}
const saveButton = () => wrapper!.findAll('button').find((b) => b.text().startsWith('Сохранить'))!
const input = () => wrapper!.find('input[inputmode="numeric"]')

beforeEach(() => {
  limit = null
  fetchMock.mockReset().mockImplementation(async (_url: string, opts?: { method?: string }) => {
    if (opts?.method === 'PUT') return { limit, subscribers: 3 }
    return seriesBody()
  })
  Object.entries({ computed, ref, watch, onMounted, $fetch: fetchMock, apiErrorMessage }).forEach(
    ([name, value]) => vi.stubGlobal(name, value),
  )
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.unstubAllGlobals()
})

describe('кабинет: лимит автозаписей серии (M-30, 30.3.2)', () => {
  it('автозапись выключена: переключатель выключен, поле лимита скрыто', async () => {
    await render()
    expect(fetchMock).toHaveBeenCalledWith('/api/organizations/30/series/9')
    expect(wrapper!.get('[role="switch"]').attributes('aria-checked')).toBe('false')
    expect(wrapper!.text()).toContain('Автозапись выключена')
    expect(input().exists()).toBe(false)
  })

  it('лимит задан: переключатель включён, значение в поле', async () => {
    limit = 8
    await render()
    expect(wrapper!.get('[role="switch"]').attributes('aria-checked')).toBe('true')
    expect((input().element as HTMLInputElement).value).toBe('8')
  })

  it('включение с лимитом: PUT {limit} и число подписчиков из ответа', async () => {
    await render()
    await wrapper!.get('[role="switch"]').trigger('click')
    await input().setValue('8')
    limit = 8
    await saveButton().trigger('click')
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledWith('/api/organizations/30/series/9/auto-booking-limit', {
      method: 'PUT',
      body: { limit: 8 },
    })
    expect(wrapper!.text()).toContain('Подписчиков: 3')
    expect(wrapper!.text()).toContain('Сохранено')
  })

  it.each(['', '0', '501', 'abc'])('лимит «%s» не уходит на сервер', async (text) => {
    await render()
    await wrapper!.get('[role="switch"]').trigger('click')
    await input().setValue(text)
    await saveButton().trigger('click')
    await flushPromises()
    expect(wrapper!.text()).toContain('Укажите целое число от 1 до 500')
    expect(fetchMock.mock.calls.some(([, o]) => o?.method === 'PUT')).toBe(false)
  })

  it('выключение отправляет limit: null', async () => {
    limit = 8
    await render()
    await wrapper!.get('[role="switch"]').trigger('click')
    limit = null
    await saveButton().trigger('click')
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledWith('/api/organizations/30/series/9/auto-booking-limit', {
      method: 'PUT',
      body: { limit: null },
    })
    expect(wrapper!.text()).toContain('подписки игроков сохранены')
  })

  it('«Сохранить» неактивна без изменений', async () => {
    limit = 8
    await render()
    expect(saveButton().attributes('disabled')).toBeDefined()
    await input().setValue('9')
    expect(saveButton().attributes('disabled')).toBeUndefined()
  })

  it('отказ сервера показывается, форма остаётся', async () => {
    await render()
    await wrapper!.get('[role="switch"]').trigger('click')
    await input().setValue('5')
    fetchMock.mockRejectedValueOnce({
      statusCode: 403,
      data: { data: { code: 'forbidden.manage_content' } },
    })
    await saveButton().trigger('click')
    await flushPromises()
    expect(wrapper!.text()).toContain('Нужны права организатора')
    expect((input().element as HTMLInputElement).value).toBe('5')
  })

  it('ошибка загрузки: сообщение и «Повторить»', async () => {
    fetchMock.mockRejectedValueOnce({ statusCode: 500 })
    await render()
    expect(wrapper!.text()).toContain('Не удалось загрузить настройки автозаписи')
    await wrapper!
      .findAll('button')
      .find((b) => b.text() === 'Повторить')!
      .trigger('click')
    await flushPromises()
    expect(wrapper!.find('[role="switch"]').exists()).toBe(true)
  })
})

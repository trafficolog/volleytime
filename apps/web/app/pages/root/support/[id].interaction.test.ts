// @vitest-environment happy-dom
import type {
  PlatformSupportAssigneeList,
  SupportTicketContext,
  PlatformSupportTicketDetail,
  PlatformSupportTicketList,
  PlatformSupportTicketRow,
} from '@volley-time/shared'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref, Suspense } from 'vue'

import SupportTicket from './[id].vue'

import ErrorState from '~/components/ErrorState.vue'
import SkeletonList from '~/components/SkeletonList.vue'
import { stubPlatformStaff, staffMe, type StaffState } from '~/test-support/platform-staff'

const TICKET_API = '/api/platform/support/tickets/7'
const QUEUE_API = '/api/platform/support/tickets'
const ASSIGNEES_API = '/api/platform/support/assignees'
const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString()
const ME = staffMe('support').userId

const apiFetch = vi.fn()
const navigateTo = vi.fn()
let wrapper: VueWrapper | undefined

const NuxtLink = defineComponent({
  props: { to: { type: String, default: '' } },
  setup:
    (p, { slots }) =>
    () =>
      h('a', { href: p.to }, slots.default?.()),
})

function detail(over: Partial<PlatformSupportTicketDetail> = {}): PlatformSupportTicketDetail {
  return {
    id: 7,
    number: 'S-1007',
    topic: 'Списали два занятия с абонемента',
    channel: 'bot',
    status: 'in_progress',
    authorRole: 'player',
    organization: { id: 3, name: 'VolleyTime Минск' },
    createdAt: iso(26 * 60),
    updatedAt: iso(60),
    solvedAt: null,
    author: {
      id: 100,
      name: 'Артём Кравцов',
      email: 'artem@example.test',
      telegramUsername: 'artyomk',
    },
    assignee: { id: 55, name: 'Анна' },
    firstResponseDueAt: iso(-120),
    firstRespondedAt: null,
    dueState: 'near',
    autocloseWarnedAt: null,
    lastMessageAt: iso(3 * 60),
    undelivered: null,
    context: null,
    messages: [
      {
        id: 1,
        kind: 'user',
        body: 'Записался на «Основу», а списали 2 занятия',
        author: { id: 100, name: 'Артём Кравцов' },
        createdAt: '2026-11-30T07:00:00.000Z',
        attachments: [],
      },
      {
        id: 2,
        kind: 'system',
        body: 'Обращение S-1007 создано',
        author: null,
        createdAt: iso(26 * 60),
        attachments: [],
      },
      {
        id: 3,
        kind: 'support',
        body: 'Проверили: вы заняли 2 места',
        author: { id: 55, name: 'Анна' },
        createdAt: iso(5 * 60),
        attachments: [],
      },
      {
        id: 4,
        kind: 'internal',
        body: 'Списание корректное, вернуть вручную по просьбе',
        author: { id: 55, name: 'Анна' },
        createdAt: iso(4 * 60),
        attachments: [],
      },
    ],
    ...over,
  }
}

function listRow(
  id: number,
  over: Partial<PlatformSupportTicketRow> = {},
): PlatformSupportTicketRow {
  const base: Partial<PlatformSupportTicketDetail> = detail({ id, number: `S-${1000 + id}` })
  delete base.messages
  return { ...base, ...over } as PlatformSupportTicketRow
}

const PAST_SOLVED = listRow(2, {
  topic: 'Не пришло напоминание',
  status: 'solved',
  createdAt: iso(40 * 24 * 60),
})
const PAST_OTHER_AUTHOR = listRow(3, {
  topic: 'Чужое обращение',
  author: { id: 101, name: 'Другой', email: null, telegramUsername: null },
})

const ASSIGNEES: PlatformSupportAssigneeList = {
  items: [
    { id: 1, name: 'Владелец' },
    { id: 55, name: 'Анна' },
    { id: 56, name: 'Сергей' },
  ],
}

interface Init {
  method?: string
  query?: Record<string, string>
  body?: Record<string, unknown>
}
type Handler = (init?: Init) => unknown
let handlers: Record<string, Handler>
let current: PlatformSupportTicketDetail

function fail(status: number, code?: string) {
  return Object.assign(new Error(`HTTP ${status}`), {
    statusCode: status,
    data: code ? { data: { code } } : undefined,
  })
}

beforeEach(() => {
  apiFetch.mockReset()
  navigateTo.mockReset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  current = detail()
  handlers = {
    [`GET ${TICKET_API}`]: () => current,
    [`GET ${QUEUE_API}`]: () =>
      ({ items: [listRow(7), PAST_SOLVED, PAST_OTHER_AUTHOR] }) as PlatformSupportTicketList,
    [`GET ${ASSIGNEES_API}`]: () => ASSIGNEES,
  }
  apiFetch.mockImplementation(async (url: string, init?: Init) => {
    const handler = handlers[`${init?.method ?? 'GET'} ${url}`]
    if (!handler) throw new Error(`unexpected ${init?.method ?? 'GET'} ${url}`)
    return handler(init)
  })
  vi.stubGlobal('definePageMeta', () => undefined)
  vi.stubGlobal('useHead', () => undefined)
  vi.stubGlobal('useRoute', () => ({ params: { id: '7' } }))
  vi.stubGlobal('navigateTo', navigateTo)
  vi.stubGlobal('createError', (e: unknown) => Object.assign(new Error('createError'), e))
  vi.stubGlobal('$fetch', apiFetch)
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('ref', ref)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function render(
  role: StaffState = 'support',
  onError?: (e: unknown) => void,
  unknownUserId = false,
) {
  stubPlatformStaff(role)
  if (unknownUserId)
    vi.stubGlobal('usePlatformStaffMe', () => ({
      data: ref({ ...staffMe('support'), userId: null }),
      pending: ref(false),
      error: ref(null),
      refresh: vi.fn(),
    }))
  wrapper = mount(
    defineComponent({ render: () => h(Suspense, null, { default: () => h(SupportTicket) }) }),
    {
      attachTo: document.body,
      global: {
        components: { ErrorState, SkeletonList, NuxtLink },
        stubs: { VtIcon: true },
        config: onError ? { errorHandler: onError } : {},
      },
    },
  )
  await flushPromises()
  return wrapper
}

function calls(method: string, url: string) {
  return apiFetch.mock.calls.filter(
    ([u, init]) => u === url && ((init as Init | undefined)?.method ?? 'GET') === method,
  )
}
const bodyOf = (call: unknown[]) => (call[1] as Init).body
const msgs = (w: VueWrapper) => w.findAll('[data-message]')
const compose = (w: VueWrapper) => w.get('[data-testid="reply-text"]')
const selectValue = (w: VueWrapper, testid: string) =>
  (w.get(`[data-testid="${testid}"]`).element as HTMLSelectElement).value

async function send(w: VueWrapper, text: string) {
  await compose(w).setValue(text)
  await w.get('[data-testid="reply-send"]').trigger('click')
  await flushPromises()
}

describe('root «Поддержка»: карточка обращения (29.3.3, R-13)', () => {
  it('loads the ticket and shows number, topic, author, role, organization and channel', async () => {
    const w = await render()
    expect(calls('GET', TICKET_API)).toHaveLength(1)
    const head = w.get('[data-testid="ticket-head"]').text()
    expect(head).toContain('S-1007')
    expect(head).toContain('Списали два занятия с абонемента')
    expect(head).toContain('Артём Кравцов')
    expect(head).toContain('игрок')
    expect(head).toContain('VolleyTime Минск')
    expect(head).toContain('Бот')
    expect(w.get('a[href="/root/support"]').text()).toContain('К очереди')
  })

  it('shows the thread in order; internal notes are marked and styled apart', async () => {
    const w = await render()
    expect(msgs(w).map((m) => m.attributes('data-kind'))).toEqual([
      'user',
      'system',
      'support',
      'internal',
    ])
    const note = w.get('[data-kind="internal"]')
    expect(note.text()).toContain('Внутренняя заметка · Анна')
    expect(note.text()).toContain('Списание корректное')
    expect(note.text()).toContain('Видно только команде')
    expect(w.get('[data-kind="support"]').text()).not.toContain('Внутренняя заметка')
    expect(w.get('[data-kind="user"]').text()).toContain('Артём Кравцов')
    // время в часовом поясе платформы, не в поясе машины
    expect(w.get('[data-kind="user"]').text()).toContain('30 нояб., 10:00')
  })

  it('sidebar: status, assignee, channel with delivery hint, due state and wait', async () => {
    const w = await render()
    const side = w.get('[data-testid="ticket-side"]').text()
    expect(selectValue(w, 'status-select')).toBe('in_progress')
    expect(side).toContain('Анна')
    expect(side).toContain('Бот · ответ уходит в бот')
    expect(side).toContain('осталось 1 ч')
    // «ждёт» — от последнего сообщения, не от создания
    expect(w.get('[data-testid="wait"]').text()).toContain('3 ч')
    expect(w.get('[data-testid="due"]').attributes('data-due')).toBe('near')
  })

  it('an answered ticket waits since the last message, a solved one shows no wait', async () => {
    current = detail({ status: 'answered', dueState: 'met', lastMessageAt: iso(50) })
    let w = await render()
    expect(w.get('[data-testid="wait"]').text()).toContain('50 мин')
    w.unmount()
    wrapper = undefined
    current = detail({ status: 'solved', dueState: 'met', solvedAt: iso(10) })
    w = await render()
    expect(w.get('[data-testid="wait"]').text()).toContain('—')
  })

  it('an overdue ticket is marked as overdue', async () => {
    current = detail({ dueState: 'overdue' })
    const w = await render()
    expect(w.get('[data-testid="due"]').text()).toContain('просрочено')
    expect(w.get('[data-testid="due"]').attributes('data-due')).toBe('overdue')
  })

  it('shows «не доставлено» with the reason, and nothing when delivered', async () => {
    current = detail({ undelivered: { at: iso(10), reason: 'bot_blocked' } })
    let w = await render()
    const alert = w.get('[data-testid="undelivered"]')
    expect(alert.text()).toContain('не доставлен')
    expect(alert.text()).toContain('бот заблокирован, email нет')
    w.unmount()
    wrapper = undefined
    current = detail()
    w = await render()
    expect(w.find('[data-testid="undelivered"]').exists()).toBe(false)
  })

  it('user card: a signed-in author shows name, Telegram and profile link, not the email', async () => {
    const w = await render()
    const card = w.get('[data-testid="ticket-user"]')
    expect(card.text()).toContain('Артём Кравцов')
    expect(card.text()).toContain('@artyomk')
    expect(card.text()).not.toContain('artem@example.test')
    expect(card.get('a[href="/root/users/100"]').text()).toContain('Профиль')
    expect(card.get('a[href="/root/organizations/3"]').text()).toContain('Организация')
  })

  it('a visitor without login: email only, no profile and organization links', async () => {
    current = detail({
      authorRole: 'visitor',
      channel: 'help_site',
      organization: null,
      author: { id: null, name: 'Лена', email: 'lena@example.test', telegramUsername: null },
    })
    const w = await render()
    const card = w.get('[data-testid="ticket-user"]')
    expect(card.text()).toContain('без входа')
    expect(card.text()).toContain('lena@example.test')
    expect(card.findAll('a')).toHaveLength(0)
    expect(w.get('[data-testid="ticket-side"]').text()).toContain('ответ уходит на email')
  })

  it('past tickets: the same author only, not this one, as links to their cards', async () => {
    const w = await render()
    expect(calls('GET', QUEUE_API)[0]![1]).toMatchObject({ query: { status: 'all' } })
    const past = w.get('[data-testid="ticket-past"]')
    expect(past.text()).toContain('S-1002')
    expect(past.text()).toContain('Не пришло напоминание')
    expect(past.find('a[href="/root/support/2"]').exists()).toBe(true)
    expect(past.text()).not.toContain('S-1007')
    expect(past.text()).not.toContain('Чужое обращение')
  })

  it('past tickets are optional: a failed history does not break the card', async () => {
    handlers[`GET ${QUEUE_API}`] = () => {
      throw fail(500)
    }
    const w = await render()
    expect(w.find('[data-testid="ticket-head"]').exists()).toBe(true)
    expect(w.get('[data-testid="ticket-past"]').text()).toContain('нет')
  })

  describe('reply and internal note', () => {
    it('reply is sent as kind support with a client key; status «есть ответ» by default', async () => {
      handlers[`POST ${TICKET_API}/messages`] = () =>
        (current = detail({
          status: 'answered',
          lastMessageAt: iso(0),
          messages: [
            ...current.messages,
            {
              id: 9,
              kind: 'support',
              body: 'Готово',
              author: { id: ME, name: 'Я' },
              createdAt: iso(0),
              attachments: [],
            },
          ],
        }))
      const w = await render()
      await send(w, 'Готово')
      const post = calls('POST', `${TICKET_API}/messages`)
      expect(post).toHaveLength(1)
      expect(bodyOf(post[0]!)).toMatchObject({ kind: 'support', body: 'Готово' })
      expect(typeof (bodyOf(post[0]!) as { clientKey: string }).clientKey).toBe('string')
      // выбрано «ждём пользователя» — отдельного PATCH нет
      expect(calls('PATCH', TICKET_API)).toHaveLength(0)
      expect(msgs(w)).toHaveLength(5)
      expect(selectValue(w, 'status-select')).toBe('answered')
      expect((compose(w).element as HTMLTextAreaElement).value).toBe('')
    })

    it('«статус после ответа» chosen by the agent is applied after the reply', async () => {
      handlers[`POST ${TICKET_API}/messages`] = () => (current = detail({ status: 'answered' }))
      handlers[`PATCH ${TICKET_API}`] = () => (current = detail({ status: 'solved' }))
      const w = await render()
      await w.get('[data-testid="after-reply"]').setValue('solved')
      await send(w, 'Решили')
      expect(bodyOf(calls('PATCH', TICKET_API)[0]!)).toEqual({ status: 'solved' })
      expect(selectValue(w, 'status-select')).toBe('solved')
    })

    it('internal note: kind internal, status untouched, says it is not sent to the user', async () => {
      handlers[`POST ${TICKET_API}/messages`] = () => current
      const w = await render()
      await w.get('[data-testid="mode-note"]').trigger('click')
      expect(w.text()).toContain('Заметка не уходит пользователю')
      expect(w.find('[data-testid="after-reply"]').exists()).toBe(false)
      await send(w, 'Только для своих')
      expect(bodyOf(calls('POST', `${TICKET_API}/messages`)[0]!)).toMatchObject({
        kind: 'internal',
        body: 'Только для своих',
      })
      expect(calls('PATCH', TICKET_API)).toHaveLength(0)
    })

    it('reply mode tells that the answer goes to the user', async () => {
      const w = await render()
      expect(w.text()).toContain('Ответ уйдёт')
      expect(w.get('[data-testid="mode-reply"]').attributes('aria-selected')).toBe('true')
    })

    it('empty or blank text cannot be sent', async () => {
      const w = await render()
      const btn = w.get('[data-testid="reply-send"]')
      expect(btn.attributes('disabled')).toBeDefined()
      await compose(w).setValue('   ')
      expect(btn.attributes('disabled')).toBeDefined()
      await compose(w).setValue('Текст')
      expect(btn.attributes('disabled')).toBeUndefined()
    })

    it('a failed send keeps the text and retries with the same client key', async () => {
      let attempt = 0
      handlers[`POST ${TICKET_API}/messages`] = () => {
        attempt += 1
        if (attempt === 1) throw fail(500)
        return current
      }
      const w = await render()
      await send(w, 'Повтор')
      expect(w.get('[role="alert"]').text()).toContain('Не удалось')
      expect((compose(w).element as HTMLTextAreaElement).value).toBe('Повтор')
      await w.get('[data-testid="reply-send"]').trigger('click')
      await flushPromises()
      const keys = calls('POST', `${TICKET_API}/messages`).map(
        (c) => (bodyOf(c) as { clientKey: string }).clientKey,
      )
      expect(keys).toHaveLength(2)
      expect(keys[0]).toBe(keys[1])
    })

    it('does not send twice while the request is running', async () => {
      let release: (v: unknown) => void = () => undefined
      handlers[`POST ${TICKET_API}/messages`] = () => new Promise((r) => (release = r))
      const w = await render()
      await compose(w).setValue('Один раз')
      await w.get('[data-testid="reply-send"]').trigger('click')
      await w.get('[data-testid="reply-send"]').trigger('click')
      expect(calls('POST', `${TICKET_API}/messages`)).toHaveLength(1)
      expect(w.get('[data-testid="reply-send"]').attributes('disabled')).toBeDefined()
      release(current)
      await flushPromises()
    })

    it('the reply went through but the follow-up status change failed: text is cleared, only the status can be retried', async () => {
      const posted = detail({
        status: 'answered',
        messages: [
          ...detail().messages,
          {
            id: 9,
            kind: 'support',
            body: 'Решили',
            author: { id: ME, name: 'Я' },
            createdAt: iso(0),
            attachments: [],
          },
        ],
      })
      handlers[`POST ${TICKET_API}/messages`] = () => (current = posted)
      let patches = 0
      handlers[`PATCH ${TICKET_API}`] = () => {
        patches += 1
        if (patches === 1) throw fail(500)
        return (current = { ...posted, status: 'solved' })
      }
      const w = await render()
      await w.get('[data-testid="after-reply"]').setValue('solved')
      await send(w, 'Решили')
      // ответ ушёл: он в переписке, поле пустое, сообщение не «не удалось отправить»
      expect(msgs(w)).toHaveLength(5)
      expect((compose(w).element as HTMLTextAreaElement).value).toBe('')
      expect(w.get('[role="alert"]').text()).toContain('Ответ отправлен, статус не изменён')
      expect(calls('GET', TICKET_API)).toHaveLength(1)
      // повторить можно только смену статуса, второй ответ не уходит
      await w.get('[data-testid="retry-status"]').trigger('click')
      await flushPromises()
      expect(calls('POST', `${TICKET_API}/messages`)).toHaveLength(1)
      expect(bodyOf(calls('PATCH', TICKET_API)[1]!)).toEqual({ status: 'solved' })
      expect(selectValue(w, 'status-select')).toBe('solved')
      expect(w.find('[data-testid="retry-status"]').exists()).toBe(false)
      expect(w.find('[role="alert"]').exists()).toBe(false)
    })

    it('a reply to a solved ticket is refused: the agent sees why and the fresh ticket', async () => {
      handlers[`POST ${TICKET_API}/messages`] = () => {
        current = detail({ status: 'solved', dueState: 'met' })
        throw fail(409, 'support.ticket_solved')
      }
      const w = await render()
      await send(w, 'Поздно')
      expect(w.get('[role="alert"]').text()).toContain('решено')
      expect(selectValue(w, 'status-select')).toBe('solved')
      expect((compose(w).element as HTMLTextAreaElement).value).toBe('Поздно')
    })

    it('two colleagues: the other answer arrives with the response, nothing is lost', async () => {
      const theirs = {
        id: 8,
        kind: 'support' as const,
        body: 'Коллега уже ответил',
        author: { id: 56, name: 'Сергей' },
        createdAt: iso(1),
        attachments: [],
      }
      handlers[`POST ${TICKET_API}/messages`] = () =>
        (current = detail({
          status: 'answered',
          messages: [
            ...current.messages,
            theirs,
            {
              id: 9,
              kind: 'support',
              body: 'Мой ответ',
              author: { id: ME, name: 'Я' },
              createdAt: iso(0),
              attachments: [],
            },
          ],
        }))
      const w = await render()
      await send(w, 'Мой ответ')
      const text = w.get('[data-testid="thread"]').text()
      expect(text.indexOf('Коллега уже ответил')).toBeGreaterThan(-1)
      expect(text.indexOf('Коллега уже ответил')).toBeLessThan(text.indexOf('Мой ответ'))
    })
  })

  describe('status and assignee', () => {
    it('changes the status from the select with a PATCH of that field only', async () => {
      handlers[`PATCH ${TICKET_API}`] = () => (current = detail({ status: 'answered' }))
      const w = await render()
      await w.get('[data-testid="status-select"]').setValue('answered')
      await flushPromises()
      expect(bodyOf(calls('PATCH', TICKET_API)[0]!)).toEqual({ status: 'answered' })
    })

    it('«Взять в работу» assigns the signed-in member and disappears once mine', async () => {
      current = detail({ status: 'new', assignee: null })
      handlers[`PATCH ${TICKET_API}`] = () =>
        (current = detail({ status: 'in_progress', assignee: { id: ME, name: 'Я' } }))
      const w = await render()
      await w.get('[data-testid="take"]').trigger('click')
      await flushPromises()
      expect(bodyOf(calls('PATCH', TICKET_API)[0]!)).toEqual({ assigneeUserId: ME })
      expect(w.find('[data-testid="take"]').exists()).toBe(false)
      expect(selectValue(w, 'assignee-select')).toBe(String(ME))
    })

    it('«Решено» closes the ticket and disappears once solved', async () => {
      handlers[`PATCH ${TICKET_API}`] = () =>
        (current = detail({ status: 'solved', dueState: 'met', solvedAt: iso(0) }))
      const w = await render()
      await w.get('[data-testid="solve"]').trigger('click')
      await flushPromises()
      expect(bodyOf(calls('PATCH', TICKET_API)[0]!)).toEqual({ status: 'solved' })
      expect(w.find('[data-testid="solve"]').exists()).toBe(false)
    })

    it.each(['owner', 'admin', 'support'] as const)(
      '%s hands over to a colleague from the assignees list',
      async (role) => {
        handlers[`PATCH ${TICKET_API}`] = () =>
          (current = detail({ assignee: { id: 56, name: 'Сергей' } }))
        const w = await render(role)
        expect(calls('GET', ASSIGNEES_API)).toHaveLength(1)
        const options = w
          .get('[data-testid="assignee-select"]')
          .findAll('option')
          .map((o) => o.text())
        expect(options).toEqual(['Владелец', 'Анна', 'Сергей'])
        await w.get('[data-testid="assignee-select"]').setValue('56')
        await flushPromises()
        expect(bodyOf(calls('PATCH', TICKET_API)[0]!)).toEqual({ assigneeUserId: 56 })
      },
    )

    it('the current assignee stays in the list even if no longer assignable', async () => {
      current = detail({ assignee: { id: 99, name: 'Бывший' } })
      const w = await render('admin')
      const options = w
        .get('[data-testid="assignee-select"]')
        .findAll('option')
        .map((o) => o.text())
      expect(options).toContain('Бывший')
    })

    it('a failed assignees request leaves only «Взять в работу»', async () => {
      handlers[`GET ${ASSIGNEES_API}`] = () => {
        throw fail(500)
      }
      const w = await render('support')
      expect(w.find('[data-testid="assignee-select"]').exists()).toBe(false)
      expect(w.find('[data-testid="take"]').exists()).toBe(true)
    })

    it('while the role is not known no assignees are requested', async () => {
      await render('pending')
      expect(calls('GET', ASSIGNEES_API)).toHaveLength(0)
    })

    it('any 403 during an action is shown as «Нет доступа», not the generic text', async () => {
      handlers[`PATCH ${TICKET_API}`] = () => {
        throw fail(403, 'forbidden.platform_role')
      }
      const w = await render()
      await w.get('[data-testid="solve"]').trigger('click')
      await flushPromises()
      expect(w.get('[role="alert"]').text()).toContain('Нет доступа')
      expect(w.get('[role="alert"]').text()).not.toContain('Не удалось')
    })

    it('«Взять в работу» is hidden until the signed-in member is known', async () => {
      current = detail({ status: 'new', assignee: null })
      const w = await render()
      expect(w.find('[data-testid="take"]').exists()).toBe(true)
      w.unmount()
      wrapper = undefined
      const w2 = await render('support', undefined, true)
      expect(w2.find('[data-testid="take"]').exists()).toBe(false)
    })

    it('an invalid assignee: the reason is shown and the ticket is reloaded', async () => {
      handlers[`PATCH ${TICKET_API}`] = () => {
        throw fail(422, 'support.assignee_invalid')
      }
      const w = await render('owner')
      await w.get('[data-testid="assignee-select"]').setValue('56')
      await flushPromises()
      expect(w.get('[role="alert"]').text()).toContain('исполнител')
      expect(calls('GET', TICKET_API).length).toBeGreaterThanOrEqual(2)
    })
  })

  describe('context from the app (29.3.6)', () => {
    const CONTEXT: SupportTicketContext = {
      role: 'player',
      organization: { id: 3, name: 'VolleyTime Минск' },
      event: {
        id: 9,
        title: 'Игра в среду',
        startsAt: '2026-11-30T17:00:00.000Z',
        organization: { id: 3, name: 'VolleyTime Минск' },
      },
      subscription: {
        id: 4,
        planName: 'Основа',
        status: 'active',
        organization: { id: 3, name: 'VolleyTime Минск' },
      },
      screen: 'payments',
      appVersion: '0.6.0',
      platform: 'telegram',
      capturedAt: '2026-11-30T07:00:00.000Z',
    }
    const box = (w: VueWrapper) => w.get('[data-testid="ticket-app-context"]')

    it('shows event, subscription, screen, version, platform and a group link', async () => {
      current = detail({ context: CONTEXT })
      const w = await render('admin')
      const text = box(w).text()
      expect(text).toContain('Игра в среду')
      expect(text).toContain('Основа')
      expect(text).toContain('payments')
      expect(text).toContain('0.6.0')
      expect(text).toContain('Telegram')
      expect(box(w).get('a').attributes('href')).toBe('/root/organizations/3')
      expect(w.find('[data-testid="app-context-empty"]').exists()).toBe(false)
    })

    it('a ticket without context shows an empty state and the card still works', async () => {
      const w = await render()
      expect(box(w).get('[data-testid="app-context-empty"]').text()).toContain(
        'Контекст не передан',
      )
      expect(w.find('[data-testid="reply-send"]').exists()).toBe(true)
    })

    it('missing fields show a dash', async () => {
      current = detail({
        context: {
          ...CONTEXT,
          organization: null,
          event: null,
          subscription: null,
          screen: null,
          appVersion: null,
          platform: null,
        },
      })
      const w = await render()
      for (const id of [
        'ctx-event',
        'ctx-subscription',
        'ctx-screen',
        'ctx-version',
        'ctx-platform',
      ])
        expect(box(w).get(`[data-testid="${id}"]`).text()).toBe('—')
      expect(box(w).find('a').exists()).toBe(false)
    })
  })

  describe('roles', () => {
    it.each(['owner', 'admin', 'support'] as const)(
      '%s sees controls that change the ticket',
      async (role) => {
        const w = await render(role)
        expect(w.find('[data-testid="reply-send"]').exists()).toBe(true)
        expect(w.find('[data-testid="status-select"]').exists()).toBe(true)
      },
    )

    it.each(['pending', 'error'] as const)(
      'while the role is %s no change controls are shown, the thread is',
      async (state) => {
        const w = await render(state)
        expect(w.find('[data-testid="reply-send"]').exists()).toBe(false)
        expect(w.find('[data-testid="reply-text"]').exists()).toBe(false)
        expect(w.find('[data-testid="status-select"]').exists()).toBe(false)
        expect(w.find('[data-testid="take"]').exists()).toBe(false)
        expect(w.find('[data-testid="solve"]').exists()).toBe(false)
        expect(msgs(w)).toHaveLength(4)
      },
    )
  })

  describe('loading and failures', () => {
    it('unknown ticket: a clear message and no controls', async () => {
      handlers[`GET ${TICKET_API}`] = () => {
        throw fail(404, 'support.ticket_not_found')
      }
      const w = await render()
      expect(w.get('[data-testid="not-found"]').text()).toContain('не найдено')
      expect(w.find('[data-testid="reply-send"]').exists()).toBe(false)
    })

    it('403 is access denied, not an empty card', async () => {
      handlers[`GET ${TICKET_API}`] = () => {
        throw fail(403, 'forbidden.platform_role')
      }
      const errors: unknown[] = []
      const w = await render('analyst', (e) => errors.push(e))
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({ statusCode: 403, message: 'Нет доступа к разделу' })
      expect(w.find('[data-testid="thread"]').exists()).toBe(false)
    })

    it('401 goes to login', async () => {
      handlers[`GET ${TICKET_API}`] = () => {
        throw fail(401)
      }
      await render()
      expect(navigateTo).toHaveBeenCalledWith('/auth/login')
    })

    it('a server error shows the retry state and recovers', async () => {
      let ok = false
      handlers[`GET ${TICKET_API}`] = () => {
        if (!ok) throw fail(500)
        return current
      }
      const w = await render()
      expect(w.findComponent(ErrorState).exists()).toBe(true)
      ok = true
      w.findComponent(ErrorState).vm.$emit('retry')
      await flushPromises()
      expect(w.get('[data-testid="ticket-head"]').text()).toContain('S-1007')
    })
  })
})

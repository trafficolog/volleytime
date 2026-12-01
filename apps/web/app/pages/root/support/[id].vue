<script setup lang="ts">
import {
  SUPPORT_MESSAGE_MAX,
  type PlatformSupportAssigneeList,
  type PlatformSupportTicketDetail,
  type PlatformSupportTicketList,
  type PlatformSupportTicketRow,
  type SupportContextPlatform,
  type SupportTicketContext,
  type SupportTicketStatus,
} from '@volley-time/shared'
import { computed, onMounted, ref, watch } from 'vue'

import { apiErrorCode, apiErrorStatus } from '~/utils/api-error'
import { rootOverviewFailure } from '~/utils/root-overview'
import {
  MESSAGE_KIND_LABEL,
  STATUS_CHIPS,
  STATUS_OPTIONS,
  UNDELIVERED_TEXT,
  channelLabel,
  deliveryHint,
  dueInfo,
  messageTime,
  pastTickets,
  roleLabel,
  ticketFailureMessage,
  ticketHref,
  waitText,
} from '~/utils/root-support'

definePageMeta({ layout: 'root', middleware: ['root'] })

// Изменения (ответ, статус, исполнитель) — только роли с правом на поддержку; пока роль грузится
// и при ошибке `staff/me` кнопок нет (29.3.1, R-15). Доступ всё равно проверяет сервер.
const { can } = usePlatformCan()
const { data: me } = usePlatformStaffMe()
const canWrite = computed(() => can('support'))

const route = useRoute()
const ASSIGNEES_API = '/api/platform/support/assignees'
const api = computed(() => `/api/platform/support/tickets/${String(route.params.id)}`)

const ticket = ref<PlatformSupportTicketDetail | null>(null)
const pending = ref(true)
const failed = ref(false)
const notFound = ref(false)
const now = ref(Date.now())
let seq = 0

useHead({
  title: computed(() =>
    ticket.value ? `${ticket.value.number} — Поддержка — Root Admin` : 'Обращение — Root Admin',
  ),
})

function forbidden(): never {
  throw createError({
    statusCode: 403,
    statusMessage: 'Forbidden',
    message: 'Нет доступа к разделу',
    fatal: true,
  })
}

// Загрузка и повторная загрузка после ошибки действия: свежее обращение заменяет показанное, так
// видны ответ и смена статуса, сделанные коллегой
async function load() {
  const mine = ++seq
  failed.value = false
  pending.value = true
  try {
    const res = await $fetch<PlatformSupportTicketDetail>(api.value)
    if (mine !== seq) return
    ticket.value = res
    notFound.value = false
    now.value = Date.now()
  } catch (e) {
    if (mine !== seq) return
    const status = apiErrorStatus(e)
    if (status === 404) {
      ticket.value = null
      notFound.value = true
    } else {
      const reaction = rootOverviewFailure(status)
      if (reaction === 'forbidden') forbidden()
      if (reaction === 'login') await navigateTo('/auth/login')
      failed.value = true
    }
  } finally {
    if (mine === seq) pending.value = false
  }
}
await load()

// Прошлые обращения автора: из той же очереди, что и в R-12; сбой не мешает карточке
const past = ref<PlatformSupportTicketRow[] | null>(null)
async function loadPast() {
  try {
    const res = await $fetch<PlatformSupportTicketList>('/api/platform/support/tickets', {
      query: { status: 'all' },
    })
    past.value = res.items
  } catch {
    past.value = []
  }
}
const pastList = computed(() =>
  ticket.value && past.value ? pastTickets(past.value, ticket.value) : [],
)

// Передать можно активному члену команды с доступом к поддержке: список отдаёт API Owner, Admin и
// Support (29.3.6), без контактов и ролей.
const assignees = ref<PlatformSupportAssigneeList['items'] | null>(null)
async function loadAssignees() {
  try {
    assignees.value = (await $fetch<PlatformSupportAssigneeList>(ASSIGNEES_API)).items
  } catch {
    assignees.value = null
  }
}
onMounted(() => {
  void loadPast()
})
watch(
  canWrite,
  (ok) => {
    if (ok && !assignees.value) void loadAssignees()
  },
  { immediate: true },
)
const assigneeOptions = computed(() => {
  const t = ticket.value
  if (!t || !assignees.value) return []
  const list = [...assignees.value]
  if (t.assignee && !list.some((m) => m.id === t.assignee!.id)) list.push(t.assignee)
  return list
})

const busy = ref(false)
// статус, который не удалось поставить после уже ушедшего ответа: повторяется только он
const statusRetry = ref<SupportTicketStatus | null>(null)
// ключ выпадающих списков: после отказа сервера список возвращается к актуальному значению
const rev = ref(0)
const actionError = ref('')

// любой 403 во время действия — «нет доступа» (роль могли сменить), а не общий сбой
function failureText(e: unknown): string {
  return apiErrorStatus(e) === 403
    ? 'Нет доступа к этому действию.'
    : ticketFailureMessage(apiErrorCode(e))
}

async function onActionFailure(e: unknown) {
  const status = apiErrorStatus(e)
  if (status === 401) return navigateTo('/auth/login')
  if (status === 403 && apiErrorCode(e) === 'forbidden.root_only') forbidden()
  actionError.value = failureText(e)
  rev.value += 1
  // состояние могло измениться у коллеги: показываем актуальное
  await load()
}

// Ответ уже ушёл, не удалась только смена статуса: ответ в переписке остаётся, ошибка про статус
async function onStatusAfterReplyFailure(e: unknown, wanted: SupportTicketStatus) {
  const status = apiErrorStatus(e)
  if (status === 401) return navigateTo('/auth/login')
  if (status === 403 && apiErrorCode(e) === 'forbidden.root_only') forbidden()
  statusRetry.value = wanted
  actionError.value = `Ответ отправлен, статус не изменён: ${failureText(e)}`
  rev.value += 1
}

async function patch(body: { status?: SupportTicketStatus; assigneeUserId?: number }) {
  if (!canWrite.value || busy.value) return
  busy.value = true
  actionError.value = ''
  try {
    ticket.value = await $fetch<PlatformSupportTicketDetail>(api.value, { method: 'PATCH', body })
    now.value = Date.now()
    if (body.status && body.status === statusRetry.value) statusRetry.value = null
  } catch (e) {
    await onActionFailure(e)
  } finally {
    busy.value = false
  }
}

function onStatus(e: Event) {
  void patch({ status: (e.target as HTMLSelectElement).value as SupportTicketStatus })
}
function onAssignee(e: Event) {
  const id = Number((e.target as HTMLSelectElement).value)
  if (id > 0) void patch({ assigneeUserId: id })
}
const takeable = computed(
  () =>
    !!ticket.value &&
    ticket.value.status !== 'solved' &&
    me.value?.userId != null &&
    ticket.value.assignee?.id !== me.value.userId,
)

// Ответ и заметка. Ключ повторной отправки живёт, пока текст не изменился: так повтор после сбоя
// не создаёт второе сообщение, а исправленный текст уходит новым.
type Mode = 'reply' | 'note'
const mode = ref<Mode>('reply')
const text = ref('')
const afterReply = ref<SupportTicketStatus>('answered')
let attempt: { key: string; kind: string; body: string } | null = null

function attemptKey(kind: string, body: string): string {
  if (!attempt || attempt.kind !== kind || attempt.body !== body)
    attempt = {
      key:
        globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      kind,
      body,
    }
  return attempt.key
}

const canSend = computed(() => canWrite.value && !busy.value && text.value.trim().length > 0)

async function sendMessage() {
  if (!canSend.value) return
  const kind = mode.value === 'reply' ? 'support' : 'internal'
  const body = text.value.trim()
  const clientKey = attemptKey(kind, body)
  busy.value = true
  actionError.value = ''
  try {
    const res = await $fetch<PlatformSupportTicketDetail>(`${api.value}/messages`, {
      method: 'POST',
      body: { kind, body, clientKey },
    })
    // сообщение сохранено: поле и ключ сбрасываем сразу, иначе повтор создал бы второй ответ
    ticket.value = res
    now.value = Date.now()
    text.value = ''
    attempt = null
    const wanted = afterReply.value
    afterReply.value = 'answered'
    statusRetry.value = null
    // после ответа статус «есть ответ»; другой выбранный статус ставится следом
    if (kind === 'support' && wanted !== 'answered') {
      try {
        ticket.value = await $fetch<PlatformSupportTicketDetail>(api.value, {
          method: 'PATCH',
          body: { status: wanted },
        })
        now.value = Date.now()
      } catch (e) {
        await onStatusAfterReplyFailure(e, wanted)
      }
    }
  } catch (e) {
    await onActionFailure(e)
  } finally {
    busy.value = false
  }
}

// Контекст из приложения (29.1.3): снимок при создании; у прежних обращений его нет
function contextRows(c: SupportTicketContext) {
  return {
    platform: c.platform ? PLATFORM_LABEL[c.platform] : null,
    event: c.event ? `${c.event.title} · ${messageTime(c.event.startsAt)}` : null,
    subscription: c.subscription ? `${c.subscription.planName} · ${c.subscription.status}` : null,
    screen: c.screen,
  }
}
const PLATFORM_LABEL: Record<SupportContextPlatform, string> = {
  telegram: 'Telegram',
  browser: 'Браузер',
}
const canOrgLink = computed(() => can('organizations'))

const sideRows = computed(() => {
  const t = ticket.value
  if (!t) return null
  return {
    due: dueInfo(t.dueState),
    wait: t.status === 'solved' ? '—' : waitText(t.lastMessageAt, now.value),
  }
})
</script>

<template>
  <div class="vt-mod vt-tk">
    <SkeletonList v-if="pending && !ticket" :count="4" />
    <div v-else-if="notFound" class="vt-card vt-mod-empty" data-testid="not-found">
      <p>Обращение не найдено: его нет или номер указан неверно.</p>
      <NuxtLink to="/root/support" class="vt-mod-link">К очереди</NuxtLink>
    </div>
    <ErrorState
      v-else-if="failed && !ticket"
      message="Не удалось загрузить обращение"
      @retry="load()"
    />
    <template v-else-if="ticket && sideRows">
      <header class="vt-root-overview__heading vt-tk-head" data-testid="ticket-head">
        <div>
          <h1 tabindex="-1">
            <span class="vt-code">{{ ticket.number }}</span> · {{ ticket.topic }}
            <span class="vt-chip vt-chip--solid" aria-label="root">ROOT</span>
          </h1>
          <p class="text-vt-mute-2">
            {{ ticket.author.name }} · {{ roleLabel(ticket.authorRole)
            }}<template v-if="ticket.organization"> · {{ ticket.organization.name }}</template> ·
            {{ channelLabel(ticket.channel) }}
          </p>
        </div>
        <NuxtLink to="/root/support" class="vt-btn vt-btn--ghost vt-btn--sm">
          <VtIcon name="chevron-l" :size="13" /> К очереди
        </NuxtLink>
      </header>

      <p v-if="ticket.undelivered" class="vt-tk-lost" role="status" data-testid="undelivered">
        <span class="vt-chip vt-chip--rose">не доставлено</span>
        Ответ не дошёл до пользователя: {{ UNDELIVERED_TEXT[ticket.undelivered.reason] }}.
      </p>

      <div class="vt-tk-grid">
        <div class="vt-card vt-tk-main">
          <ol class="vt-tk-thread" data-testid="thread" aria-label="Переписка">
            <li
              v-for="m in ticket.messages"
              :key="m.id"
              class="vt-tk-msg"
              :class="`vt-tk-msg--${m.kind}`"
              data-message
              :data-kind="m.kind"
            >
              <span v-if="m.kind === 'internal'" class="vt-tk-msg__who">
                {{ MESSAGE_KIND_LABEL.internal }} · {{ m.author?.name ?? 'команда' }}
              </span>
              <span v-else-if="m.kind !== 'system'" class="vt-tk-msg__who">
                {{ m.author?.name ?? MESSAGE_KIND_LABEL[m.kind] }}
              </span>
              <p class="vt-tk-msg__body">{{ m.body }}</p>
              <span class="vt-tk-msg__meta">
                {{ messageTime(m.createdAt)
                }}<template v-if="m.kind === 'internal'"> · Видно только команде</template>
              </span>
            </li>
          </ol>

          <div v-if="canWrite" class="vt-tk-compose">
            <div role="tablist" class="vt-tk-tabs">
              <button
                type="button"
                role="tab"
                class="vt-btn vt-btn--ghost vt-btn--sm"
                data-testid="mode-reply"
                :aria-selected="mode === 'reply'"
                @click="mode = 'reply'"
              >
                Ответ пользователю
              </button>
              <button
                type="button"
                role="tab"
                class="vt-btn vt-btn--ghost vt-btn--sm"
                data-testid="mode-note"
                :aria-selected="mode === 'note'"
                @click="mode = 'note'"
              >
                Внутренняя заметка
              </button>
            </div>
            <label class="vt-tk-sr" for="tk-text">
              {{ mode === 'reply' ? 'Ответ пользователю' : 'Внутренняя заметка' }}
            </label>
            <textarea
              id="tk-text"
              v-model="text"
              class="vt-field vt-tk-text"
              :class="{ 'vt-tk-text--note': mode === 'note' }"
              data-testid="reply-text"
              rows="3"
              :maxlength="SUPPORT_MESSAGE_MAX"
              :placeholder="
                mode === 'reply' ? 'Ответ уйдёт пользователю' : 'Видно только команде поддержки'
              "
            />
            <p v-if="actionError" class="vt-mod-error" role="alert">{{ actionError }}</p>
            <button
              v-if="statusRetry"
              type="button"
              class="vt-btn vt-btn--ghost vt-btn--sm"
              data-testid="retry-status"
              :disabled="busy"
              @click="patch({ status: statusRetry })"
            >
              Повторить смену статуса
            </button>
            <div class="vt-tk-compose__foot">
              <p class="vt-mod-muted">
                <template v-if="mode === 'reply'">
                  Ответ уйдёт пользователю. После ответа статус станет «ждём пользователя»; без
                  реакции 3 дня обращение закроется само.
                </template>
                <template v-else>Заметка не уходит пользователю.</template>
              </p>
              <label v-if="mode === 'reply'" class="vt-tk-after">
                <span class="vt-mod-muted">Статус после ответа</span>
                <select
                  v-model="afterReply"
                  class="vt-field vt-tk-select"
                  data-testid="after-reply"
                >
                  <option v-for="o in STATUS_OPTIONS" :key="o.value" :value="o.value">
                    {{ o.label }}
                  </option>
                </select>
              </label>
              <button
                type="button"
                class="vt-btn vt-btn--primary vt-btn--sm"
                data-testid="reply-send"
                :disabled="!canSend"
                @click="sendMessage"
              >
                <VtIcon name="send" :size="13" /> {{ mode === 'reply' ? 'Отправить' : 'Сохранить' }}
              </button>
            </div>
          </div>
        </div>

        <aside class="vt-tk-side" data-testid="ticket-side">
          <section class="vt-card vt-tk-card" aria-labelledby="tk-h-ticket">
            <h2 id="tk-h-ticket" class="vt-cap">Обращение</h2>
            <dl class="vt-tk-dl">
              <dt>Статус</dt>
              <dd>
                <select
                  v-if="canWrite"
                  :key="`s${rev}`"
                  class="vt-field vt-tk-select"
                  data-testid="status-select"
                  aria-label="Статус"
                  :value="ticket.status"
                  :disabled="busy"
                  @change="onStatus"
                >
                  <option v-for="o in STATUS_OPTIONS" :key="o.value" :value="o.value">
                    {{ o.label }}
                  </option>
                </select>
                <span v-else class="vt-chip" :class="STATUS_CHIPS[ticket.status].chip">{{
                  STATUS_CHIPS[ticket.status].label
                }}</span>
              </dd>
              <dt>Исполнитель</dt>
              <dd>
                <select
                  v-if="canWrite && assigneeOptions.length"
                  :key="`a${rev}`"
                  class="vt-field vt-tk-select"
                  data-testid="assignee-select"
                  aria-label="Исполнитель"
                  :value="ticket.assignee?.id ?? ''"
                  :disabled="busy"
                  @change="onAssignee"
                >
                  <option v-if="!ticket.assignee" value="" disabled>не назначен</option>
                  <option v-for="m in assigneeOptions" :key="m.id" :value="m.id">
                    {{ m.name }}
                  </option>
                </select>
                <template v-else>{{
                  ticket.assignee ? ticket.assignee.name : 'не назначен'
                }}</template>
              </dd>
              <dt>Тема</dt>
              <dd>{{ ticket.topic }}</dd>
              <dt>Канал</dt>
              <dd>{{ channelLabel(ticket.channel) }} · {{ deliveryHint(ticket.channel) }}</dd>
              <dt>Срок</dt>
              <dd>
                <span
                  class="vt-sup-due"
                  data-testid="due"
                  :data-due="ticket.dueState"
                  :data-tone="sideRows.due.tone"
                  >{{ sideRows.due.label }}</span
                >
              </dd>
              <dt>Ждёт</dt>
              <dd class="vt-mono" data-testid="wait">{{ sideRows.wait }}</dd>
            </dl>
            <div v-if="canWrite" class="vt-tk-actions">
              <button
                v-if="takeable"
                type="button"
                class="vt-btn vt-btn--ghost vt-btn--sm"
                data-testid="take"
                :disabled="busy"
                @click="patch({ assigneeUserId: me?.userId ?? undefined })"
              >
                Взять в работу
              </button>
              <button
                v-if="ticket.status !== 'solved'"
                type="button"
                class="vt-btn vt-btn--ghost vt-btn--sm"
                data-testid="solve"
                :disabled="busy"
                @click="patch({ status: 'solved' })"
              >
                Решено
              </button>
            </div>
          </section>

          <section class="vt-card vt-tk-card" data-testid="ticket-user" aria-labelledby="tk-h-user">
            <h2 id="tk-h-user" class="vt-cap">Пользователь</h2>
            <p class="vt-tk-name">
              <strong>{{ ticket.author.name }}</strong>
              <span v-if="ticket.author.telegramUsername" class="vt-code vt-mod-muted">
                @{{ ticket.author.telegramUsername }}</span
              >
            </p>
            <p v-if="ticket.author.id === null" class="vt-mod-muted">
              без входа<template v-if="ticket.author.email"> · {{ ticket.author.email }}</template>
            </p>
            <p class="vt-mod-muted">
              {{ roleLabel(ticket.authorRole)
              }}<template v-if="ticket.organization"> · {{ ticket.organization.name }}</template>
            </p>
            <div v-if="ticket.author.id !== null || ticket.organization" class="vt-tk-actions">
              <NuxtLink
                v-if="ticket.author.id !== null"
                :to="`/root/users/${ticket.author.id}`"
                class="vt-btn vt-btn--ghost vt-btn--sm"
                >Профиль</NuxtLink
              >
              <NuxtLink
                v-if="ticket.organization"
                :to="`/root/organizations/${ticket.organization.id}`"
                class="vt-btn vt-btn--ghost vt-btn--sm"
                >Организация</NuxtLink
              >
            </div>
          </section>

          <section class="vt-card vt-tk-card" aria-labelledby="tk-h-ctx">
            <h2 id="tk-h-ctx" class="vt-cap">Контекст обращения</h2>
            <dl class="vt-tk-dl">
              <dt>Создано</dt>
              <dd>{{ messageTime(ticket.createdAt) }}</dd>
              <dt>Первый ответ</dt>
              <dd>
                {{
                  ticket.firstRespondedAt
                    ? messageTime(ticket.firstRespondedAt)
                    : `до ${messageTime(ticket.firstResponseDueAt)}`
                }}
              </dd>
              <dt>Роль</dt>
              <dd>{{ roleLabel(ticket.authorRole) }}</dd>
            </dl>
          </section>

          <section
            class="vt-card vt-tk-card"
            data-testid="ticket-app-context"
            aria-labelledby="tk-h-app"
          >
            <h2 id="tk-h-app" class="vt-cap">Контекст из приложения</h2>
            <p v-if="!ticket.context" class="vt-mod-muted" data-testid="app-context-empty">
              Контекст не передан: обращение создано до его появления или из канала без экрана.
            </p>
            <dl v-else class="vt-tk-dl">
              <dt>Группа</dt>
              <dd>
                <template v-if="!ticket.context.organization">—</template>
                <NuxtLink
                  v-else-if="canOrgLink"
                  :to="`/root/organizations/${ticket.context.organization.id}`"
                  class="vt-mod-link"
                  >{{ ticket.context.organization.name }}</NuxtLink
                >
                <template v-else>{{ ticket.context.organization.name }}</template>
              </dd>
              <dt>Событие</dt>
              <dd data-testid="ctx-event">{{ contextRows(ticket.context).event ?? '—' }}</dd>
              <dt>Абонемент</dt>
              <dd data-testid="ctx-subscription">
                {{ contextRows(ticket.context).subscription ?? '—' }}
              </dd>
              <dt>Экран</dt>
              <dd class="vt-code" data-testid="ctx-screen">
                {{ contextRows(ticket.context).screen ?? '—' }}
              </dd>
              <dt>Версия</dt>
              <dd class="vt-code" data-testid="ctx-version">
                {{ ticket.context.appVersion ?? '—' }}
              </dd>
              <dt>Платформа</dt>
              <dd data-testid="ctx-platform">{{ contextRows(ticket.context).platform ?? '—' }}</dd>
              <dt>Снято</dt>
              <dd>{{ messageTime(ticket.context.capturedAt) }}</dd>
            </dl>
          </section>

          <section class="vt-card vt-tk-card" data-testid="ticket-past" aria-labelledby="tk-h-past">
            <h2 id="tk-h-past" class="vt-cap">Прошлые обращения</h2>
            <p v-if="past === null" class="vt-mod-muted">Загрузка…</p>
            <p v-else-if="!pastList.length" class="vt-mod-muted">Прошлых обращений нет.</p>
            <ul v-else class="vt-tk-past">
              <li v-for="t in pastList" :key="t.id">
                <NuxtLink :to="ticketHref(t.id)" class="vt-mod-link">{{ t.number }}</NuxtLink>
                · {{ t.topic }} ·
                <span class="vt-mod-muted">{{ STATUS_CHIPS[t.status].label }}</span>
              </li>
            </ul>
          </section>
        </aside>
      </div>
    </template>
  </div>
</template>

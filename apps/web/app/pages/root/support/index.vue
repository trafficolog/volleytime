<script setup lang="ts">
import type { PlatformSupportTicketList } from '@volley-time/shared'
import { computed, ref } from 'vue'

import { apiErrorStatus } from '~/utils/api-error'
import { rootOverviewFailure } from '~/utils/root-overview'
import {
  QUEUE_TABS,
  ROLE_FILTERS,
  STATUS_CHIPS,
  UNDELIVERED_TEXT,
  channelLabel,
  dueInfo,
  durationText,
  filterQueue,
  inProgressHint,
  queueCounters,
  roleLabel,
  sortQueue,
  ticketHref,
  waitText,
  type QueueTab,
  type RoleFilter,
} from '~/utils/root-support'

definePageMeta({ layout: 'root', middleware: ['root'] })
useHead({ title: 'Поддержка — Root Admin' })

const API = '/api/platform/support/tickets'
// роль вошедшего нужна только для вкладки «Мои»; пока не загрузилась, свои обращения не отличить
const { data: me } = usePlatformStaffMe()

const tab = ref<QueueTab>('active')
const role = ref<RoleFilter>('all')
const undelivered = ref(false)

const data = ref<PlatformSupportTicketList | null>(null)
const pending = ref(true)
const failed = ref(false)
const now = ref(Date.now())
let seq = 0

// Очередь грузится целиком (сервер отдаёт до 200 записей, ближайший срок первым), вкладки и
// фильтры работают по загруженному списку — просроченное без исполнителя не пропадает с «Мои»
async function load() {
  const mine = ++seq
  failed.value = false
  pending.value = true
  try {
    const res = await $fetch<PlatformSupportTicketList>(API, { query: { status: 'all' } })
    if (mine !== seq) return
    data.value = res
    now.value = Date.now()
  } catch (e) {
    if (mine !== seq) return
    // Доступ решает API: роль без права на поддержку получает 403, истёкшая сессия — вход
    const reaction = rootOverviewFailure(apiErrorStatus(e))
    if (reaction === 'forbidden') {
      throw createError({
        statusCode: 403,
        statusMessage: 'Forbidden',
        message: 'Нет доступа к разделу',
        fatal: true,
      })
    }
    if (reaction === 'login') await navigateTo('/auth/login')
    failed.value = true
  } finally {
    if (mine === seq) pending.value = false
  }
}
await load()

const all = computed(() => data.value?.items ?? [])
const counters = computed(() => queueCounters(all.value, now.value))
const undeliveredCount = computed(() => all.value.filter((t) => t.undelivered !== null).length)
const rows = computed(() =>
  sortQueue(
    filterQueue(all.value, {
      tab: tab.value,
      role: role.value,
      undelivered: undelivered.value,
      meId: me.value?.userId ?? null,
    }),
  ),
)

const kpis = computed(() => [
  { key: 'new', label: 'Новые', value: String(counters.value.new), hint: 'без ответа' },
  {
    key: 'in-progress',
    label: 'В работе',
    value: String(counters.value.inProgress),
    hint: inProgressHint(counters.value),
  },
  {
    key: 'waiting',
    label: 'Ждут пользователя',
    value: String(counters.value.waiting),
    hint: 'закроются через 3 дня',
  },
  {
    key: 'median',
    label: 'Первый ответ',
    value:
      counters.value.medianFirstResponseMinutes === null
        ? '—'
        : durationText(counters.value.medianFirstResponseMinutes),
    hint: counters.value.medianFirstResponseMinutes === null ? 'ответов нет' : 'медиана за 7 дней',
  },
])

const EMPTY_TEXT: Record<QueueTab, string> = {
  active: 'Обращений нет — очередь пуста.',
  new: 'Новых обращений нет.',
  mine: 'Своих обращений нет.',
  all: 'Обращений пока нет.',
}
</script>

<template>
  <div class="vt-mod">
    <header class="vt-root-overview__heading">
      <h1 tabindex="-1">
        Поддержка <span class="vt-chip vt-chip--solid" aria-label="root">ROOT</span>
      </h1>
      <p class="text-vt-mute-2">
        Обращения игроков, тренеров и организаторов · первый ответ в течение 4 рабочих часов
      </p>
    </header>

    <SkeletonList v-if="pending && !data" :count="4" />
    <ErrorState
      v-else-if="failed && !data"
      message="Не удалось загрузить обращения"
      @retry="load()"
    />
    <template v-else-if="data">
      <dl class="vt-mod-kpis" data-testid="mod-kpis">
        <div v-for="k in kpis" :key="k.key" class="vt-card vt-mod-kpi" :data-kpi="k.key">
          <dt class="vt-cap">{{ k.label }}</dt>
          <dd>
            <span class="vt-mono vt-mod-kpi__value">{{ k.value }}</span>
            <span class="vt-mod-kpi__hint">{{ k.hint }}</span>
          </dd>
        </div>
      </dl>

      <div class="vt-sup-filters">
        <div class="vt-mod-filters" role="group" aria-label="Обращения">
          <button
            v-for="t in QUEUE_TABS"
            :key="t.key"
            type="button"
            class="vt-btn vt-btn--sm"
            :aria-pressed="tab === t.key"
            :data-testid="`tab-${t.key}`"
            @click="tab = t.key"
          >
            {{ t.label }}
          </button>
        </div>
        <div class="vt-mod-filters" role="group" aria-label="Роль автора">
          <button
            v-for="r in ROLE_FILTERS"
            :key="r.key"
            type="button"
            class="vt-btn vt-btn--sm"
            :aria-pressed="role === r.key"
            :data-testid="`role-${r.key}`"
            @click="role = r.key"
          >
            {{ r.label }}
          </button>
        </div>
        <div class="vt-mod-filters">
          <button
            type="button"
            class="vt-btn vt-btn--sm"
            :aria-pressed="undelivered"
            data-testid="undelivered-toggle"
            @click="undelivered = !undelivered"
          >
            Не доставлено<template v-if="undeliveredCount > 0"> · {{ undeliveredCount }}</template>
          </button>
        </div>
      </div>

      <p v-if="failed" class="vt-mod-error" role="alert">
        Не удалось обновить список.
        <button type="button" class="vt-mod-link" @click="load()">Повторить</button>
      </p>

      <div class="vt-card vt-mod-table" :aria-busy="pending">
        <p v-if="!rows.length" class="vt-mod-empty" data-testid="queue-empty">
          {{ EMPTY_TEXT[tab] }}
        </p>
        <table v-else class="vt-sup-table" aria-label="Очередь обращений">
          <thead>
            <tr>
              <th scope="col">№</th>
              <th scope="col">Обращение</th>
              <th scope="col">Кто</th>
              <th scope="col">Канал</th>
              <th scope="col">Статус</th>
              <th scope="col">Ждёт</th>
              <th scope="col">Срок</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="t in rows" :key="t.id" :data-ticket="t.id" :data-due="t.dueState">
              <td class="vt-code vt-sup-num">{{ t.number }}</td>
              <td>
                <NuxtLink :to="ticketHref(t.id)" class="vt-sup-topic vt-sup-link">{{
                  t.topic
                }}</NuxtLink>
                <span class="vt-mod-muted vt-sup-sub">
                  {{ t.assignee ? t.assignee.name : 'не назначено' }}
                  <span
                    v-if="t.undelivered"
                    class="vt-chip vt-chip--rose vt-sup-lost"
                    data-testid="undelivered"
                    :title="UNDELIVERED_TEXT[t.undelivered.reason]"
                  >
                    не доставлено
                  </span>
                </span>
              </td>
              <td>
                <strong class="vt-sup-who">{{
                  t.author.id === null
                    ? `без входа · ${t.author.email ?? t.author.name}`
                    : t.author.name
                }}</strong>
                <span class="vt-mod-muted vt-sup-sub">
                  {{ roleLabel(t.authorRole)
                  }}<template v-if="t.organization"> · {{ t.organization.name }}</template>
                </span>
              </td>
              <td>{{ channelLabel(t.channel) }}</td>
              <td>
                <span class="vt-chip" :class="STATUS_CHIPS[t.status].chip">{{
                  STATUS_CHIPS[t.status].label
                }}</span>
              </td>
              <td class="vt-mono">
                {{ t.status === 'solved' ? '—' : waitText(t.lastMessageAt, now) }}
              </td>
              <td>
                <span class="vt-sup-due" :data-tone="dueInfo(t.dueState).tone">{{
                  dueInfo(t.dueState).label
                }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <p class="vt-mod-muted vt-mod-foot">
        Просроченные и близкие к сроку — сверху. Во вкладке «Мои» остаются и просроченные обращения
        без исполнителя: их ещё никто не взял.
      </p>
    </template>
  </div>
</template>

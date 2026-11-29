<script setup lang="ts">
import type { Subscription } from '@volley-time/db'

import {
  autoBookingMethodOptions,
  autoBookingPayload,
  autoBookingRow,
  methodLabel,
  type AutoBookingMethodOption,
  type MyAutoBooking,
} from '~/utils/series-auto-booking'

/**
 * Автозапись на серию (M-30, 30.3.2): переключатель, способ оплаты и ближайшие даты с
 * «Пропустить / Вернуть». Итоги и статусы считает сервер; экран только показывает ответ.
 */
definePageMeta({ layout: 'miniapp-org', middleware: ['auth'] })

interface SeriesEvent {
  id: number
  organizationId: number
  title: string
  seriesId: number | null
  priceMode: string
  price: number
}

const route = useRoute()
const orgId = computed(() => Number(route.params.orgId))
const eventId = computed(() => Number(route.params.eventId))
const { tz } = useOrgTimezone(orgId)

const {
  data: eventData,
  error: eventError,
  pending: eventPending,
  refresh: refreshEvent,
} = await useFetch<{ event: SeriesEvent }>(
  () => `/api/organizations/${orgId.value}/events/${eventId.value}`,
  { key: () => `auto-booking-event-${orgId.value}-${eventId.value}` },
)
const { data: orgData } = await useFetch<{ organization: { subscriptionsEnabled?: boolean } }>(
  () => `/api/organizations/${orgId.value}`,
  { key: () => `auto-booking-org-${orgId.value}` },
)
const ev = computed(() =>
  eventData.value?.event.id === eventId.value &&
  eventData.value.event.organizationId === orgId.value
    ? eventData.value.event
    : null,
)
const seriesId = computed(() => ev.value?.seriesId ?? null)
const base = computed(
  () => `/api/organizations/${orgId.value}/series/${seriesId.value}/auto-booking`,
)

const {
  data: fetched,
  error: autoError,
  pending: autoPending,
  refresh: refreshAuto,
} = await useFetch<MyAutoBooking>(() => base.value, {
  key: () => `auto-booking-${orgId.value}-${seriesId.value}`,
  immediate: seriesId.value !== null,
})

/** Последний ответ сервера: после каждого действия экран показывает его, а не свою догадку. */
const state = ref<MyAutoBooking | null>(null)
watch(
  fetched,
  (value) => {
    if (value) state.value = value
  },
  { immediate: true },
)
const view = computed(() => state.value)
const subscribed = computed(() => view.value?.subscription !== null && !!view.value?.subscription)

const now = ref(new Date())
const rows = computed(() =>
  (view.value?.dates ?? []).map((d) =>
    autoBookingRow(d, tz.value, now.value, { enabled: view.value?.enabled ?? true }),
  ),
)

const busy = ref(false)
const actionError = ref('')
const notice = ref('')
let alive = true
onUnmounted(() => {
  alive = false
})

async function guarded(run: () => Promise<void>, fallback: string) {
  if (busy.value) return
  busy.value = true
  actionError.value = ''
  notice.value = ''
  try {
    await run()
    now.value = new Date()
  } catch (error) {
    if (!alive) return
    actionError.value = apiErrorMessage(error, fallback)
    const code = apiErrorCode(error)
    // состояние ушло вперёд (запись закрыта, подписка снята, лимит выключен): показать актуальное
    if (code?.startsWith('series.auto_booking_')) await refreshAuto()
  } finally {
    if (alive) busy.value = false
  }
}

// выбор способа оплаты: те же способы, что у ручной записи
const sheetOpen = ref(false)
const subs = ref<Subscription[]>([])
const chosen = ref('')
const options = computed<AutoBookingMethodOption[]>(() =>
  ev.value
    ? autoBookingMethodOptions({
        priceMode: ev.value.priceMode,
        price: ev.value.price,
        subscriptionsEnabled: orgData.value?.organization.subscriptionsEnabled ?? null,
        subscriptions: subs.value,
      })
    : [],
)

function currentOptionId(): string {
  const sub = view.value?.subscription
  if (!sub) return ''
  return sub.method === 'subscription' ? `subscription:${sub.subscriptionId}` : sub.method
}

async function openSheet() {
  if (busy.value || !ev.value) return
  actionError.value = ''
  notice.value = ''
  const wanted = ev.value.priceMode !== 'split' && ev.value.price > 0
  if (wanted && orgData.value?.organization.subscriptionsEnabled === true) {
    try {
      const res = await $fetch<{ subscriptions: Subscription[] }>(
        `/api/organizations/${orgId.value}/subscriptions/my`,
      )
      subs.value = res.subscriptions.filter(
        (s) =>
          s.organizationId === orgId.value &&
          s.status === 'active' &&
          s.usedSessions < s.totalSessions &&
          (!s.expiresAt || new Date(s.expiresAt) > new Date()),
      )
    } catch {
      subs.value = []
    }
  }
  const current = currentOptionId()
  chosen.value = options.value.some((o) => o.id === current)
    ? current
    : (options.value[0]?.id ?? '')
  sheetOpen.value = true
}

async function saveSubscription() {
  if (!chosen.value) return
  const body = autoBookingPayload(chosen.value)
  await guarded(async () => {
    state.value = await $fetch<MyAutoBooking>(base.value, { method: 'PUT', body })
    sheetOpen.value = false
  }, 'Не удалось включить автозапись')
}

async function unsubscribe() {
  await guarded(async () => {
    state.value = await $fetch<MyAutoBooking>(base.value, { method: 'DELETE' })
    notice.value = 'Автозапись выключена. Уже созданные записи остаются обычными записями.'
  }, 'Не удалось выключить автозапись')
}

async function onToggle(next: boolean) {
  if (next) await openSheet()
  else await unsubscribe()
}

async function setSkipped(targetEventId: number, skipped: boolean) {
  await guarded(
    async () => {
      state.value = await $fetch<MyAutoBooking>(`${base.value}/skip`, {
        method: 'POST',
        body: { eventId: targetEventId, skipped },
      })
    },
    skipped ? 'Не удалось пропустить дату' : 'Не удалось вернуть дату',
  )
}

const toggleModel = computed({
  get: () => subscribed.value,
  set: (next: boolean) => void onToggle(next),
})
const canToggle = computed(() => !busy.value && (subscribed.value || view.value?.enabled === true))
const loadFailed = computed(() => !!eventError.value || !!autoError.value)
const pending = computed(() => eventPending.value || autoPending.value)
async function retry() {
  await Promise.all([refreshEvent(), seriesId.value === null ? undefined : refreshAuto()])
}
</script>

<template>
  <div class="min-h-screen pb-[calc(var(--player-dock-height,58px)+38px+var(--vt-safe-bottom))]">
    <VtMiniHeader
      title="Автозапись"
      :sub="ev ? `Серия «${ev.title}»` : undefined"
      :back="`/m/orgs/${orgId}/events/${eventId}`"
    />

    <SkeletonList v-if="pending && !view" :count="3" class="px-4 py-5" />
    <ErrorState v-else-if="loadFailed" message="Не удалось открыть автозапись" @retry="retry" />
    <main v-else-if="!ev || seriesId === null" class="px-4 py-5">
      <p class="vt-card p-4 text-sm text-vt-mute-2" role="status">
        Это событие не входит в серию — автозапись недоступна.
      </p>
    </main>
    <main v-else-if="view" class="px-4 py-5 space-y-3">
      <section class="vt-card p-4 flex items-center gap-3" aria-label="Автозапись на серию">
        <div class="flex-1 min-w-0">
          <div id="auto-booking-title" class="text-base font-semibold">
            Записывать меня на эту серию
          </div>
          <p class="text-xs text-vt-mute-2 mt-1 leading-snug">
            Запись создаётся в момент открытия, до общей очереди. Оплата — как обычно.
          </p>
        </div>
        <VtToggle v-model="toggleModel" labelledby="auto-booking-title" :disabled="!canToggle" />
      </section>

      <p
        v-if="!view.enabled && !subscribed"
        class="vt-card p-3 text-sm text-vt-mute-2"
        role="status"
      >
        Организатор пока не включил автозапись для этой серии.
      </p>
      <p v-else-if="!view.enabled" class="vt-card p-3 text-sm text-vt-mute-2" role="status">
        Организатор выключил автозапись: новые записи не создаются, подписка сохранена.
      </p>

      <template v-if="subscribed && view.subscription">
        <section class="vt-card p-3.5 flex items-center gap-3" aria-label="Способ оплаты">
          <div class="flex-1 min-w-0">
            <div class="vt-cap text-vt-mute-2">Оплата</div>
            <div class="text-sm font-semibold mt-1">
              {{ methodLabel(view.subscription.method) }}
            </div>
          </div>
          <button
            type="button"
            class="vt-btn vt-btn--ghost vt-btn--sm"
            :disabled="busy"
            @click="openSheet"
          >
            Изменить
          </button>
        </section>

        <h2 class="vt-cap text-vt-mute-2 mx-1 mt-3">Ближайшие</h2>
        <ul v-if="rows.length" class="vt-card px-3.5 py-1" data-date-list>
          <li
            v-for="(row, i) in rows"
            :key="row.eventId"
            data-date-row
            class="flex items-center gap-2.5 py-2.5"
            :class="i ? 'border-t border-vt-stroke' : ''"
          >
            <div class="flex-1 min-w-0">
              <div
                class="text-sm font-semibold whitespace-nowrap"
                :class="row.muted ? 'text-vt-mute-2' : 'text-vt-ink'"
              >
                {{ row.title }}
              </div>
              <div class="vt-mono text-xs text-vt-mute-2">{{ row.time }}</div>
              <p v-if="row.note" class="text-xs text-vt-mute-2 mt-1 leading-snug">
                {{ row.note }}
              </p>
            </div>
            <span
              class="vt-chip shrink-0"
              :class="row.chip.tone === 'default' ? '' : `vt-chip--${row.chip.tone}`"
              style="font-size: var(--fs-2xs)"
            >
              <span
                v-if="row.chip.dot"
                class="inline-block w-1.5 h-1.5 rounded-full bg-current"
                aria-hidden="true"
              />
              {{ row.chip.text }}
            </span>
            <button
              v-if="row.action"
              type="button"
              class="vt-btn vt-btn--ghost vt-btn--sm shrink-0"
              :disabled="busy"
              @click="setSkipped(row.eventId, row.action === 'skip')"
            >
              {{ row.action === 'skip' ? 'Пропустить' : 'Вернуть' }}
            </button>
          </li>
        </ul>
        <p v-else class="vt-card p-4 text-sm text-vt-mute-2">Ближайших дат серии пока нет.</p>
      </template>

      <p v-if="actionError" class="text-sm text-vt-rose-ink" role="alert">{{ actionError }}</p>
      <p v-if="notice" class="text-sm text-vt-mute-2" role="status">{{ notice }}</p>

      <p class="vt-card flex items-start gap-2 p-3 text-xs text-vt-mute-2">
        <VtIcon name="calendar" :size="13" class="shrink-0 mt-0.5" />
        <span>
          Отменить автозапись на конкретную дату можно до закрытия записи без штрафа. Организатор
          ограничивает число автозаписей в серии.
        </span>
      </p>
    </main>

    <VtSheet v-model="sheetOpen" title="Как оплатите">
      <div class="space-y-4">
        <fieldset class="space-y-2 min-w-0">
          <legend class="vt-cap text-vt-mute-2 mb-2.5 px-1">Способ оплаты</legend>
          <label
            v-for="o in options"
            :key="o.id"
            class="vt-card flex items-center gap-3 p-3.5 cursor-pointer"
          >
            <input
              v-model="chosen"
              type="radio"
              class="vt-radio"
              name="auto-booking-method"
              :value="o.id"
              :disabled="busy"
            />
            <span class="flex-1 min-w-0">
              <span class="block text-sm font-semibold">{{ o.label }}</span>
              <span class="block text-xs text-vt-mute-2 mt-1">{{ o.hint }}</span>
            </span>
          </label>
        </fieldset>
        <p class="text-xs text-vt-mute-2">
          Способ применяется ко всем будущим автозаписям. Занятие абонемента списывается при каждой
          записи.
        </p>
        <p v-if="actionError" class="text-sm text-vt-rose-ink" role="alert">{{ actionError }}</p>
        <button
          type="button"
          class="vt-btn vt-btn--primary vt-btn--lg vt-btn--full"
          :disabled="busy || !chosen"
          @click="saveSubscription"
        >
          {{ subscribed ? 'Сохранить' : 'Включить автозапись' }}
        </button>
      </div>
    </VtSheet>
  </div>
</template>

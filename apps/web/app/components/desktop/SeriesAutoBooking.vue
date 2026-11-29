<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'

import { apiErrorMessage } from '~/utils/api-error'
import { parseAutoBookingLimit } from '~/utils/series-auto-booking'

/**
 * Автозапись серии в карточке события кабинета (M-30, 30.3.2): организатор задаёт, сколько
 * подписчиков получают место на каждую дату при открытии записи; остальные — в обычной очереди.
 * Выключение сохраняет подписки игроков. Лимит — `PUT …/series/{id}/auto-booking-limit`.
 */
const props = defineProps<{ orgId: number; seriesId: number }>()

const base = computed(() => `/api/organizations/${props.orgId}/series/${props.seriesId}`)
const loading = ref(true)
const loadError = ref('')
/** Сохранённый лимит; `null` — автозапись выключена. */
const saved = ref<number | null>(null)
const enabled = ref(false)
const text = ref('')
const busy = ref(false)
const error = ref('')
const notice = ref('')
const subscribers = ref<number | null>(null)
let generation = 0

async function load() {
  const token = ++generation
  loading.value = true
  loadError.value = ''
  try {
    const res = await $fetch<{ series: { autoBookingLimit: number | null } }>(base.value)
    if (token !== generation) return
    applySaved(res.series.autoBookingLimit)
  } catch {
    if (token === generation) loadError.value = 'Не удалось загрузить настройки автозаписи'
  } finally {
    if (token === generation) loading.value = false
  }
}

function applySaved(limit: number | null) {
  saved.value = limit
  enabled.value = limit !== null
  text.value = limit === null ? '' : String(limit)
}

onMounted(load)
watch(() => [props.orgId, props.seriesId], load)

const dirty = computed(() =>
  enabled.value
    ? saved.value === null || text.value.trim() !== String(saved.value)
    : saved.value !== null,
)

async function save() {
  if (busy.value || !dirty.value) return
  error.value = ''
  notice.value = ''
  let limit: number | null = null
  if (enabled.value) {
    const parsed = parseAutoBookingLimit(text.value)
    if (!parsed.ok) {
      error.value = parsed.error
      return
    }
    limit = parsed.limit
  }
  const token = generation
  busy.value = true
  try {
    const res = await $fetch<{ limit: number | null; subscribers: number }>(
      `${base.value}/auto-booking-limit`,
      { method: 'PUT', body: { limit } },
    )
    if (token !== generation) return
    applySaved(res.limit)
    subscribers.value = res.subscribers
    notice.value =
      res.limit === null
        ? 'Сохранено. Автозапись выключена, подписки игроков сохранены.'
        : 'Сохранено.'
  } catch (cause) {
    error.value = apiErrorMessage(cause, 'Не удалось сохранить лимит')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="vt-card p-4 space-y-3" aria-labelledby="series-auto-title">
    <h2 id="series-auto-title" class="text-base font-semibold">Автозапись на серию</h2>

    <p v-if="loading" class="text-sm text-vt-mute-2" role="status">Загружаем…</p>
    <div v-else-if="loadError" class="space-y-2">
      <p class="text-sm text-vt-rose-ink" role="alert">{{ loadError }}</p>
      <button type="button" class="vt-btn vt-btn--ghost vt-btn--sm" @click="load">Повторить</button>
    </div>
    <template v-else>
      <div class="flex items-center gap-3">
        <span id="series-auto-switch" class="flex-1 text-sm">
          {{ enabled ? 'Автозапись включена' : 'Автозапись выключена' }}
        </span>
        <VtToggle v-model="enabled" labelledby="series-auto-switch" :disabled="busy" />
      </div>
      <div v-if="enabled">
        <label class="vt-label" for="series-auto-limit">Автозаписей на дату</label>
        <input
          id="series-auto-limit"
          v-model="text"
          inputmode="numeric"
          class="vt-field vt-mono max-w-32"
          :disabled="busy"
          :aria-invalid="error ? 'true' : undefined"
        />
        <p class="mt-1 text-xs text-vt-mute-2">
          Столько подписчиков (по порядку подписки) получают место при открытии записи. Остальные
          записываются как все — по общей очереди.
        </p>
      </div>
      <p v-else class="text-xs text-vt-mute-2">
        Игроки не смогут подписаться, новые автозаписи не создаются. Подписки сохраняются.
      </p>
      <p v-if="subscribers !== null" class="text-xs text-vt-mute-2">
        Подписчиков: {{ subscribers }}
      </p>
      <p v-if="error" class="text-sm text-vt-rose-ink" role="alert">{{ error }}</p>
      <p v-if="notice" class="text-sm text-vt-mute-2" role="status">{{ notice }}</p>
      <button
        type="button"
        class="vt-btn vt-btn--primary vt-btn--sm"
        :disabled="busy || !dirty"
        @click="save"
      >
        Сохранить
      </button>
    </template>
  </section>
</template>

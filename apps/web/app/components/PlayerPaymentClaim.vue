<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'

import { apiErrorCode, apiErrorMessage } from '~/utils/api-error'
import { formatMoneyRu } from '~/utils/labels'
import {
  CLAIM_METHOD_LABELS,
  claimedAtLabel,
  type ClaimMethod,
  type PaymentClaimView,
} from '~/utils/payment-claim'

/**
 * «Я оплатил» у игрока (30.2.2, P-20): статус оплаты своей записи, выбор способа, «Снять отметку».
 * Состояние — только с сервера (GET|POST|DELETE …/bookings/{id}/payment-claim); подтверждает оплату
 * организатор или тренер с флагом, а не игрок. Нечего платить или уже оплачено — блок не рисуется.
 */
const props = defineProps<{ orgId: number; bookingId: number; tz: string }>()
const emit = defineEmits<{ changed: [] }>()

const url = computed(
  () => `/api/organizations/${props.orgId}/bookings/${props.bookingId}/payment-claim`,
)
const view = ref<PaymentClaimView | null>(null)
const choosing = ref(false)
const busy = ref(false)
const error = ref('')
let seq = 0

async function load() {
  const mine = ++seq
  try {
    const { claim } = await $fetch<{ claim: PaymentClaimView }>(url.value)
    if (mine === seq) view.value = claim
  } catch {
    // экран оплаты остаётся рабочим: реквизиты показывает соседний блок
    if (mine === seq) view.value = null
  }
}
onMounted(load)
watch(url, () => {
  choosing.value = false
  view.value = null
  void load()
})

const visible = computed(
  () => !!view.value && ['unpaid', 'rejected', 'claimed'].includes(view.value.state),
)
const claimed = computed(() => view.value?.state === 'claimed')
const rejected = computed(() => view.value?.state === 'rejected')

async function send(method: 'POST' | 'DELETE', body?: { method: ClaimMethod }) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  const mine = ++seq
  try {
    const { claim } = await $fetch<{ claim: PaymentClaimView }>(
      url.value,
      body ? { method, body } : { method },
    )
    if (mine !== seq) return
    view.value = claim
    choosing.value = false
    emit('changed')
  } catch (e) {
    if (mine !== seq) return
    if (apiErrorCode(e) === 'payment.not_pending') {
      // организатор успел подтвердить: показываем актуальное состояние, а не ошибку
      choosing.value = false
      await load()
      emit('changed')
    } else {
      error.value = apiErrorMessage(e, 'Не удалось сохранить отметку. Попробуйте ещё раз')
    }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section
    v-if="visible && view"
    class="vt-card vt-card--raised p-4 mt-3"
    data-testid="payment-claim"
    aria-label="Оплата"
  >
    <div class="flex items-center justify-between gap-2">
      <span class="vt-cap text-vt-mute-2">Оплата</span>
      <span class="vt-chip vt-chip--amber">
        <span
          v-if="claimed"
          class="inline-block w-1.5 h-1.5 rounded-full bg-current"
          aria-hidden="true"
        />
        {{ claimed ? 'ждём подтверждения' : 'Не оплачено' }}
      </span>
    </div>
    <p class="vt-mono text-xl font-bold mt-2" data-testid="claim-amount">
      {{ formatMoneyRu(view.amount, view.currency) }}
    </p>

    <template v-if="claimed">
      <p class="text-xs text-vt-ink-3 mt-2 leading-snug">
        Вы отметили оплату {{ view.claimedAt ? claimedAtLabel(view.claimedAt, tz) : ''
        }}<template v-if="view.claimMethod"
          >: {{ CLAIM_METHOD_LABELS[view.claimMethod].toLowerCase() }}</template
        >. Организатор или тренер подтвердит её, статус придёт в бот.
      </p>
      <button
        type="button"
        class="vt-btn vt-btn--ghost vt-btn--full mt-2.5"
        :disabled="busy"
        @click="send('DELETE')"
      >
        Снять отметку
      </button>
    </template>
    <template v-else>
      <p v-if="rejected" class="text-xs text-vt-rose-ink mt-2 leading-snug" role="status">
        Организатор не нашёл ваш платёж. Проверьте реквизиты и отметьте оплату снова, когда
        оплатите.
      </p>
      <button
        v-if="!choosing"
        type="button"
        class="vt-btn vt-btn--primary vt-btn--full mt-3"
        :disabled="busy"
        @click="choosing = true"
      >
        Я оплатил
      </button>
      <div v-else class="mt-3 space-y-2" role="group" aria-label="Как вы оплатили?">
        <p class="text-sm font-semibold">Как вы оплатили?</p>
        <button
          v-for="(text, method) in CLAIM_METHOD_LABELS"
          :key="method"
          type="button"
          class="vt-btn vt-btn--ghost vt-btn--full"
          :disabled="busy"
          @click="send('POST', { method })"
        >
          {{ text }}
        </button>
        <button
          type="button"
          class="vt-btn vt-btn--ghost vt-btn--sm vt-btn--full"
          @click="choosing = false"
        >
          Отмена
        </button>
      </div>
    </template>
    <p v-if="error" class="text-xs text-vt-rose-ink mt-2" role="alert">{{ error }}</p>
  </section>
</template>

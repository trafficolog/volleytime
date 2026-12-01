<script setup lang="ts">
import { computed, ref } from 'vue'

import { apiErrorCode, apiErrorMessage } from '~/utils/api-error'
import { displayName, formatMoneyRu } from '~/utils/labels'
import { claimedAtLabel, claimRejectQuestion, paymentConfirmUrl } from '~/utils/payment-claim'
import { paymentConfirmLabel, paymentLineOf, type MoneyRowFields } from '~/utils/roster-today'

/**
 * Шторка приёма оплаты в «Составе сегодня» (30.2.3, M-26; P-20): «Получил наличными» или «Перевод
 * пришёл» подтверждает оплату записи, «Отклонить заявление» — только при заявлении игрока.
 * Подтверждение — `POST …/payment-confirm`: операция кассы с автором-подтвердившим («на зале ·
 * тренер …»); способ в кассе берётся из платежа или заявления, шторка его не подменяет. Право
 * проверяет сервер, шторка открывается только у тех, кто видит деньги события.
 */
interface PayRow extends MoneyRowFields {
  id: number
  user: { name: string | null; telegramUsername: string | null }
}
const props = defineProps<{ orgId: number; row: PayRow | null; tz: string }>()
const emit = defineEmits<{ resolved: []; close: []; notice: [message: string] }>()

const { confirm: askConfirm, haptic } = useTelegram()
const line = computed(() => (props.row ? paymentLineOf(props.row) : null))
const claimedAt = computed(() => props.row?.paymentClaim?.claimedAt ?? null)
const busy = ref(false)
const error = ref('')

async function decide(row: PayRow, decision: 'confirm' | 'reject') {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    if (decision === 'reject' && !(await askConfirm(claimRejectQuestion(displayName(row.user))))) {
      return
    }
    await $fetch(paymentConfirmUrl(props.orgId, row.id), {
      method: 'POST',
      body: { decision },
    })
    haptic(decision === 'confirm' ? 'success' : 'warning')
    emit('resolved')
    emit('close')
  } catch (e) {
    haptic('error')
    const code = apiErrorCode(e)
    if (code === 'payment.not_pending' || code === 'payment.claim_not_found') {
      // чужое решение или гонка: перечитываем состав, сообщение остаётся на экране состава
      emit('notice', 'Заявление уже обработано — список обновлён')
      emit('resolved')
      emit('close')
    } else {
      error.value = apiErrorMessage(e, 'Не удалось обработать оплату')
    }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <VtSheet
    :model-value="row !== null"
    :title="row ? `Оплата · ${displayName(row.user)}` : ''"
    @update:model-value="(open: boolean) => !open && emit('close')"
  >
    <div v-if="row && line" class="space-y-3" data-testid="pay-sheet">
      <p v-if="line.kind === 'claimed'" class="text-sm">
        <span class="vt-mono text-lg font-bold">{{
          formatMoneyRu(line.amount, line.currency)
        }}</span>
        <span v-if="claimedAt" class="text-vt-mute-2">
          · игрок отметил {{ claimedAtLabel(claimedAt, tz) }}</span
        >
      </p>
      <p v-else class="text-sm text-vt-mute-2">Игрок оплату не отмечал.</p>
      <p v-if="error" class="text-sm text-vt-rose-ink" role="alert">{{ error }}</p>
      <button
        type="button"
        class="vt-btn vt-btn--primary vt-btn--lg vt-btn--full"
        :disabled="busy"
        @click="decide(row, 'confirm')"
      >
        {{ paymentConfirmLabel(line, row.method) }}
      </button>
      <button
        v-if="line.kind === 'claimed'"
        type="button"
        class="vt-btn vt-btn--ghost vt-btn--full"
        :disabled="busy"
        @click="decide(row, 'reject')"
      >
        Отклонить заявление
      </button>
    </div>
  </VtSheet>
</template>

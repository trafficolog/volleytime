<script setup lang="ts">
import { computed, ref } from 'vue'

import { apiErrorCode, apiErrorMessage } from '~/utils/api-error'
import { displayName, formatMoneyRu } from '~/utils/labels'
import { claimedAtLabel, claimSubtitle, type ActiveClaimView } from '~/utils/payment-claim'

/**
 * Заявления «Я оплатил» события (30.2.2, P-20): кто из игроков сообщил об оплате, «Подтвердить» и
 * «Отклонить». Строки приходят из состава события; заявление в них есть только у тех, кто видит
 * деньги события (владелец, организатор, тренер с флагом), поэтому у остальных панели нет.
 * «Отклонить» отклоняет заявление: запись и платёж остаются, игрок может отметить оплату снова.
 */
interface ClaimRow {
  id: number
  user: { name: string | null; telegramUsername: string | null; image?: string | null }
  paymentClaim?: ActiveClaimView | null
}
const props = defineProps<{ orgId: number; rows: ClaimRow[]; tz: string }>()
const emit = defineEmits<{ resolved: [] }>()

const { confirm: askConfirm, haptic } = useTelegram()
const claims = computed(() => props.rows.filter((r) => !!r.paymentClaim))
const busy = ref<number | null>(null)
const error = ref('')

async function decide(row: ClaimRow, decision: 'confirm' | 'reject') {
  if (busy.value !== null) return
  busy.value = row.id
  error.value = ''
  try {
    if (decision === 'reject') {
      const ok = await askConfirm(
        `Отклонить заявление ${displayName(row.user)}? Запись останется, игрок сможет отметить оплату снова.`,
      )
      if (!ok) return
    }
    await $fetch(`/api/organizations/${props.orgId}/bookings/${row.id}/payment-confirm`, {
      method: 'POST',
      body: { decision },
    })
    haptic(decision === 'confirm' ? 'success' : 'warning')
    emit('resolved')
  } catch (e) {
    haptic('error')
    const code = apiErrorCode(e)
    error.value =
      code === 'payment.not_pending' || code === 'payment.claim_not_found'
        ? 'Заявление уже обработано — список обновлён'
        : apiErrorMessage(e, 'Не удалось обработать заявление')
    emit('resolved')
  } finally {
    busy.value = null
  }
}
</script>

<template>
  <section
    v-if="claims.length > 0 || error"
    class="space-y-2"
    data-testid="claims-panel"
    aria-label="Заявления об оплате"
  >
    <h2 class="vt-cap text-vt-mute-2 px-1">Игроки отметили «Я оплатил» · {{ claims.length }}</h2>
    <p v-if="error" class="text-sm text-vt-rose-ink px-1" role="alert">{{ error }}</p>
    <ul class="space-y-2">
      <li v-for="row in claims" :key="row.id" class="vt-card p-3" data-testid="claim-row">
        <div class="flex items-center gap-2.5">
          <VtAvatar :name="displayName(row.user)" :src="row.user.image ?? null" />
          <div class="flex-1 min-w-0">
            <div class="flex items-baseline justify-between gap-2">
              <span class="text-sm font-semibold truncate">{{ displayName(row.user) }}</span>
              <span class="vt-mono font-bold">{{
                formatMoneyRu(row.paymentClaim!.amount, row.paymentClaim!.currency)
              }}</span>
            </div>
            <div class="text-xs text-vt-mute-2">
              {{ claimSubtitle(row.paymentClaim!.method) }} ·
              {{ claimedAtLabel(row.paymentClaim!.claimedAt, tz) }}
            </div>
          </div>
        </div>
        <div class="flex gap-1.5 mt-2.5">
          <button
            type="button"
            class="vt-btn vt-btn--ghost flex-1"
            :disabled="busy !== null"
            @click="decide(row, 'reject')"
          >
            Отклонить
          </button>
          <button
            type="button"
            class="vt-btn vt-btn--primary flex-[1.6]"
            :disabled="busy !== null"
            @click="decide(row, 'confirm')"
          >
            <VtIcon name="check" :size="14" /> Подтвердить
          </button>
        </div>
      </li>
    </ul>
  </section>
</template>

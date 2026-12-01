<script setup lang="ts">
import { displayName, formatMoneyRu } from '~/utils/labels'
import { claimSubtitle } from '~/utils/payment-claim'
import type { PaymentLine } from '~/utils/roster-today'

/**
 * Оплата в строке игрока на экране «Состав сегодня» (30.2.3, M-26): «не оплачено» или «говорит,
 * что перевёл» с суммой заявления и кнопка «Принять» / «Подтвердить». Рисуется только у того, кто
 * видит деньги события; сама оплата — в шторке `RosterPaySheet`.
 */
defineProps<{
  line: Exclude<PaymentLine, { kind: 'paid' }>
  user: { name: string | null; telegramUsername: string | null }
}>()
defineEmits<{ pay: [] }>()
</script>

<template>
  <div class="attendance__pay flex items-center gap-2 pl-[42px]" data-testid="pay-line">
    <VtChip :tone="line.kind === 'claimed' ? 'amber' : 'rose'">{{
      line.kind === 'claimed' ? claimSubtitle(line.method) : 'не оплачено'
    }}</VtChip>
    <span v-if="line.kind === 'claimed'" class="vt-mono text-[13px] font-semibold">{{
      formatMoneyRu(line.amount, line.currency)
    }}</span>
    <button
      type="button"
      class="vt-btn vt-btn--ghost vt-btn--sm ml-auto"
      :aria-label="`${line.kind === 'claimed' ? 'Подтвердить' : 'Принять'} оплату: ${displayName(user)}`"
      @click="$emit('pay')"
    >
      {{ line.kind === 'claimed' ? 'Подтвердить' : 'Принять' }}
    </button>
  </div>
</template>

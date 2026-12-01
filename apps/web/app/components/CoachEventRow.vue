<script setup lang="ts">
import { eventPlace, timeRange, type CoachEvent } from '~/utils/member-mode'

/**
 * Строка тренировки у тренера (30.1.3, M-25): дата, название, время и место, заполненность.
 * Ведёт на «Состав» события (отметка пришедших); сумм нет.
 */
const props = defineProps<{ event: CoachEvent; tz: string; today?: boolean }>()
const zoned = (opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('ru-RU', { timeZone: props.tz, ...opts }).format(
    new Date(props.event.startsAt),
  )
const dayNum = computed(() => zoned({ day: 'numeric' }))
const weekday = computed(() => zoned({ weekday: 'short' }).toUpperCase())
const to = computed(() => `/m/orgs/${props.event.organizationId}/events/${props.event.id}/roster`)
const meta = computed(() =>
  [timeRange(props.event, props.tz), eventPlace(props.event)].filter(Boolean).join(' · '),
)
</script>

<template>
  <NuxtLink :to="to" class="coach-row">
    <div class="coach-row__date" aria-hidden="true">
      <div class="text-[28px] font-bold leading-none">{{ dayNum }}</div>
      <div class="mt-1 text-[11px] font-semibold text-vt-mute-2">{{ weekday }}</div>
    </div>
    <div class="min-w-0 flex-1">
      <div class="flex items-start gap-2">
        <div class="min-w-0 flex-1 text-[16px] font-bold">{{ event.title }}</div>
        <span v-if="today" class="vt-chip shrink-0">сегодня</span>
      </div>
      <div class="mt-0.5 text-[13px] text-vt-mute-2">{{ meta }}</div>
      <div class="mt-2 flex items-center gap-3">
        <VtMeter
          class="w-32"
          :value="event.taken"
          :max="event.capacity"
          :tone="today ? 'amber' : 'grass'"
          :label="`Занято ${event.taken} из ${event.capacity}`"
        />
        <span class="vt-mono text-[13px] font-semibold"
          >{{ event.taken }} / {{ event.capacity }}</span
        >
      </div>
    </div>
  </NuxtLink>
</template>

<style scoped>
.coach-row {
  display: flex;
  gap: 16px;
  padding: 14px 0;
  border-bottom: 1px solid var(--vt-hairline);
}
.coach-row:last-child {
  border-bottom: 0;
}
.coach-row:focus-visible {
  outline: 2px solid var(--vt-focus);
  outline-offset: 2px;
}
.coach-row__date {
  width: 48px;
  flex: 0 0 auto;
  text-align: center;
}
</style>

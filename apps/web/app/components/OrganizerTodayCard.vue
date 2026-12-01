<script setup lang="ts">
import { computed } from 'vue'

import { todayLabel, type TodayEventLike } from '~/utils/roster-today'

/**
 * «Сегодня · Основа в 20:00» на главной организатора (30.2.3, M-26): вход на экран зала
 * «Состав и отметка» ближайшего сегодняшнего события. Денег в карточке нет.
 */
const props = defineProps<{
  orgId: number
  event: TodayEventLike & { capacity: number; taken?: number }
  tz: string
}>()
const label = computed(() => todayLabel(props.event, props.tz))
</script>

<template>
  <NuxtLink
    :to="`/m/orgs/${orgId}/events/${event.id}/roster`"
    class="vt-card vt-card--hero organizer-today block p-4"
    data-testid="organizer-today"
  >
    <span class="flex items-center gap-3">
      <span class="min-w-0 flex-1">
        <span class="vt-cap block !text-[var(--vt-on-hero-2)]">{{ label }}</span>
        <span class="mt-1 block text-[17px] font-bold">Состав и отметка</span>
        <span v-if="event.taken !== undefined" class="vt-mono mt-1 block text-[13px]"
          >{{ event.taken }} / {{ event.capacity }}</span
        >
      </span>
      <VtIcon name="chevron-r" :size="18" class="shrink-0" aria-hidden="true" />
    </span>
  </NuxtLink>
</template>

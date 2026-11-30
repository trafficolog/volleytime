<script setup lang="ts">
import { isToday } from '~/utils/member-mode'

definePageMeta({ layout: 'miniapp-org', middleware: ['auth'] })

/**
 * «Мои тренировки» (30.1.3, M-25): только события, где пользователь тренер. Создавать и
 * переносить события может только организатор — у тренера здесь нет действий с расписанием.
 */
const route = useRoute()
const orgId = computed(() => Number(route.params.orgId))
const { tz } = useOrgTimezone(orgId)
const { isCoach, events, error, status, refresh } = await useCoachEvents(orgId)
const now = new Date()
</script>

<template>
  <div>
    <header class="px-4 pt-3">
      <h1 class="text-[20px] font-bold">Мои тренировки</h1>
      <p class="mt-0.5 text-[13px] text-vt-mute-2">Только события, где вы тренер</p>
    </header>
    <main class="px-4 py-2">
      <SkeletonList v-if="status === 'pending'" :count="3" />
      <ErrorState
        v-else-if="error"
        :message="apiErrorMessage(error, 'Не удалось загрузить тренировки')"
        @retry="refresh"
      />
      <ErrorState v-else-if="!isCoach" message="Этот экран — для тренера группы" />
      <template v-else>
        <EmptyState
          v-if="events.length === 0"
          title="Тренировок нет"
          description="Здесь появятся события, где вы тренер."
        />
        <CoachEventRow
          v-for="e in events"
          :key="e.id"
          :event="e"
          :tz="tz"
          :today="isToday(e, now, tz)"
        />
        <p class="vt-card mt-4 flex gap-3 p-4 text-[13px]">
          <VtIcon name="calendar" :size="18" />
          <span
            >Создавать и переносить события может только организатор. Тренера назначают на серию или
            на одно событие.</span
          >
        </p>
      </template>
    </main>
  </div>
</template>

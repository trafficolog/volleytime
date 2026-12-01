<script setup lang="ts">
definePageMeta({ layout: 'miniapp-org', middleware: ['auth'] })

/**
 * «Состав» тренера (30.1.3, M-25): тот же экран «Состав и отметка», что у организатора (30.2.1),
 * для ближайшей тренировки. Таб-бар ведёт прямо на него; этот экран — когда тренировок нет.
 */
const route = useRoute()
const orgId = computed(() => Number(route.params.orgId))
const { isCoach, events, error, status, refresh } = await useCoachEvents(orgId)
const next = computed(() => events.value[0] ?? null)
watch(
  next,
  (e) => {
    if (e) void navigateTo(`/m/orgs/${orgId.value}/events/${e.id}/roster`, { replace: true })
  },
  { immediate: true },
)
</script>

<template>
  <div>
    <header class="px-4 pt-3">
      <h1 class="text-[20px] font-bold">Состав</h1>
    </header>
    <main class="px-4 py-2">
      <SkeletonList v-if="status === 'pending' || next" :count="3" />
      <ErrorState
        v-else-if="error"
        :message="apiErrorMessage(error, 'Не удалось загрузить тренировки')"
        @retry="refresh"
      />
      <ErrorState v-else-if="!isCoach" message="Этот экран — для тренера группы" />
      <EmptyState
        v-else
        icon="users"
        title="Ближайших тренировок нет"
        description="Состав и отметка пришедших появятся, когда вас назначат тренером события."
      />
    </main>
  </div>
</template>

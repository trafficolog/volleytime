<script setup lang="ts">
import type { CoachRosterRow, EventBookingRow } from '@volley-time/core'
import type { Event } from '@volley-time/db'
import { formatDay, formatTime } from '@volley-time/shared'
import { computed, onUnmounted, ref, watch } from 'vue'

definePageMeta({ layout: 'miniapp-org', middleware: ['auth'] })

/**
 * «Отметить пришедших» в Mini App (30.2.1, P-19, M-26): один экран для организатора и тренера
 * события. Организатор попадает сюда из «Управления» событием, тренер — из карточки события.
 * Состав берётся из GET …/bookings: у тренера без права на оплату строки приходят без денег, а
 * платежи и цены этот экран не запрашивает вообще. Заявления «Я оплатил» (30.2.2) приходят в тех же
 * строках и только тем, кто видит деньги события: у тренера без флага панели заявлений нет.
 */
const route = useRoute()
const orgId = computed(() => Number(route.params.orgId))
const eventId = computed(() => Number(route.params.eventId))
const { tz } = useOrgTimezone(orgId)

const {
  data: orgData,
  error: orgError,
  status: orgStatus,
} = await useFetch<{
  organization: { id: number }
  myMember: { role: string; status: string; userId: number }
}>(() => `/api/organizations/${orgId.value}`, { key: () => `event-roster-org-${orgId.value}` })
const {
  data: evData,
  error: eventError,
  status: eventStatus,
  refresh: refreshEvent,
} = await useFetch<{ event: Event }>(
  () => `/api/organizations/${orgId.value}/events/${eventId.value}`,
  { key: () => `event-roster-${orgId.value}-${eventId.value}` },
)
const ev = computed(() => {
  const event = evData.value?.event
  return event?.id === eventId.value && event.organizationId === orgId.value ? event : null
})
const member = computed(() =>
  !orgError.value && orgData.value?.organization.id === orgId.value ? orgData.value.myMember : null,
)
const isManager = computed(
  () =>
    member.value?.status === 'active' && ['owner', 'organizer'].includes(member.value?.role ?? ''),
)
// тренер — только событий, где он назначен (как на сервере: роль в группе ∪ роль на событии)
const isEventCoach = computed(
  () =>
    member.value?.status === 'active' &&
    member.value.role === 'coach' &&
    !!ev.value?.coachUserIds?.includes(member.value.userId),
)
const allowed = computed(() => isManager.value || isEventCoach.value)

const rows = ref<(EventBookingRow | CoachRosterRow)[]>([])
const loading = ref(false)
const rosterError = ref('')
let request = 0
async function loadRoster() {
  const current = ++request
  const key = `${orgId.value}:${eventId.value}`
  loading.value = true
  rosterError.value = ''
  try {
    const result = (
      await $fetch<{ bookings: (EventBookingRow | CoachRosterRow)[] }>(
        `/api/organizations/${orgId.value}/events/${eventId.value}/bookings`,
      )
    ).bookings
    if (current === request && key === `${orgId.value}:${eventId.value}`) rows.value = result
  } catch (e) {
    if (current === request) rosterError.value = apiErrorMessage(e, 'Не удалось загрузить состав')
  } finally {
    if (current === request) loading.value = false
  }
}
onUnmounted(() => request++)
if (allowed.value) await loadRoster()
// право выяснилось позже запроса группы или событие сменилось
watch([allowed, eventId], ([ok]) => {
  if (ok) void loadRoster()
  else rows.value = []
})

const inRoster = computed(() =>
  rows.value.filter((b) =>
    ['confirmed', 'pending_payment', 'attended', 'no_show'].includes(b.status),
  ),
)
const back = computed(() =>
  isManager.value
    ? `/m/orgs/${orgId.value}/events/${eventId.value}/manage`
    : `/m/orgs/${orgId.value}/events/${eventId.value}`,
)
</script>

<template>
  <div class="min-h-screen pb-[calc(var(--player-dock-height,58px)+38px+var(--vt-safe-bottom))]">
    <VtMiniHeader
      :title="ev ? `Состав · ${ev.title}` : 'Состав'"
      :sub="ev ? `${formatDay(ev.startsAt, tz)}, ${formatTime(ev.startsAt, tz)}` : undefined"
      :back="back"
    />
    <main v-if="orgStatus === 'pending' || eventStatus === 'pending'" class="px-4 py-4">
      <SkeletonList :count="3" />
    </main>
    <main v-else-if="orgError || eventError" class="px-4 py-4">
      <ErrorState
        :message="apiErrorMessage(orgError ?? eventError, 'Не удалось загрузить событие')"
        @retry="refreshEvent"
      />
    </main>
    <main v-else-if="!ev || !allowed" class="px-4 py-4">
      <ErrorState message="Нужны права организатора или тренера этого события" />
    </main>
    <main v-else class="px-4 py-4">
      <PaymentClaimsPanel
        v-if="!rosterError"
        class="mb-4"
        :org-id="orgId"
        :rows="rows"
        :tz="tz"
        @resolved="loadRoster"
      />
      <ErrorState v-if="rosterError" :message="rosterError" @retry="loadRoster" />
      <SkeletonList v-else-if="loading && rows.length === 0" :count="3" />
      <AttendanceMarks
        v-else
        :org-id="orgId"
        :event-id="eventId"
        :starts-at="ev.startsAt"
        :event-status="ev.status"
        :rows="inRoster"
        :manager="isManager"
        :tz="tz"
        sticky
        @saved="loadRoster"
        @refresh="loadRoster"
      />
    </main>
  </div>
</template>

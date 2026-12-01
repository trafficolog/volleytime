<script setup lang="ts">
import type { CoachRosterRow, EventBookingRow } from '@volley-time/core'
import type { Event } from '@volley-time/db'
import { formatDay, formatTime } from '@volley-time/shared'
import { computed, onUnmounted, ref, watch } from 'vue'

import type { PlayerLevelView } from '~/utils/player-level'

definePageMeta({ layout: 'miniapp-org', middleware: ['auth'] })

/**
 * «Отметить пришедших» в Mini App (30.2.1, P-19, M-26): один экран для организатора и тренера
 * события. Организатор попадает сюда из «Управления» событием, тренер — из карточки события.
 * Состав берётся из GET …/bookings: у тренера без права на оплату строки приходят без денег, а
 * платежи и цены этот экран не запрашивает вообще. Оплата (30.2.3): счётчик «к оплате», «не оплачено»
 * или заявление «Я оплатил» (30.2.2) и «Принять» / «Подтвердить» приходят в тех же строках и только
 * тем, кто видит деньги события; у тренера без флага денег на экране нет, вместо них подсказка.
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
  myMember: { role: string; status: string; userId: number; canAcceptPayment?: boolean }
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

const { data: levelsData } = await useFetch<{ levels: PlayerLevelView[] }>('/api/levels', {
  key: 'levels',
  lazy: true,
})
// деньги видит тот, кому сервер их отдал: управляющий или тренер события с флагом (30.2.3)
const canAcceptPayment = computed(
  () => isManager.value || (isEventCoach.value && member.value?.canAcceptPayment === true),
)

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
const payRowId = ref<number | null>(null)
const payRow = computed(() => rows.value.find((r) => r.id === payRowId.value) ?? null)
const payNotice = ref('')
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
      <p
        v-if="isEventCoach && !isManager && !canAcceptPayment"
        class="vt-card mb-4 flex gap-3 p-3 text-[13px]"
        data-testid="roster-money-hint"
      >
        <VtIcon name="lock" :size="18" class="mt-0.5 shrink-0" />
        <span
          >Оплату принимает организатор. Чтобы принимать её на зале самому, попросите включить приём
          оплаты.</span
        >
      </p>
      <p v-if="payNotice" class="mb-3 text-sm text-vt-mute-2" role="status">{{ payNotice }}</p>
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
        :levels="levelsData?.levels ?? []"
        :money="canAcceptPayment"
        sticky
        @saved="loadRoster"
        @refresh="loadRoster"
        @pay="(row) => ((payRowId = row.id), (payNotice = ''))"
      />
      <RosterPaySheet
        v-if="canAcceptPayment"
        :org-id="orgId"
        :row="payRow"
        :tz="tz"
        @resolved="loadRoster"
        @close="payRowId = null"
        @notice="(m) => (payNotice = m)"
      />
    </main>
  </div>
</template>

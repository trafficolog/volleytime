import type { Ref } from 'vue'

import type { CoachEvent, MyMembership } from '~/utils/member-mode'

/**
 * Данные экранов режима «Веду» (30.1.3, M-25): членство в группе (доступ только у роли с режимом
 * «Веду») и тренировки, где пользователь тренер. Ответы без сумм.
 */
export async function useCoachEvents(orgId: Ref<number>) {
  const { data: membershipsData } = await useFetch<{ memberships: MyMembership[] }>(
    '/api/me/memberships',
    { key: 'me-memberships' },
  )
  const membership = computed(
    () => membershipsData.value?.memberships?.find((m) => m.organizationId === orgId.value) ?? null,
  )
  const isCoach = computed(() => !!membership.value?.modes.includes('coach'))
  const { data, error, status, refresh } = await useFetch<{ events: CoachEvent[] }>(
    () => `/api/me/coach/events?organizationId=${orgId.value}`,
    { key: () => `coach-events-${orgId.value}` },
  )
  const events = computed(() =>
    (data.value?.events ?? []).filter((e) => e.organizationId === orgId.value),
  )
  return { membership, isCoach, events, error, status, refresh }
}

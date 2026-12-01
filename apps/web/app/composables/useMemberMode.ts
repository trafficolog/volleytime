import type { Ref } from 'vue'

import { modeHome, resolveMode, type MemberMode, type MyMembership } from '~/utils/member-mode'

/** Режим по группам на эту сессию Mini App; читает плагин `member-mode` для `X-VT-Mode`. */
export const useMemberModeState = () =>
  useState<Record<string, MemberMode>>('vt-member-modes', () => ({}))

/**
 * Режим Mini App в группе (30.1.3, M-25). Первый вход — рабочий режим роли, дальше — последний
 * выбранный (на членстве, `lastMode`). Ссылка из бота с `?mode=play` открывает «Играю».
 * Режим записывается в состояние сразу, до запросов экранов группы, чтобы они ушли с заголовком.
 */
export async function useMemberMode(orgId: Ref<number>) {
  const route = useRoute()
  const state = useMemberModeState()
  const { data } = await useFetch<{ memberships: MyMembership[] }>('/api/me/memberships', {
    key: 'me-memberships',
  })
  const membership = computed(
    () => data.value?.memberships?.find((m) => m.organizationId === orgId.value) ?? null,
  )
  const mode = computed(() =>
    resolveMode(membership.value, { session: state.value[String(orgId.value)] }),
  )

  function remember(next: MemberMode) {
    const id = String(orgId.value)
    state.value = { ...state.value, [id]: next }
    if (membership.value?.modes.includes(next) && membership.value.lastMode !== next) {
      // последний режим на группу; без ответа выбор остаётся на эту сессию
      $fetch(`/api/me/memberships/${orgId.value}`, {
        method: 'PATCH',
        body: { lastMode: next },
      }).catch(() => undefined)
    }
  }

  function sync() {
    if (!membership.value) return
    const requested = route.query?.mode
    const next = resolveMode(membership.value, {
      requested,
      session: state.value[String(orgId.value)],
    })
    if (requested === next) remember(next)
    else if (state.value[String(orgId.value)] !== next) {
      state.value = { ...state.value, [String(orgId.value)]: next }
    }
  }
  sync()
  watch([orgId, membership, () => route.query?.mode], sync)

  /** Сменить режим: группа та же, экран — стартовый для режима, данные перечитываются. */
  async function setMode(next: MemberMode) {
    if (next === mode.value || !membership.value?.modes.includes(next)) return
    remember(next)
    await navigateTo(modeHome(`/m/orgs/${orgId.value}`, next))
    await refreshNuxtData()
  }

  return { membership, mode, setMode }
}

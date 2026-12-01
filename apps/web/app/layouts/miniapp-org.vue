<script setup lang="ts">
import type { TabItem } from '~/components/vt/TabBar.vue'
import { coachTabItems, modeBarLabel, modeOptions, type MemberMode } from '~/utils/member-mode'
import {
  browserStorage,
  COLLECTIONS_TAB_SEEN_KEY,
  isTabUnseen,
  markTabSeen,
} from '~/utils/new-tab-dot'
import { organizerMenuLinks, organizerTabItems } from '~/utils/organizer-miniapp'
import { CALENDAR_PAGE_READY, playerTabs } from '~/utils/player-navigation'
import { subscriptionUiState, type SubscriptionBalance } from '~/utils/subscription-availability'

/** Layout экранов группы: контент + таб-бар по роли (Task 8.8.12). */
useHead({ htmlAttrs: { class: 'vt-miniapp-page' } })
const route = useRoute()
const orgId = computed(() => Number(route.params.orgId))
const menuOpen = ref(false)
const menuDialogId = 'organizer-menu-dialog'
// режим «Играю · Управляю · Веду» (30.1.3, M-25) — до запросов группы: «Играю» шлёт X-VT-Mode
const { membership, mode, setMode } = await useMemberMode(orgId)
const modeBar = computed(() =>
  membership.value && modeOptions(membership.value).length
    ? { label: modeBarLabel(membership.value), options: modeOptions(membership.value) }
    : null,
)
const coachMode = computed(() => mode.value === 'coach')
const {
  data,
  error: orgError,
  refresh: refreshOrg,
} = await useFetch<{
  organization: { id: number; status: string; subscriptionsEnabled: boolean }
  capabilities?: { collections?: boolean }
  myMember: { role: string; status: string }
}>(() => `/api/organizations/${orgId.value}`, { key: () => `org-nav-${orgId.value}` })
const { data: balanceData, refresh: refreshBalances } = await useFetch<{
  subscriptions: SubscriptionBalance[]
}>(() => `/api/organizations/${orgId.value}/subscriptions/my`, {
  key: () => `org-nav-balances-${orgId.value}`,
})
// Личные функции игрока (23.1.1): флаг `cal` скрывает вкладку «Календарь». Ключ общий, экран
// «Что показывать» после сохранения обновляет его через refreshNuxtData('me-features'). Без ответа
// функция считается включённой (по умолчанию включено всё).
const { data: featuresData, refresh: refreshFeatures } = await useFetch<{
  features: { cal: boolean }
}>('/api/me/features', { key: 'me-features' })
const calendarOn = computed(() => featuresData.value?.features?.cal !== false)
watch(
  () => route.fullPath,
  () => {
    void refreshOrg()
    void refreshBalances()
    void refreshFeatures()
  },
)
watch(orgId, () => {
  menuOpen.value = false
})
const currentOrg = computed(
  () =>
    Number.isSafeInteger(orgId.value) &&
    orgId.value > 0 &&
    !orgError.value &&
    data.value?.organization?.id === orgId.value,
)
const availability = computed(() =>
  subscriptionUiState(
    !currentOrg.value ? null : data.value!.organization.subscriptionsEnabled,
    orgId.value,
    balanceData.value?.subscriptions ?? [],
  ),
)
const isManager = computed(() => {
  if (!currentOrg.value || data.value?.organization.status !== 'active') return false
  const m = data.value?.myMember
  return !!m && m.status === 'active' && ['owner', 'organizer'].includes(m.role)
})
const isActiveMember = computed(
  () =>
    currentOrg.value &&
    data.value?.organization.status === 'active' &&
    data.value.myMember?.status === 'active',
)
const base = computed(() => `/m/orgs/${orgId.value}`)
const menuLinks = computed(() =>
  currentOrg.value
    ? organizerMenuLinks(
        base.value,
        data.value?.myMember,
        data.value?.organization.subscriptionsEnabled === true,
      )
    : [],
)
// Точка новой вкладки «Сборы» (21.1.6, 21.1.5): горит, пока вкладку не открывали на этом устройстве.
const collectionsUnseen = ref(false)
const inCollections = computed(() => route.path.startsWith(`${base.value}/collections`))
function syncCollectionsDot() {
  const storage = browserStorage()
  if (inCollections.value) markTabSeen(COLLECTIONS_TAB_SEEN_KEY, storage)
  collectionsUnseen.value = isTabUnseen(COLLECTIONS_TAB_SEEN_KEY, storage)
}
onMounted(syncCollectionsDot)
watch(() => route.path, syncCollectionsDot)
// «Сборы» скрыты при выключенном флаге, если в группе нет сборов (решение владельца 2026-11-05);
// организатору при выключенном флаге вкладка нужна, пока есть что разбирать (обещания, закрытие).
// Флаг уже в ответе группы; запрос сборов делается только при выключенном флаге (лимит 1).
const flagOn = computed(() => data.value?.capabilities?.collections === true)
const flagOff = computed(() => currentOrg.value && data.value?.capabilities?.collections === false)
const groupHasCollections = ref(false)
let collectionsCheck = 0
async function checkGroupCollections() {
  const mine = ++collectionsCheck
  groupHasCollections.value = false
  if (!flagOff.value) return
  try {
    const result = await $fetch<{ collections: unknown[] }>(
      `/api/organizations/${orgId.value}/collections?limit=1`,
    )
    if (mine === collectionsCheck) groupHasCollections.value = result.collections.length > 0
  } catch {
    // без ответа вкладка остаётся скрытой
  }
}
onMounted(checkGroupCollections)
watch([orgId, flagOff], checkGroupCollections)
const showCollections = computed(() => flagOn.value || groupHasCollections.value)
// «Состав» тренера — экран отметки ближайшей его тренировки (30.2.1); без тренировок — пустой экран
const coachRosterTo = ref<string | null>(null)
let coachRosterLoad = 0
async function loadCoachRoster() {
  const mine = ++coachRosterLoad
  coachRosterTo.value = null
  if (!coachMode.value) return
  try {
    const { events } = await $fetch<{ events: { id: number }[] }>(
      `/api/me/coach/events?organizationId=${orgId.value}`,
    )
    if (mine === coachRosterLoad && events[0]) {
      coachRosterTo.value = `${base.value}/events/${events[0].id}/roster`
    }
  } catch {
    // без ответа вкладка ведёт на экран «Состав» тренера
  }
}
onMounted(loadCoachRoster)
watch([orgId, coachMode], loadCoachRoster)
// «Веду» открывается на «Сегодня» тренера; вне «Веду» экраны тренера уводят на главную группы
watch(
  [coachMode, () => route.path, base],
  ([coach, path, home]) => {
    if (coach && path === home) void navigateTo(`${home}/coach`, { replace: true })
    else if (!coach && path.startsWith(`${home}/coach`)) void navigateTo(home, { replace: true })
  },
  { immediate: true },
)
function onModeChange(next: string) {
  void setMode(next as MemberMode)
}
const tabs = computed<TabItem[]>(() =>
  !isActiveMember.value
    ? []
    : coachMode.value
      ? coachTabItems(base.value, coachRosterTo.value)
      : isManager.value
        ? organizerTabItems(base.value, {
            collections: showCollections.value,
            collectionsDot: collectionsUnseen.value,
          })
        : playerTabs(base.value, availability.value, {
            calendar: CALENDAR_PAGE_READY && calendarOn.value,
            collections: showCollections.value,
            collectionsDot: collectionsUnseen.value,
          }),
)
function onTabAction(id: 'menu') {
  if (id === 'menu' && isManager.value) menuOpen.value = true
}

// The dock can grow with text zoom; measure it instead of assuming 58 px.
const shell = useTemplateRef<HTMLElement>('shell')
const dockHeight = ref(58)
let dockObserver: ResizeObserver | undefined
onMounted(() => {
  dockObserver = new ResizeObserver(([entry]) => {
    if (entry) dockHeight.value = entry.target.getBoundingClientRect().height
  })
  void nextTick(() => {
    const dock = shell.value?.querySelector('.vt-tabbar')
    if (dock) dockObserver?.observe(dock)
  })
})
watch(tabs, async () => {
  await nextTick()
  dockObserver?.disconnect()
  const dock = shell.value?.querySelector('.vt-tabbar')
  if (dock) dockObserver?.observe(dock)
})
onUnmounted(() => dockObserver?.disconnect())
</script>

<template>
  <div
    ref="shell"
    class="miniapp-org-shell min-h-screen bg-vt-paper text-vt-ink"
    :class="!isManager ? 'vt-player' : undefined"
    :style="{
      '--player-dock-height': `${dockHeight}px`,
      paddingBottom: `calc(${dockHeight}px + 28px + var(--vt-safe-bottom))`,
    }"
  >
    <OfflineBanner />
    <MemberModeBar
      v-if="modeBar"
      :label="modeBar.label"
      :options="modeBar.options"
      :mode="mode"
      @change="onModeChange"
    />
    <!-- смена режима пересоздаёт экран: его данные читаются заново уже в новом режиме -->
    <div :key="`${orgId}-${mode}`" class="contents">
      <slot />
    </div>
    <VtTabBar
      v-if="tabs.length"
      :items="tabs"
      :action-expanded="menuOpen"
      :action-controls="menuDialogId"
      @action="onTabAction"
    />
    <VtSheet v-if="currentOrg && isManager" :id="menuDialogId" v-model="menuOpen" title="Меню">
      <nav aria-label="Меню организатора" class="grid gap-1">
        <NuxtLink
          v-for="link in menuLinks"
          :key="link.to"
          :to="link.to"
          class="flex min-h-11 items-center rounded-xl px-3 text-sm font-medium hover:bg-vt-stroke/40 focus-visible:outline-2"
          @click="menuOpen = false"
        >
          {{ link.label }}
        </NuxtLink>
      </nav>
    </VtSheet>
  </div>
</template>

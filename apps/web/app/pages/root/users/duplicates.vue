<script setup lang="ts">
import type { UserMergeSummary, UserMergesList } from '@volley-time/shared'
import { computed, ref, watch } from 'vue'

import EmptyState from '~/components/EmptyState.vue'
import ErrorState from '~/components/ErrorState.vue'
import UserDuplicatePairs from '~/components/root/UserDuplicatePairs.vue'
import UserMergeUndoDialog from '~/components/root/UserMergeUndoDialog.vue'
import SkeletonList from '~/components/SkeletonList.vue'
import { apiErrorStatus } from '~/utils/api-error'
import { mergeMovedLines, mergeStatus, mergeTimeText } from '~/utils/root-user-merges'

/**
 * Root Admin → Пользователи → «Возможные дубли» (30.4.4, R-11): все пары-кандидаты и история
 * склеек с отменой. Только Owner и Admin (`usersManage`): пока роль грузится или не пришла,
 * ничего не показывается и не запрашивается; доступ решает сервер.
 */
definePageMeta({ layout: 'root', middleware: ['root'] })
useHead({ title: 'Возможные дубли — Root Admin' })

const MERGES = '/api/platform/users/merges'

const { data: me, error: meError } = usePlatformStaffMe()
const { can } = usePlatformCan()
const toast = useToast()

const allowed = computed(() => can('usersManage'))
// роль пришла, и её политика не открывает раздел — или сервер ответил 403
const serverForbidden = ref(false)
const forbidden = computed(
  () => serverForbidden.value || (!!me.value && !meError.value && !allowed.value),
)

const merges = ref<UserMergeSummary[] | null>(null)
const mergesFailed = ref(false)
const now = ref(new Date())
const pairsList = ref<{ reload: () => Promise<void> } | null>(null)

async function loadMerges() {
  mergesFailed.value = false
  try {
    merges.value = (await $fetch<UserMergesList>(MERGES)).items
    now.value = new Date()
  } catch (e) {
    mergesFailed.value = true
    const status = apiErrorStatus(e)
    if (status === 403) serverForbidden.value = true
    if (status === 401) await navigateTo('/auth/login')
  }
}

watch(
  allowed,
  (ok) => {
    if (ok && !serverForbidden.value) void loadMerges()
  },
  { immediate: true },
)

function onStale() {
  void pairsList.value?.reload()
  void loadMerges()
}

// «Отменить»
const undoMerge = ref<UserMergeSummary | null>(null)
const undoOpen = ref(false)
function askUndo(summary: UserMergeSummary) {
  undoMerge.value = summary
  undoOpen.value = true
}
function onUndone() {
  toast.show('Склейка отменена · записано в журнал')
  onStale()
}

const rows = computed(() =>
  (merges.value ?? []).map((m) => ({
    merge: m,
    status: mergeStatus(m, now.value),
    moved: mergeMovedLines(m.moved),
    when: mergeTimeText(m.createdAt),
  })),
)
</script>

<template>
  <div class="vt-root-orgs vt-merge">
    <header class="vt-root-overview__heading vt-root-orgs__head">
      <div>
        <h1 tabindex="-1">Возможные дубли</h1>
        <p class="text-vt-mute-2">Один человек вошёл через Telegram и через email</p>
      </div>
      <NuxtLink to="/root/users" class="vt-btn vt-btn--ghost vt-btn--sm">
        <VtIcon name="chevron-l" :size="14" /> Все пользователи
      </NuxtLink>
    </header>

    <EmptyState
      v-if="forbidden"
      data-testid="merge-forbidden"
      icon="users"
      title="Склейка дублей доступна Owner и Admin"
      description="Остальным ролям платформы раздел закрыт"
    />

    <template v-else-if="allowed">
      <section class="vt-card vt-merge__card" aria-labelledby="merge-pairs-title">
        <h2 id="merge-pairs-title" class="vt-merge__title">Пары-кандидаты</h2>
        <UserDuplicatePairs
          ref="pairsList"
          @merged="loadMerges()"
          @stale="loadMerges()"
          @forbidden="serverForbidden = true"
        />
      </section>

      <section class="vt-card vt-merge__card" aria-labelledby="merge-history-title">
        <h2 id="merge-history-title" class="vt-merge__title">История склеек</h2>
        <SkeletonList v-if="!merges && !mergesFailed" :count="2" />
        <ErrorState
          v-else-if="mergesFailed"
          message="Не удалось загрузить историю склеек"
          @retry="loadMerges()"
        />
        <EmptyState
          v-else-if="!rows.length"
          data-testid="merges-empty"
          icon="clock"
          title="Склеек пока не было"
          description="Отменить склейку можно в течение 7 дней"
        />
        <ul v-else class="vt-merge__history">
          <li
            v-for="row in rows"
            :key="row.merge.id"
            class="vt-merge__item"
            :data-merge="row.merge.id"
          >
            <div class="vt-merge__body">
              <p class="vt-merge__name">
                {{ row.merge.secondary.name || 'Без имени' }}
                <VtIcon name="arrow-r" :size="12" />
                {{ row.merge.primary.name || 'Без имени' }}
              </p>
              <p class="vt-merge__meta">
                {{ row.when
                }}<template v-if="row.merge.author"> · {{ row.merge.author.name }}</template>
              </p>
              <p class="vt-merge__meta">Перенесено: {{ row.moved.join(' · ') }}</p>
            </div>
            <div class="vt-merge__side">
              <span class="vt-chip" :data-status="row.status.kind">{{ row.status.text }}</span>
              <button
                v-if="row.merge.canUndo"
                type="button"
                class="vt-btn vt-btn--ghost vt-btn--sm"
                data-testid="undo-open"
                @click="askUndo(row.merge)"
              >
                Отменить
              </button>
            </div>
          </li>
        </ul>
      </section>
    </template>

    <UserMergeUndoDialog
      v-if="undoMerge"
      v-model="undoOpen"
      :merge="undoMerge"
      @done="onUndone"
      @stale="onStale"
    />
  </div>
</template>

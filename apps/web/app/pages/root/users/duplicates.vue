<script setup lang="ts">
import type {
  UserDuplicatePair,
  UserDuplicatesList,
  UserMergeSummary,
  UserMergesList,
} from '@volley-time/shared'
import { computed, ref, watch } from 'vue'

import EmptyState from '~/components/EmptyState.vue'
import ErrorState from '~/components/ErrorState.vue'
import SkeletonList from '~/components/SkeletonList.vue'
import UserMergeDialog from '~/components/root/UserMergeDialog.vue'
import UserMergeUndoDialog from '~/components/root/UserMergeUndoDialog.vue'
import { apiErrorStatus } from '~/utils/api-error'
import {
  accountMeta,
  accountTitle,
  mergeErrorView,
  mergeMovedLines,
  mergeStatus,
  mergeTimeText,
  pairReasonText,
} from '~/utils/root-user-merges'

/**
 * Root Admin → Пользователи → «Возможные дубли» (30.4.4, R-11): пары-кандидаты, «Объединить»,
 * «Разные люди» и история склеек с отменой. Только Owner и Admin (`usersManage`): пока роль
 * грузится или не пришла, ничего не показывается и не запрашивается; доступ решает сервер.
 */
definePageMeta({ layout: 'root', middleware: ['root'] })
useHead({ title: 'Возможные дубли — Root Admin' })

const DUPLICATES = '/api/platform/users/duplicates'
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

const pairs = ref<UserDuplicatePair[] | null>(null)
const pairsFailed = ref(false)
const merges = ref<UserMergeSummary[] | null>(null)
const mergesFailed = ref(false)
const now = ref(new Date())

async function guard(e: unknown): Promise<void> {
  const status = apiErrorStatus(e)
  if (status === 403) serverForbidden.value = true
  if (status === 401) await navigateTo('/auth/login')
}

async function loadPairs() {
  pairsFailed.value = false
  try {
    pairs.value = (await $fetch<UserDuplicatesList>(DUPLICATES)).pairs
  } catch (e) {
    pairsFailed.value = true
    await guard(e)
  }
}
async function loadMerges() {
  mergesFailed.value = false
  try {
    merges.value = (await $fetch<UserMergesList>(MERGES)).items
    now.value = new Date()
  } catch (e) {
    mergesFailed.value = true
    await guard(e)
  }
}

watch(
  allowed,
  (ok) => {
    if (!ok || serverForbidden.value) return
    void loadPairs()
    void loadMerges()
  },
  { immediate: true },
)

const pairKey = (pair: UserDuplicatePair) => pair.accounts.map((a) => a.id).join('-')

// «Разные люди»
const dismissing = ref<string | null>(null)
const dismissFailure = ref('')
async function dismiss(pair: UserDuplicatePair) {
  if (dismissing.value) return
  dismissing.value = pairKey(pair)
  dismissFailure.value = ''
  try {
    await $fetch('/api/platform/users/duplicates/dismiss', {
      method: 'POST',
      body: { userIds: pair.accounts.map((a) => a.id) },
    })
    pairs.value = (pairs.value ?? []).filter((p) => pairKey(p) !== pairKey(pair))
  } catch (e) {
    const view = mergeErrorView(e, 'Не удалось скрыть пару. Попробуйте ещё раз')
    dismissFailure.value = view.message
    if (view.stale) void loadPairs()
    await guard(e)
  } finally {
    dismissing.value = null
  }
}

// «Объединить»
const mergePair = ref<UserDuplicatePair | null>(null)
const mergeOpen = ref(false)
function askMerge(pair: UserDuplicatePair) {
  mergePair.value = pair
  mergeOpen.value = true
}
function onMerged() {
  // обе записи больше не кандидаты: убираем и другие пары с ними
  const gone = new Set((mergePair.value?.accounts ?? []).map((a) => a.id))
  pairs.value = (pairs.value ?? []).filter((p) => !p.accounts.some((a) => gone.has(a.id)))
  toast.show('Учётные записи объединены · записано в журнал')
  void loadMerges()
}
function onStale() {
  void loadPairs()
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
  void loadPairs()
  void loadMerges()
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
        <p v-if="dismissFailure" class="vt-mod-error" role="alert">{{ dismissFailure }}</p>

        <SkeletonList v-if="!pairs && !pairsFailed" :count="2" />
        <div v-else-if="pairsFailed" data-testid="duplicates-error">
          <ErrorState message="Не удалось загрузить дубли" @retry="loadPairs()" />
        </div>
        <EmptyState
          v-else-if="!pairs?.length"
          data-testid="pairs-empty"
          icon="users"
          title="Дублей не найдено"
          description="Подсказки строятся по имени и телефону: запись с Telegram и запись с email"
        />
        <ul v-else class="vt-merge__pairs">
          <li
            v-for="pair in pairs"
            :key="pairKey(pair)"
            class="vt-merge__pair"
            :data-pair="pairKey(pair)"
          >
            <template v-for="(account, i) in pair.accounts" :key="account.id">
              <div class="vt-merge__account">
                <p class="vt-merge__name">
                  {{ accountTitle(account).name }}
                  <span class="vt-mono vt-merge__contact">{{ accountTitle(account).contact }}</span>
                </p>
                <p class="vt-merge__meta">{{ accountMeta(account) }}</p>
              </div>
              <VtIcon v-if="i === 0" name="arrow-r" :size="14" class="vt-merge__arrow" />
            </template>
            <p class="vt-merge__why" data-testid="pair-reason">
              {{ pairReasonText(pair.reasons) }}
            </p>
            <div class="vt-merge__actions">
              <button
                type="button"
                class="vt-btn vt-btn--ghost vt-btn--sm"
                data-testid="pair-dismiss"
                :disabled="dismissing !== null"
                @click="dismiss(pair)"
              >
                Разные люди
              </button>
              <button
                type="button"
                class="vt-btn vt-btn--primary vt-btn--sm"
                data-testid="pair-merge"
                @click="askMerge(pair)"
              >
                Объединить
              </button>
            </div>
          </li>
        </ul>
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

    <UserMergeDialog
      v-if="mergePair"
      v-model="mergeOpen"
      :pair="mergePair"
      @done="onMerged"
      @stale="onStale"
    />
    <UserMergeUndoDialog
      v-if="undoMerge"
      v-model="undoOpen"
      :merge="undoMerge"
      @done="onUndone"
      @stale="onStale"
    />
  </div>
</template>

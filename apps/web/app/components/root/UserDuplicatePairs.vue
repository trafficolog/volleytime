<script setup lang="ts">
import type { UserDuplicatePair, UserDuplicatesList, UserMergeSummary } from '@volley-time/shared'
import { computed, onMounted, ref } from 'vue'

import EmptyState from '~/components/EmptyState.vue'
import ErrorState from '~/components/ErrorState.vue'
import UserMergeDialog from '~/components/root/UserMergeDialog.vue'
import SkeletonList from '~/components/SkeletonList.vue'
import { apiErrorStatus } from '~/utils/api-error'
import { accountMeta, accountTitle, mergeErrorView, pairReasonText } from '~/utils/root-user-merges'

/**
 * Пары-кандидаты на склейку (30.4.4, R-11): «Объединить» и «Разные люди». Показывать только Owner
 * и Admin (`usersManage`); доступ решает сервер. `compact` — карточка над списком пользователей
 * (как в макете 4b): скрыта, пока пар нет, и показывает первые пары.
 */
const props = defineProps<{ compact?: boolean }>()
const emit = defineEmits<{ merged: [summary: UserMergeSummary]; stale: []; forbidden: [] }>()

const COMPACT_LIMIT = 3
const DUPLICATES = '/api/platform/users/duplicates'
const toast = useToast()

const pairs = ref<UserDuplicatePair[] | null>(null)
const failed = ref(false)
const shown = computed(() =>
  props.compact ? (pairs.value ?? []).slice(0, COMPACT_LIMIT) : (pairs.value ?? []),
)

async function guard(e: unknown): Promise<void> {
  const status = apiErrorStatus(e)
  if (status === 403) emit('forbidden')
  if (status === 401) await navigateTo('/auth/login')
}

async function load() {
  failed.value = false
  try {
    pairs.value = (await $fetch<UserDuplicatesList>(DUPLICATES)).pairs
  } catch (e) {
    failed.value = true
    await guard(e)
  }
}
onMounted(() => void load())
defineExpose({ reload: load })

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
    if (view.stale) void load()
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
function onMerged(summary: UserMergeSummary) {
  // обе записи больше не кандидаты: убираем и другие пары с ними
  const gone = new Set((mergePair.value?.accounts ?? []).map((a) => a.id))
  pairs.value = (pairs.value ?? []).filter((p) => !p.accounts.some((a) => gone.has(a.id)))
  toast.show('Учётные записи объединены · записано в журнал')
  emit('merged', summary)
}
function onStale() {
  void load()
  emit('stale')
}
</script>

<template>
  <section
    v-if="!compact || shown.length"
    :class="compact ? 'vt-card vt-merge__card' : undefined"
    :data-testid="compact ? 'duplicates-card' : undefined"
  >
    <header v-if="compact" class="vt-merge__head">
      <h2 class="vt-merge__title">Возможные дубли</h2>
      <span class="vt-merge__sub">Один человек вошёл через Telegram и через email</span>
    </header>
    <p v-if="dismissFailure" class="vt-mod-error" role="alert">{{ dismissFailure }}</p>

    <SkeletonList v-if="!pairs && !failed" :count="2" />
    <div v-else-if="failed" data-testid="duplicates-error">
      <ErrorState message="Не удалось загрузить дубли" @retry="load()" />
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
        v-for="pair in shown"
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
        <p class="vt-merge__why" data-testid="pair-reason">{{ pairReasonText(pair.reasons) }}</p>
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
    <p v-if="compact && (pairs?.length ?? 0) > COMPACT_LIMIT" class="vt-merge__more">
      <NuxtLink to="/root/users/duplicates" class="vt-merge__link" data-testid="duplicates-all">
        Все пары ({{ pairs?.length }})
      </NuxtLink>
    </p>
  </section>

  <UserMergeDialog
    v-if="mergePair"
    v-model="mergeOpen"
    :pair="mergePair"
    @done="onMerged"
    @stale="onStale"
  />
</template>

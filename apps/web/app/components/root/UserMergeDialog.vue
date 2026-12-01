<script setup lang="ts">
import {
  USER_MERGE_UNDO_DAYS,
  type UserDuplicatePair,
  type UserMergeSummary,
} from '@volley-time/shared'
import { computed, ref, watch } from 'vue'

import VtDialog from '~/components/vt/Dialog.vue'
import { accountMeta, accountTitle, mergeErrorView } from '~/utils/root-user-merges'

/**
 * «Объединить» (30.4.4, R-11): выбор основной записи (по умолчанию старшая), сводка того, что
 * перенесётся, и понятные причины, если сервер склейку запретил. Отказ остаётся в окне.
 */
const open = defineModel<boolean>({ default: false })
const props = defineProps<{ pair: UserDuplicatePair }>()
const emit = defineEmits<{ done: [summary: UserMergeSummary]; stale: [] }>()

const primaryId = ref(props.pair.accounts[0].id)
const busy = ref(false)
const message = ref('')
const conflicts = ref<string[]>([])
watch(
  [open, () => props.pair],
  ([isOpen]) => {
    if (!isOpen) return
    primaryId.value = props.pair.accounts[0].id
    message.value = ''
    conflicts.value = []
  },
  { immediate: true },
)

const primary = computed(
  () => props.pair.accounts.find((a) => a.id === primaryId.value) ?? props.pair.accounts[0],
)
const secondary = computed(
  () => props.pair.accounts.find((a) => a.id !== primary.value.id) ?? props.pair.accounts[1],
)
const title = computed(() => `Объединить в «${accountTitle(primary.value).name}»?`)

async function confirm() {
  if (busy.value) return
  busy.value = true
  message.value = ''
  conflicts.value = []
  try {
    const summary = await $fetch<UserMergeSummary>('/api/platform/users/merge', {
      method: 'POST',
      body: { primaryUserId: primary.value.id, secondaryUserId: secondary.value.id },
    })
    emit('done', summary)
    open.value = false
  } catch (e) {
    const view = mergeErrorView(e, 'Не удалось объединить. Попробуйте ещё раз')
    message.value = view.message
    conflicts.value = view.conflicts
    if (view.stale) emit('stale')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <VtDialog
    v-model="open"
    :title="title"
    sub="Вторая учётная запись склеится с основной и перестанет быть отдельным человеком."
    :busy="busy"
  >
    <fieldset class="vt-mod-fieldset">
      <legend class="vt-label">Основная запись (остаётся)</legend>
      <label
        v-for="(account, i) in pair.accounts"
        :key="account.id"
        class="vt-mod-reason"
        :data-selected="primaryId === account.id"
      >
        <input v-model="primaryId" type="radio" name="merge-primary" :value="account.id" />
        <span>
          <span class="vt-mod-reason__title">
            {{ accountTitle(account).name }}
            <span class="vt-mono vt-merge__contact">{{ accountTitle(account).contact }}</span>
          </span>
          <span class="vt-mod-reason__hint">
            {{ accountMeta(account) }}<template v-if="i === 0"> · старшая запись</template>
          </span>
        </span>
      </label>
    </fieldset>

    <ul class="vt-merge__effects" data-testid="merge-effects">
      <li>
        Записи, платежи, абонементы и членства второй записи перейдут к основной; суммы и статусы
        платежей не меняются.
      </li>
      <li>
        В общих группах останется одно членство со старшей ролью; владение группами второй записи
        перейдёт к основной.
      </li>
      <li>Оба способа входа останутся рабочими: Telegram и email соберутся в одной записи.</li>
      <li>Сессии второй записи закроются, войти ею отдельно будет нельзя.</li>
      <li>
        Склейку можно отменить в течение {{ USER_MERGE_UNDO_DAYS }} дней. Она записывается в журнал.
      </li>
    </ul>

    <div v-if="message" class="vt-mod-error" role="alert">
      <p class="vt-merge__fail">{{ message }}</p>
      <ul v-if="conflicts.length" class="vt-merge__conflicts" data-testid="merge-conflicts">
        <li v-for="text in conflicts" :key="text">{{ text }}</li>
      </ul>
    </div>

    <template #footer>
      <button
        type="button"
        class="vt-btn vt-btn--ghost vt-btn--sm"
        :disabled="busy"
        @click="open = false"
      >
        Отмена
      </button>
      <button
        type="button"
        class="vt-btn vt-btn--primary vt-btn--sm"
        data-testid="merge-confirm"
        :disabled="busy"
        @click="confirm"
      >
        Объединить
      </button>
    </template>
  </VtDialog>
</template>

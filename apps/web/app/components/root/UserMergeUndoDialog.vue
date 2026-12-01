<script setup lang="ts">
import type { UserMergeSummary } from '@volley-time/shared'
import { computed, ref, watch } from 'vue'

import VtDialog from '~/components/vt/Dialog.vue'
import { mergeErrorView, mergeMovedLines } from '~/utils/root-user-merges'

/**
 * «Отменить» склейку (30.4.4, R-11): подтверждение, что именно вернётся, и понятный отказ
 * (более поздняя склейка основной записи, изменения после склейки, срок вышел).
 */
const open = defineModel<boolean>({ default: false })
const props = defineProps<{ merge: UserMergeSummary }>()
const emit = defineEmits<{ done: [summary: UserMergeSummary]; stale: [] }>()

const busy = ref(false)
const message = ref('')
const conflicts = ref<string[]>([])
watch(open, (isOpen) => {
  if (!isOpen) return
  message.value = ''
  conflicts.value = []
})

const moved = computed(() => mergeMovedLines(props.merge.moved))

async function confirm() {
  if (busy.value) return
  busy.value = true
  message.value = ''
  conflicts.value = []
  try {
    const summary = await $fetch<UserMergeSummary>(
      `/api/platform/users/merges/${props.merge.id}/undo`,
      { method: 'POST' },
    )
    emit('done', summary)
    open.value = false
  } catch (e) {
    const view = mergeErrorView(e, 'Не удалось отменить склейку. Попробуйте ещё раз')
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
    :title="`Отменить склейку «${merge.secondary.name}» с «${merge.primary.name}»?`"
    sub="Вернётся ровно то, что перенесла склейка. Всё новое, что появилось после неё, останется у основной записи."
    :busy="busy"
  >
    <p class="vt-cap">Вернётся второй записи</p>
    <ul class="vt-merge__effects">
      <li v-for="line in moved" :key="line">{{ line }}</li>
      <li>Способы входа второй записи: она снова сможет входить сама.</li>
    </ul>
    <p class="vt-merge__note">Все сессии основной записи закроются: войти придётся заново.</p>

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
        Не отменять
      </button>
      <button
        type="button"
        class="vt-btn vt-btn--ink vt-btn--sm"
        data-testid="undo-confirm"
        :disabled="busy"
        @click="confirm"
      >
        Отменить склейку
      </button>
    </template>
  </VtDialog>
</template>

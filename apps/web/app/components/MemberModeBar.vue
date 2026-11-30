<script setup lang="ts">
import { computed, ref } from 'vue'

/**
 * Полоса режима под статус-баром (30.1.3, M-25): слева группа и роль, справа сегмент режимов
 * «Играю · Управляю» / «Играю · Веду» и кнопка «?» → «Помощь и поддержка».
 */
const props = defineProps<{
  label: string
  options: { value: string; label: string }[]
  mode: string
}>()
const emit = defineEmits<{ change: [mode: string] }>()
const helpOpen = ref(false)
const model = computed({
  get: () => props.mode,
  set: (value: string) => {
    if (value !== props.mode) emit('change', value)
  },
})
</script>

<template>
  <div class="vt-modebar">
    <p class="vt-modebar__label">{{ label }}</p>
    <VtSegment v-model="model" :options="options" label="Режим" class="vt-modebar__seg" />
    <button
      type="button"
      class="vt-modebar__help"
      aria-label="Помощь и поддержка"
      aria-haspopup="dialog"
      @click="helpOpen = true"
    >
      ?
    </button>
    <VtSheet v-model="helpOpen" title="Помощь и поддержка">
      <dl class="grid gap-3 text-sm">
        <div>
          <dt class="font-semibold">Играю</dt>
          <dd class="text-vt-mute-2">Записывайтесь и платите как обычный игрок группы.</dd>
        </div>
        <div v-if="options.some((o) => o.value === 'manage')">
          <dt class="font-semibold">Управляю</dt>
          <dd class="text-vt-mute-2">События, игроки, касса и сборы группы.</dd>
        </div>
        <div v-if="options.some((o) => o.value === 'coach')">
          <dt class="font-semibold">Веду</dt>
          <dd class="text-vt-mute-2">Ваши тренировки, состав и отметка пришедших.</dd>
        </div>
      </dl>
    </VtSheet>
  </div>
</template>

<style scoped>
.vt-modebar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: calc(8px + var(--vt-safe-top)) 16px 4px;
}
.vt-modebar__label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 13px;
  color: var(--vt-mute-2);
}
.vt-modebar__seg {
  flex: 0 0 auto;
}
.vt-modebar__help {
  flex: 0 0 auto;
  width: 44px;
  height: 44px;
  border-radius: 9999px;
  font-weight: 700;
  background: var(--vt-ctl);
}
.vt-modebar__help:focus-visible {
  outline: 2px solid var(--vt-focus);
  outline-offset: 2px;
}
</style>

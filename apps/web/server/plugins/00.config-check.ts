import { runConfigCheck } from '../utils/config-check'

/** Fail-fast конфигурации при старте: логика и описание — в `utils/config-check.ts`. */
export default defineNitroPlugin(() => {
  runConfigCheck(useRuntimeConfig() as never)
})

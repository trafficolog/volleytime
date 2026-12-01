import { readSupportStorageConfig } from '@volley-time/core'

/**
 * Хранилище вложений поддержки (29.1.3): при старте — одна строка о состоянии. Неполные настройки
 * не роняют приложение: вложения выключены (`POST /api/support/uploads` — 503), обращения
 * работают. В журнал — только имена недостающих ключей, без значений.
 */
export default defineNitroPlugin(() => {
  const { config, missing } = readSupportStorageConfig(process.env)
  if (missing.length > 0)
    console.error(
      `[support] attachments disabled: incomplete storage settings, missing ${missing.join(', ')}`,
    )
  else if (!config && process.env.NODE_ENV === 'production')
    console.warn('[support] attachments disabled: SUPPORT_S3_* is not configured')
})

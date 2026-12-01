import { presignUrl } from './sigv4'

/**
 * Хранилище вложений поддержки (29.1.3): приватный S3-совместимый бакет, отдельный от бэкапного.
 * Адрес объекта — path-style `{endpoint}/{bucket}/{key}`. Настройки — секреты деплоя
 * `SUPPORT_S3_*`; неполный набор выключает вложения, приложение работает без них.
 */
export interface SupportStorageConfig {
  endpoint: string
  region: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
}

/** Операции с объектами; в тестах подменяется (`setSupportStorage`). */
export interface SupportObjectStorage {
  /** PUT-ссылка: тип и размер входят в подпись; `headers` клиент отправляет как есть. */
  presignPut(
    key: string,
    opts: { contentType: string; size: number; expiresIn: number },
  ): { url: string; headers: Record<string, string> }
  /** GET-ссылка для скачивания: `Content-Disposition: attachment` и проверенный тип. */
  presignGet(
    key: string,
    opts: { contentType: string; filename: string; expiresIn: number },
  ): string
  /** Размер объекта; `null` — объекта нет. */
  head(key: string): Promise<{ size: number } | null>
  /** Первые `bytes` байт объекта; `null` — объекта нет. */
  readStart(key: string, bytes: number): Promise<Uint8Array | null>
  /** Удалить объект; отсутствующий объект — не ошибка. */
  remove(key: string): Promise<void>
}

const KEYS = {
  endpoint: 'SUPPORT_S3_ENDPOINT',
  region: 'SUPPORT_S3_REGION',
  bucket: 'SUPPORT_S3_BUCKET',
  accessKeyId: 'SUPPORT_S3_ACCESS_KEY_ID',
  secretAccessKey: 'SUPPORT_S3_SECRET_ACCESS_KEY',
} as const

/** Служебные запросы сервера к бакету: подпись на минуту, ответ ждём не дольше 10 секунд. */
const SERVER_URL_TTL = 60
const SERVER_TIMEOUT_MS = 10_000

/**
 * Настройки из окружения. Полный набор — `config`; ни одного ключа — вложения выключены без
 * предупреждения; часть ключей — `missing` с именами (значения не возвращаются и не логируются).
 */
export function readSupportStorageConfig(env: Record<string, string | undefined>): {
  config: SupportStorageConfig | null
  missing: string[]
} {
  const values = Object.fromEntries(
    Object.entries(KEYS).map(([field, key]) => [field, env[key]?.trim() ?? '']),
  ) as Record<keyof typeof KEYS, string>
  const missing = Object.entries(KEYS)
    .filter(([field]) => values[field as keyof typeof KEYS] === '')
    .map(([, key]) => key)
  if (missing.length === Object.keys(KEYS).length) return { config: null, missing: [] }
  if (missing.length > 0) return { config: null, missing }
  if (!/^https?:\/\/[^/\s]+\/?$/.test(values.endpoint))
    return { config: null, missing: [KEYS.endpoint] }
  return { config: { ...values, endpoint: values.endpoint.replace(/\/$/, '') }, missing: [] }
}

export function createS3SupportStorage(config: SupportStorageConfig): SupportObjectStorage {
  const objectUrl = (key: string) =>
    `${config.endpoint}/${config.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`
  const sign = (
    method: 'GET' | 'PUT' | 'HEAD' | 'DELETE',
    key: string,
    expiresIn: number,
    extra: { headers?: Record<string, string>; query?: Record<string, string> } = {},
  ) =>
    presignUrl({
      method,
      url: objectUrl(key),
      region: config.region,
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      now: new Date(),
      expiresIn,
      ...extra,
    })
  const call = async (
    method: 'GET' | 'HEAD' | 'DELETE',
    key: string,
    headers: Record<string, string> = {},
  ) => {
    const res = await fetch(sign(method, key, SERVER_URL_TTL), {
      method,
      headers,
      signal: AbortSignal.timeout(SERVER_TIMEOUT_MS),
    })
    // код ответа без адреса: в ссылке подпись, в журнал она не попадает
    if (res.status === 404 || res.status === 403) return null
    if (!res.ok) throw new Error(`support storage ${method} failed: HTTP ${res.status}`)
    return res
  }
  return {
    presignPut(key, { contentType, size, expiresIn }) {
      const headers = { 'Content-Type': contentType }
      return {
        url: sign('PUT', key, expiresIn, {
          headers: { ...headers, 'Content-Length': String(size) },
        }),
        headers,
      }
    },
    presignGet(key, { contentType, filename, expiresIn }) {
      return sign('GET', key, expiresIn, {
        query: {
          'response-content-disposition': `attachment; filename="${filename}"`,
          'response-content-type': contentType,
          'response-cache-control': 'private, no-store',
        },
      })
    },
    async head(key) {
      const res = await call('HEAD', key)
      if (!res) return null
      return { size: Number(res.headers.get('content-length') ?? -1) }
    },
    async readStart(key, bytes) {
      const res = await call('GET', key, { Range: `bytes=0-${bytes - 1}` })
      if (!res) return null
      return new Uint8Array(await res.arrayBuffer()).subarray(0, bytes)
    },
    async remove(key) {
      await call('DELETE', key)
    },
  }
}

let override: SupportObjectStorage | null | undefined
let fromEnv: { storage: SupportObjectStorage | null } | undefined

/**
 * Подменить хранилище: объект — использовать его, `null` — вложения выключены, `undefined` —
 * вернуться к настройкам окружения.
 */
export function setSupportStorage(storage: SupportObjectStorage | null | undefined): void {
  override = storage
  fromEnv = undefined
}

/** Действующее хранилище или `null`, если вложения не настроены. */
export function getSupportStorage(): SupportObjectStorage | null {
  if (override !== undefined) return override
  if (!fromEnv) {
    const { config } = readSupportStorageConfig(process.env)
    fromEnv = { storage: config ? createS3SupportStorage(config) : null }
  }
  return fromEnv.storage
}

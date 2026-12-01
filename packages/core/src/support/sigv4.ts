import { createHash, createHmac } from 'node:crypto'

/**
 * Подписанные ссылки AWS Signature Version 4 (29.1.3, решение владельца 2026-12-01): только
 * `node:crypto`, без SDK. Подпись в query (`X-Amz-*`), тело не подписывается (`UNSIGNED-PAYLOAD`).
 * Заголовки из `headers` входят в подпись: клиент обязан отправить их с теми же значениями.
 */
export interface PresignInput {
  method: 'GET' | 'PUT' | 'HEAD' | 'DELETE'
  /** Полный адрес объекта: схема, хост (с портом) и путь. */
  url: string
  region: string
  accessKeyId: string
  secretAccessKey: string
  now: Date
  expiresIn: number
  headers?: Record<string, string>
  /** Дополнительные параметры запроса, входят в подпись (`response-content-disposition` и т.п.). */
  query?: Record<string, string>
  service?: string
}

const sha256Hex = (data: string) => createHash('sha256').update(data, 'utf8').digest('hex')
const hmac = (key: Buffer | string, data: string) =>
  createHmac('sha256', key).update(data, 'utf8').digest()

/** RFC 3986: всё, кроме unreserved, кодируется `%XX` в верхнем регистре. */
function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

export function deriveSigningKey(
  secretAccessKey: string,
  date: string,
  region: string,
  service: string,
): Buffer {
  const kDate = hmac(`AWS4${secretAccessKey}`, date)
  const kRegion = hmac(kDate, region)
  const kService = hmac(kRegion, service)
  return hmac(kService, 'aws4_request')
}

function amzDate(now: Date): string {
  return now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '')
}

export function presignUrl(input: PresignInput): string {
  const service = input.service ?? 's3'
  const target = new URL(input.url)
  const stamp = amzDate(input.now)
  const date = stamp.slice(0, 8)
  const scope = `${date}/${input.region}/${service}/aws4_request`

  const headers = new Map<string, string>([['host', target.host]])
  for (const [name, value] of Object.entries(input.headers ?? {}))
    headers.set(name.toLowerCase(), value.trim().replace(/\s+/g, ' '))
  const names = [...headers.keys()].sort()
  const signedHeaders = names.join(';')

  const params: [string, string][] = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${input.accessKeyId}/${scope}`],
    ['X-Amz-Date', stamp],
    ['X-Amz-Expires', String(input.expiresIn)],
    ['X-Amz-SignedHeaders', signedHeaders],
    ...Object.entries(input.query ?? {}),
  ]
  const canonicalQuery = params
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')
  // путь объекта: каждый сегмент кодируется один раз (S3 не нормализует путь)
  const canonicalPath = target.pathname
    .split('/')
    .map((segment) => encodeRfc3986(decodeURIComponent(segment)))
    .join('/')

  const canonicalRequest = [
    input.method,
    canonicalPath,
    canonicalQuery,
    names.map((n) => `${n}:${headers.get(n)}\n`).join(''),
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n')
  const stringToSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256Hex(canonicalRequest)].join('\n')
  const signature = createHmac(
    'sha256',
    deriveSigningKey(input.secretAccessKey, date, input.region, service),
  )
    .update(stringToSign, 'utf8')
    .digest('hex')
  return `${target.origin}${canonicalPath}?${canonicalQuery}&X-Amz-Signature=${signature}`
}

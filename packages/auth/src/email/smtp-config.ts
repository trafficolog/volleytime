/**
 * Конфигурация SMTP из переменных окружения (D-35): хост, порт, режим TLS, логин, пароль,
 * адрес и имя отправителя, Reply-To. Ошибки называют переменные, но не их значения.
 */
export type SmtpTlsMode = 'implicit' | 'starttls' | 'none'

export interface SmtpConfig {
  host: string
  port: number
  tls: SmtpTlsMode
  user?: string
  password?: string
  fromAddress: string
  fromName?: string
  replyTo?: string
}

type Env = Record<string, string | undefined>

export class EmailConfigError extends Error {
  readonly variables: string[]

  constructor(variables: string[], detail: string) {
    super(`${detail}: ${variables.join(', ')}`)
    this.name = 'EmailConfigError'
    this.variables = variables
  }
}

const ADDRESS_PART = /^[^\s@<>"',;()\0]+$/

/**
 * Адрес From/Reply-To без вложенных и перекрывающихся квантификаторов (линейное время): длина
 * ≤ 254, ровно одна «@», части без пробелов, управляющих символов и < > " ' , ; ( ), домен
 * ≤ 253 с точкой не в начале и не в конце. Копия в packages/core/src/platform/smtp-status.ts.
 */
function isAddress(address: string): boolean {
  if (address.length > 254) return false
  const at = address.indexOf('@')
  if (at < 1 || address.indexOf('@', at + 1) !== -1) return false
  const local = address.slice(0, at)
  const domain = address.slice(at + 1)
  if (local.length > 64 || domain.length > 253) return false
  if (!ADDRESS_PART.test(local) || !ADDRESS_PART.test(domain)) return false
  const dot = domain.indexOf('.', 1)
  return dot !== -1 && dot < domain.length - 1
}
const CONTROL = /[\r\n\0]/

// Порядок — как в списке переменных, чтобы сообщение читалось предсказуемо.
const ORDER = [
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_TLS',
  'SMTP_USER',
  'SMTP_PASSWORD',
  'SMTP_FROM_ADDRESS',
  'SMTP_FROM_NAME',
  'SMTP_REPLY_TO',
]

const value = (env: Env, key: string): string => env[key]?.trim() ?? ''

export function smtpConfigFromEnv(env: Env = process.env): SmtpConfig {
  const production = env.NODE_ENV === 'production'
  const missing: string[] = []
  const invalid: string[] = []

  const host = value(env, 'SMTP_HOST')
  if (!host) missing.push('SMTP_HOST')
  else if (/\s/.test(host)) invalid.push('SMTP_HOST')

  const portRaw = value(env, 'SMTP_PORT')
  const port = /^\d{1,5}$/.test(portRaw) ? Number(portRaw) : NaN
  if (!portRaw) missing.push('SMTP_PORT')
  else if (!(port >= 1 && port <= 65535)) invalid.push('SMTP_PORT')

  const tls = value(env, 'SMTP_TLS')
  if (!tls) missing.push('SMTP_TLS')
  else if (tls === 'none' ? production : tls !== 'implicit' && tls !== 'starttls') {
    invalid.push('SMTP_TLS')
  }

  const user = value(env, 'SMTP_USER')
  const password = env.SMTP_PASSWORD ?? ''
  if (production || user || password) {
    if (!user) missing.push('SMTP_USER')
    if (!password) missing.push('SMTP_PASSWORD')
  }

  const fromAddress = value(env, 'SMTP_FROM_ADDRESS')
  if (!fromAddress) missing.push('SMTP_FROM_ADDRESS')
  else if (!isAddress(fromAddress)) invalid.push('SMTP_FROM_ADDRESS')

  const fromName = value(env, 'SMTP_FROM_NAME')
  if (CONTROL.test(env.SMTP_FROM_NAME ?? '')) invalid.push('SMTP_FROM_NAME')

  const replyTo = value(env, 'SMTP_REPLY_TO')
  if (replyTo && !isAddress(replyTo)) invalid.push('SMTP_REPLY_TO')

  const byOrder = (names: string[]) => ORDER.filter((name) => names.includes(name))
  if (missing.length > 0) throw new EmailConfigError(byOrder(missing), 'Missing SMTP settings')
  if (invalid.length > 0) throw new EmailConfigError(byOrder(invalid), 'Invalid SMTP settings')

  return {
    host,
    port,
    tls: tls as SmtpTlsMode,
    ...(user ? { user, password } : {}),
    fromAddress,
    ...(fromName ? { fromName } : {}),
    ...(replyTo ? { replyTo } : {}),
  }
}

/** Статус «SMTP подключён»: драйвер smtp и полная валидная конфигурация. */
export function isSmtpConfigured(env: Env = process.env): boolean {
  if (value(env, 'EMAIL_DRIVER') !== 'smtp') return false
  try {
    smtpConfigFromEnv(env)
    return true
  } catch {
    return false
  }
}

export interface EmailConfigCheck {
  errors: string[]
  warnings: string[]
}

/**
 * Проверка почтовой конфигурации при старте: в production нет драйвера по умолчанию,
 * memory запрещён, настройки smtp должны быть полными. Значения секретов не попадают в текст.
 */
export function checkEmailConfig(env: Env = process.env): EmailConfigCheck {
  const production = env.NODE_ENV === 'production'
  const errors: string[] = []
  const warnings: string[] = []
  const driver = value(env, 'EMAIL_DRIVER')

  if (!driver) {
    if (production) errors.push('EMAIL_DRIVER is required in production (use smtp)')
    return { errors, warnings }
  }
  switch (driver) {
    case 'console':
      if (production) {
        warnings.push(
          'EMAIL_DRIVER=console in production: emails are not sent (login codes are not delivered), use EMAIL_DRIVER=smtp',
        )
      }
      break
    case 'memory':
      if (production) errors.push('EMAIL_DRIVER=memory is not allowed in production')
      break
    case 'smtp':
      try {
        smtpConfigFromEnv(env)
      } catch (e) {
        if (!(e instanceof EmailConfigError)) throw e
        errors.push(e.message)
      }
      break
    default:
      errors.push(`Unknown EMAIL_DRIVER: ${driver}`)
  }
  return { errors, warnings }
}

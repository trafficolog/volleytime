/**
 * Статус «SMTP подключён» (D-35): EMAIL_DRIVER=smtp и полная валидная конфигурация.
 * Правила совпадают с `smtpConfigFromEnv` в packages/auth/src/email/smtp-config.ts (core не
 * зависит от auth); совпадение проверяет packages/auth/src/email/smtp-status.test.ts.
 * Значения секретов не читаются дальше проверки на непустоту.
 */
type Env = Record<string, string | undefined>

const ADDRESS_PART = /^[^\s@<>"',;()\0]+$/

/**
 * Адрес From/Reply-To без вложенных и перекрывающихся квантификаторов (линейное время): длина
 * ≤ 254, ровно одна «@», части без пробелов, управляющих символов и < > " ' , ; ( ), домен
 * ≤ 253 с точкой не в начале и не в конце. Копия в packages/auth/src/email/smtp-config.ts.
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
const text = (env: Env, key: string): string => env[key]?.trim() ?? ''

export function isSmtpConfigured(env: Env): boolean {
  if (text(env, 'EMAIL_DRIVER') !== 'smtp') return false

  const host = text(env, 'SMTP_HOST')
  if (!host || /\s/.test(host)) return false

  const port = text(env, 'SMTP_PORT')
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) return false

  const tls = text(env, 'SMTP_TLS')
  const production = env.NODE_ENV === 'production'
  if (!(tls === 'implicit' || tls === 'starttls' || (tls === 'none' && !production))) return false

  const user = text(env, 'SMTP_USER')
  const password = env.SMTP_PASSWORD ?? ''
  if ((production || user || password) && (!user || !password)) return false

  if (!isAddress(text(env, 'SMTP_FROM_ADDRESS'))) return false
  if (/[\r\n\0]/.test(env.SMTP_FROM_NAME ?? '')) return false
  const replyTo = text(env, 'SMTP_REPLY_TO')
  return !replyTo || isAddress(replyTo)
}

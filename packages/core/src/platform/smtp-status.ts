/**
 * Статус «SMTP подключён» (D-35): EMAIL_DRIVER=smtp и полная валидная конфигурация.
 * Правила совпадают с `smtpConfigFromEnv` в packages/auth/src/email/smtp-config.ts (core не
 * зависит от auth); совпадение проверяет packages/auth/src/email/smtp-status.test.ts.
 * Значения секретов не читаются дальше проверки на непустоту.
 */
type Env = Record<string, string | undefined>

const ADDRESS = /^[^\s@<>"',;()]+@[^\s@<>"',;()]+\.[^\s@<>"',;()]+$/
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

  if (!ADDRESS.test(text(env, 'SMTP_FROM_ADDRESS'))) return false
  if (/[\r\n\0]/.test(env.SMTP_FROM_NAME ?? '')) return false
  const replyTo = text(env, 'SMTP_REPLY_TO')
  return !replyTo || ADDRESS.test(replyTo)
}

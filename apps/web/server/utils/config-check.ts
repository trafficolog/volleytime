import {
  TelegramConfigError,
  checkEmailConfig,
  telegramAuthSettingsFromEnv,
} from '@volley-time/auth'

import { resolveServerConfig } from './config'

type Env = Record<string, string | undefined>
interface Logger {
  warn: (message: string) => void
  error: (message: string) => void
}

/**
 * Fail-fast конфигурации (Task 3.9.2): в production процесс не стартует без обязательных
 * переменных. В dev — предупреждение. Значения секретов не логируются.
 * Настройки Telegram-входа (срок жизни initData, флаг Login Widget, 19.3.1) проверяются так же:
 * неверное значение в production останавливает старт, в сообщении только имя переменной.
 * Почта (29.1.4, D-35): в production нужен EMAIL_DRIVER, настройки smtp проверяются так же.
 * Вынесено из плагина `00.config-check.ts`, чтобы проверка тестировалась напрямую.
 */
export function runConfigCheck(
  runtime: Parameters<typeof resolveServerConfig>[0],
  env: Env = process.env,
  log: Logger = console,
): void {
  const { missing, isProduction } = resolveServerConfig(runtime, env)
  const fail = (message: string): void => {
    if (isProduction) {
      log.error(message)
      throw new Error(message)
    }
    log.warn(message)
  }
  if (missing.length > 0) {
    const message = `[config] missing required env: ${missing.join(', ')}`
    if (isProduction) {
      log.error(message)
      throw new Error(message)
    }
    log.warn(`${message} (dev: using defaults where possible)`)
  }
  try {
    telegramAuthSettingsFromEnv(env)
  } catch (e) {
    if (!(e instanceof TelegramConfigError)) throw e
    fail(`[config] invalid Telegram auth settings: ${e.message}`)
  }
  const email = checkEmailConfig(env)
  for (const warning of email.warnings) log.warn(`[config] ${warning}`)
  if (email.errors.length > 0) fail(`[config] invalid email settings: ${email.errors.join('; ')}`)
}

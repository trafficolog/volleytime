import { consoleEmailDriver } from './console-driver'
import { memoryEmailDriver } from './memory-driver'
import { EmailConfigError, smtpConfigFromEnv } from './smtp-config'
import { createSmtpEmailDriver } from './smtp-driver'
import type { EmailDriver } from './types'

export type { EmailDriver, EmailMessage, EmailDeliveryErrorCode } from './types'
export { EmailDeliveryError } from './types'
export { sentEmails } from './memory-driver'
export {
  checkEmailConfig,
  EmailConfigError,
  isSmtpConfigured,
  smtpConfigFromEnv,
  type EmailConfigCheck,
  type SmtpConfig,
} from './smtp-config'

type Env = Record<string, string | undefined>

let smtpDriver: { key: string; driver: EmailDriver } | undefined

function smtpDriverFromEnv(env: Env): EmailDriver {
  const config = smtpConfigFromEnv(env)
  const key = JSON.stringify(config)
  if (smtpDriver?.key !== key) smtpDriver = { key, driver: createSmtpEmailDriver(config) }
  return smtpDriver.driver
}

export function getEmailDriver(env: Env = process.env): EmailDriver {
  const driver = env.EMAIL_DRIVER?.trim()
  if (!driver) {
    // В production молчаливого console нет: код входа не должен попасть в лог.
    if (env.NODE_ENV === 'production') {
      throw new EmailConfigError(['EMAIL_DRIVER'], 'Missing email driver setting')
    }
    return consoleEmailDriver
  }
  switch (driver) {
    case 'console':
      return consoleEmailDriver
    case 'memory':
      return memoryEmailDriver
    case 'smtp':
      return smtpDriverFromEnv(env)
    default:
      throw new Error(`Unknown EMAIL_DRIVER: ${driver}`)
  }
}

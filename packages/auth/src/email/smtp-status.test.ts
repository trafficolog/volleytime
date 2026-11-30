import { buildReadonlyStatus } from '@volley-time/core'
import { describe, expect, it } from 'vitest'

import { isSmtpConfigured } from './smtp-config'

/**
 * Статус «SMTP подключён» в настройках платформы считает core, драйвер — auth; пакеты не
 * зависят друг от друга, поэтому правила продублированы и сверяются здесь по матрице.
 */
const complete = {
  NODE_ENV: 'production',
  EMAIL_DRIVER: 'smtp',
  SMTP_HOST: 'mail.example.test',
  SMTP_PORT: '587',
  SMTP_TLS: 'starttls',
  SMTP_USER: 'no-reply@example.test',
  SMTP_PASSWORD: 'pw',
  SMTP_FROM_ADDRESS: 'no-reply@example.test',
}

const cases: Record<string, Record<string, string | undefined>> = {
  complete,
  console: { ...complete, EMAIL_DRIVER: 'console' },
  noDriver: { ...complete, EMAIL_DRIVER: undefined },
  noHost: { ...complete, SMTP_HOST: '' },
  badPort: { ...complete, SMTP_PORT: '99999' },
  floatPort: { ...complete, SMTP_PORT: '25.5' },
  badTls: { ...complete, SMTP_TLS: 'ssl' },
  tlsNoneProd: { ...complete, SMTP_TLS: 'none' },
  tlsNoneDev: { ...complete, NODE_ENV: 'development', SMTP_TLS: 'none' },
  noUserProd: { ...complete, SMTP_USER: undefined, SMTP_PASSWORD: undefined },
  noUserDev: {
    ...complete,
    NODE_ENV: 'development',
    SMTP_USER: undefined,
    SMTP_PASSWORD: undefined,
  },
  halfCredentials: { ...complete, SMTP_PASSWORD: '' },
  badFrom: { ...complete, SMTP_FROM_ADDRESS: 'nope' },
  badReplyTo: { ...complete, SMTP_REPLY_TO: 'nope' },
  goodReplyTo: { ...complete, SMTP_REPLY_TO: 'help@example.test' },
  paddedDriver: { ...complete, EMAIL_DRIVER: ' smtp ' },
  crlfFrom: { ...complete, SMTP_FROM_ADDRESS: 'a@b.test\r\nBcc: x@y.test' },
  nulFrom: { ...complete, SMTP_FROM_ADDRESS: 'a\0@b.test' },
  noDotDomain: { ...complete, SMTP_FROM_ADDRESS: 'a@localhost' },
  twoAt: { ...complete, SMTP_FROM_ADDRESS: 'a@b@c.test' },
  leadingDotDomain: { ...complete, SMTP_FROM_ADDRESS: 'a@.test' },
  trailingDotDomain: { ...complete, SMTP_FROM_ADDRESS: 'a@test.' },
  minimalDomain: { ...complete, SMTP_FROM_ADDRESS: 'a@b.c' },
  tooLong: { ...complete, SMTP_FROM_ADDRESS: `${'a'.repeat(250)}@b.test` },
  redosFrom: { ...complete, SMTP_FROM_ADDRESS: '!@!.' + '!.'.repeat(50000) },
  redosReplyTo: { ...complete, SMTP_REPLY_TO: '!@!.' + '!.'.repeat(50000) },
}

describe('platform settings smtp status matches the driver configuration check', () => {
  it.each(Object.entries(cases))('%s', (_name, env) => {
    expect(buildReadonlyStatus(env).integrations.smtp).toBe(isSmtpConfigured(env))
  })
})

describe('address check is linear on adversarial input (ReDoS)', () => {
  const hostile = '!@!.' + '!.'.repeat(50000)
  const run = (env: Record<string, string | undefined>) => {
    const started = performance.now()
    const result = [isSmtpConfigured(env), buildReadonlyStatus(env).integrations.smtp]
    return { result, ms: performance.now() - started }
  }

  it('rejects a hostile From address quickly in both implementations', () => {
    const { result, ms } = run({ ...complete, SMTP_FROM_ADDRESS: hostile })
    expect(result).toEqual([false, false])
    expect(ms).toBeLessThan(100)
  })

  it('rejects a hostile Reply-To address quickly in both implementations', () => {
    const { result, ms } = run({ ...complete, SMTP_REPLY_TO: hostile })
    expect(result).toEqual([false, false])
    expect(ms).toBeLessThan(100)
  })
})

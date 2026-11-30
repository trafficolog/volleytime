import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { consoleEmailDriver } from './console-driver'
import { EmailConfigError } from './smtp-config'

import { getEmailDriver } from './index'

const KEYS = [
  'NODE_ENV',
  'EMAIL_DRIVER',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_TLS',
  'SMTP_USER',
  'SMTP_PASSWORD',
  'SMTP_FROM_ADDRESS',
  'SMTP_FROM_NAME',
  'SMTP_REPLY_TO',
] as const

describe('getEmailDriver: smtp and production rules', () => {
  const saved: Record<string, string | undefined> = {}
  beforeEach(() => {
    for (const key of KEYS) saved[key] = process.env[key]
    for (const key of KEYS) {
      if (key !== 'NODE_ENV') delete process.env[key]
    }
  })
  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  })

  const completeSmtp = () => {
    Object.assign(process.env, {
      EMAIL_DRIVER: 'smtp',
      SMTP_HOST: 'mail.example.test',
      SMTP_PORT: '587',
      SMTP_TLS: 'starttls',
      SMTP_USER: 'no-reply@example.test',
      SMTP_PASSWORD: 'pw',
      SMTP_FROM_ADDRESS: 'no-reply@example.test',
    })
  }

  it('returns a smtp driver for EMAIL_DRIVER=smtp with complete settings', () => {
    completeSmtp()
    const driver = getEmailDriver()
    expect(driver).not.toBe(consoleEmailDriver)
    expect(typeof driver.send).toBe('function')
  })

  it('throws EmailConfigError naming the variable for incomplete smtp settings', () => {
    completeSmtp()
    delete process.env.SMTP_HOST
    expect(() => getEmailDriver()).toThrow(EmailConfigError)
    expect(() => getEmailDriver()).toThrow(/SMTP_HOST/)
  })

  it('refuses to default to console in production', () => {
    process.env.NODE_ENV = 'production'
    expect(() => getEmailDriver()).toThrow(/EMAIL_DRIVER/)
  })

  it('keeps an explicit console driver in production', () => {
    process.env.NODE_ENV = 'production'
    process.env.EMAIL_DRIVER = 'console'
    expect(getEmailDriver()).toBe(consoleEmailDriver)
  })

  it('no longer knows the unisender driver', () => {
    process.env.EMAIL_DRIVER = 'unisender'
    expect(() => getEmailDriver()).toThrow(/Unknown EMAIL_DRIVER/)
  })
})

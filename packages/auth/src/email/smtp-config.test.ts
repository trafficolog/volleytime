import { describe, expect, it } from 'vitest'

import {
  checkEmailConfig,
  EmailConfigError,
  isSmtpConfigured,
  smtpConfigFromEnv,
} from './smtp-config'

const PASSWORD = 'S3cret-pass-value'

const prodEnv = (extra: Record<string, string | undefined> = {}) => ({
  NODE_ENV: 'production',
  EMAIL_DRIVER: 'smtp',
  SMTP_HOST: 'mail.example.test',
  SMTP_PORT: '465',
  SMTP_TLS: 'implicit',
  SMTP_USER: 'no-reply@example.test',
  SMTP_PASSWORD: PASSWORD,
  SMTP_FROM_ADDRESS: 'no-reply@example.test',
  SMTP_FROM_NAME: 'Volley Time',
  ...extra,
})

describe('smtpConfigFromEnv', () => {
  it('parses a complete production configuration', () => {
    expect(smtpConfigFromEnv(prodEnv({ SMTP_REPLY_TO: 'help@example.test' }))).toEqual({
      host: 'mail.example.test',
      port: 465,
      tls: 'implicit',
      user: 'no-reply@example.test',
      password: PASSWORD,
      fromAddress: 'no-reply@example.test',
      fromName: 'Volley Time',
      replyTo: 'help@example.test',
    })
  })

  it('accepts starttls on 587 and trims values', () => {
    const config = smtpConfigFromEnv(
      prodEnv({ SMTP_PORT: ' 587 ', SMTP_TLS: ' starttls ', SMTP_HOST: ' mail.example.test ' }),
    )
    expect(config).toMatchObject({ host: 'mail.example.test', port: 587, tls: 'starttls' })
  })

  it('names every missing variable in production, never their values', () => {
    const env = prodEnv({ SMTP_HOST: '', SMTP_USER: undefined, SMTP_FROM_ADDRESS: ' ' })
    let error: unknown
    try {
      smtpConfigFromEnv(env)
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(EmailConfigError)
    const { variables, message } = error as EmailConfigError
    expect(variables).toEqual(['SMTP_HOST', 'SMTP_USER', 'SMTP_FROM_ADDRESS'])
    expect(message).toContain('SMTP_HOST')
    expect(message).not.toContain(PASSWORD)
  })

  it.each([
    ['SMTP_PORT', 'abc'],
    ['SMTP_PORT', '0'],
    ['SMTP_PORT', '70000'],
    ['SMTP_TLS', 'ssl'],
    ['SMTP_FROM_ADDRESS', 'not-an-address'],
    ['SMTP_FROM_ADDRESS', 'a@b.test\r\nBcc: x@y.test'],
    ['SMTP_FROM_ADDRESS', 'a@b.test\0'],
    ['SMTP_FROM_ADDRESS', '!@!.' + '!.'.repeat(50000)],
    ['SMTP_REPLY_TO', '!@!.' + '!.'.repeat(50000)],
    ['SMTP_FROM_NAME', 'Name\r\nBcc: x@y.test'],
    ['SMTP_REPLY_TO', 'bad'],
    ['SMTP_HOST', 'mail example'],
  ])('rejects invalid %s=%j', (key, value) => {
    expect(() => smtpConfigFromEnv(prodEnv({ [key]: value }))).toThrow(
      expect.objectContaining({ variables: [key] }),
    )
  })

  it('forbids tls=none and missing credentials in production', () => {
    expect(() => smtpConfigFromEnv(prodEnv({ SMTP_TLS: 'none' }))).toThrow(
      expect.objectContaining({ variables: ['SMTP_TLS'] }),
    )
    expect(() => smtpConfigFromEnv(prodEnv({ SMTP_PASSWORD: '' }))).toThrow(
      expect.objectContaining({ variables: ['SMTP_PASSWORD'] }),
    )
  })

  it('allows tls=none and no credentials outside production, but not half credentials', () => {
    const dev = {
      NODE_ENV: 'development',
      EMAIL_DRIVER: 'smtp',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: '1025',
      SMTP_TLS: 'none',
      SMTP_FROM_ADDRESS: 'dev@example.test',
    }
    expect(smtpConfigFromEnv(dev)).toMatchObject({ tls: 'none' })
    expect(smtpConfigFromEnv(dev).user).toBeUndefined()
    expect(() => smtpConfigFromEnv({ ...dev, SMTP_USER: 'u' })).toThrow(
      expect.objectContaining({ variables: ['SMTP_PASSWORD'] }),
    )
  })
})

describe('isSmtpConfigured', () => {
  it('is true only for EMAIL_DRIVER=smtp with a valid configuration', () => {
    expect(isSmtpConfigured(prodEnv())).toBe(true)
    expect(isSmtpConfigured(prodEnv({ EMAIL_DRIVER: 'console' }))).toBe(false)
    expect(isSmtpConfigured(prodEnv({ SMTP_HOST: '' }))).toBe(false)
    expect(isSmtpConfigured(prodEnv({ SMTP_PORT: 'x' }))).toBe(false)
    expect(isSmtpConfigured({})).toBe(false)
  })
})

describe('checkEmailConfig', () => {
  it('passes a valid smtp configuration', () => {
    expect(checkEmailConfig(prodEnv())).toEqual({ errors: [], warnings: [] })
  })

  it('requires EMAIL_DRIVER in production', () => {
    const { errors } = checkEmailConfig(prodEnv({ EMAIL_DRIVER: undefined }))
    expect(errors).toEqual([expect.stringContaining('EMAIL_DRIVER')])
  })

  it('rejects the memory driver in production', () => {
    expect(checkEmailConfig(prodEnv({ EMAIL_DRIVER: 'memory' })).errors).toHaveLength(1)
  })

  it('warns about the console driver in production', () => {
    const result = checkEmailConfig(prodEnv({ EMAIL_DRIVER: 'console' }))
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([expect.stringContaining('console')])
  })

  it('reports incomplete smtp settings without values', () => {
    const { errors } = checkEmailConfig(prodEnv({ SMTP_HOST: '' }))
    expect(errors.join()).toContain('SMTP_HOST')
    expect(errors.join()).not.toContain(PASSWORD)
  })

  it('rejects unknown drivers everywhere, including unisender', () => {
    for (const driver of ['unisender', 'sendgrid']) {
      expect(checkEmailConfig({ EMAIL_DRIVER: driver }).errors).toEqual([
        expect.stringContaining('Unknown EMAIL_DRIVER'),
      ])
    }
  })

  it('defaults to console outside production', () => {
    expect(checkEmailConfig({ NODE_ENV: 'development' })).toEqual({ errors: [], warnings: [] })
  })
})

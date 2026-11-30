import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { consoleEmailDriver } from './console-driver'

import { getEmailDriver } from './index'

describe('getEmailDriver', () => {
  const orig = process.env.EMAIL_DRIVER
  afterEach(() => {
    process.env.EMAIL_DRIVER = orig
  })

  it('defaults to console driver when EMAIL_DRIVER unset', () => {
    delete process.env.EMAIL_DRIVER
    expect(getEmailDriver()).toBe(consoleEmailDriver)
  })

  it('returns console driver for EMAIL_DRIVER=console', () => {
    process.env.EMAIL_DRIVER = 'console'
    expect(getEmailDriver()).toBe(consoleEmailDriver)
  })

  it('throws for unknown driver', () => {
    process.env.EMAIL_DRIVER = 'sendgrid'
    expect(() => getEmailDriver()).toThrow(/Unknown EMAIL_DRIVER/)
  })
})

describe('consoleEmailDriver', () => {
  let logSpy: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(() => {
    logSpy.mockRestore()
  })

  it('logs message to console (to, subject, text)', async () => {
    await consoleEmailDriver.send({ to: 'a@test.by', subject: 'Код', text: 'Ваш код: 1234' })
    const output = logSpy.mock.calls.map((c: unknown[]) => c.join(' ')).join('\n')
    expect(output).toContain('a@test.by')
    expect(output).toContain('Код')
    expect(output).toContain('1234')
  })
})

describe('consoleEmailDriver in production (29.1.4, D-35)', () => {
  let logSpy: ReturnType<typeof vi.spyOn>
  let infoSpy: ReturnType<typeof vi.spyOn>
  let warnSpy: ReturnType<typeof vi.spyOn>
  const saved = process.env.NODE_ENV
  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    logSpy.mockRestore()
    infoSpy.mockRestore()
    warnSpy.mockRestore()
    vi.stubEnv('NODE_ENV', saved ?? 'test')
    vi.unstubAllEnvs()
  })

  const output = () =>
    [...logSpy.mock.calls, ...infoSpy.mock.calls, ...warnSpy.mock.calls]
      .map((c: unknown[]) => c.join(' '))
      .join('\n')

  it('logs only a masked line: no OTP, subject, body or full address', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    await consoleEmailDriver.send({
      to: 'john.doe@example.test',
      subject: 'Секретная тема',
      text: 'Ваш код: 481516 и ссылка https://x.test/t/abc',
    })
    const out = output()
    expect(out).toContain('email to j***@example.test (не отправлено: SMTP не настроен)')
    expect(out).not.toContain('481516')
    expect(out).not.toContain('Секретная тема')
    expect(out).not.toContain('https://x.test')
    expect(out).not.toContain('john.doe')
  })

  it('masks an address without a domain part safely', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    await consoleEmailDriver.send({ to: 'garbage', subject: 's', text: 'code 999000' })
    const out = output()
    expect(out).not.toContain('garbage')
    expect(out).not.toContain('999000')
  })

  it('outside production keeps the dev log with body', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    await consoleEmailDriver.send({ to: 'a@test.by', subject: 'Код', text: 'Ваш код: 1234' })
    expect(output()).toContain('1234')
  })
})

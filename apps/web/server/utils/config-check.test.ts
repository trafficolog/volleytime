import { describe, expect, it, vi } from 'vitest'

import { runConfigCheck } from './config-check'

const prodEnv = {
  NODE_ENV: 'production',
  TELEGRAM_BOT_TOKEN: '1:t',
  TELEGRAM_BOT_USERNAME: 'bot',
  BOT_INTERNAL_URL: 'http://bot',
  BOT_INTERNAL_SECRET: 's',
  WEB_URL: 'https://x.test',
}

const logger = () => ({ warn: vi.fn(), error: vi.fn() })

describe('runConfigCheck: email settings (29.1.4, D-35)', () => {
  it('does not start in production without EMAIL_DRIVER', () => {
    const log = logger()
    expect(() => runConfigCheck({}, prodEnv, log)).toThrow(/EMAIL_DRIVER/)
    expect(log.error).toHaveBeenCalled()
  })

  it('does not start in production with an incomplete smtp configuration', () => {
    expect(() => runConfigCheck({}, { ...prodEnv, EMAIL_DRIVER: 'smtp' }, logger())).toThrow(
      /SMTP_HOST/,
    )
  })

  it('does not start in production with EMAIL_DRIVER=memory', () => {
    expect(() => runConfigCheck({}, { ...prodEnv, EMAIL_DRIVER: 'memory' }, logger())).toThrow(
      /memory/,
    )
  })

  it('warns, but starts, in production with an explicit console driver', () => {
    const log = logger()
    expect(() => runConfigCheck({}, { ...prodEnv, EMAIL_DRIVER: 'console' }, log)).not.toThrow()
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('console'))
  })

  it('only warns outside production', () => {
    const log = logger()
    expect(() =>
      runConfigCheck({}, { NODE_ENV: 'development', EMAIL_DRIVER: 'smtp' }, log),
    ).not.toThrow()
    expect(log.warn).toHaveBeenCalled()
  })
})

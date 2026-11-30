import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SmtpConfig } from './smtp-config'
import { createSmtpEmailDriver } from './smtp-driver'
import { startTestSmtpServer, type TestSmtpServer } from './testing/smtp-server'
import { generateTestTlsMaterial } from './testing/tls-material'
import { EmailDeliveryError } from './types'

const PASSWORD = 'S3cret-pass-value'
const BODY = 'Body-marker 481516 must never reach logs'

const baseConfig = (port: number, extra: Partial<SmtpConfig> = {}): SmtpConfig => ({
  host: '127.0.0.1',
  port,
  tls: 'none',
  fromAddress: 'no-reply@example.test',
  fromName: 'Volley Time',
  ...extra,
})

const message = { to: 'player@example.test', subject: 'Login code', text: 'Your code: 123456' }

let server: TestSmtpServer | undefined
afterEach(async () => {
  await server?.close()
  server = undefined
})

describe('smtp driver: delivery', () => {
  it('delivers a message with from, reply-to, recipient, subject and text', async () => {
    server = await startTestSmtpServer()
    const driver = createSmtpEmailDriver(baseConfig(server.port, { replyTo: 'help@example.test' }))
    await driver.send({ ...message, html: '<p>Your code: 123456</p>' })

    expect(server.mails).toHaveLength(1)
    const [mail] = server.mails
    expect(mail?.from).toBe('no-reply@example.test')
    expect(mail?.to).toEqual(['player@example.test'])
    expect(mail?.data).toContain('From: Volley Time <no-reply@example.test>')
    expect(mail?.data).toContain('Reply-To: help@example.test')
    expect(mail?.data).toContain('To: player@example.test')
    expect(mail?.data).toContain('Subject: Login code')
    expect(mail?.data).toContain('Your code: 123456')
    expect(mail?.data).toContain('text/html')
  })

  it('authenticates when credentials are configured', async () => {
    server = await startTestSmtpServer({ auth: { user: 'login', password: PASSWORD } })
    const driver = createSmtpEmailDriver(
      baseConfig(server.port, { user: 'login', password: PASSWORD }),
    )
    await driver.send(message)
    expect(server.mails[0]?.authUser).toBe('login')
  })

  it('delivers over implicit TLS', async (ctx) => {
    const material = generateTestTlsMaterial()
    if (!material) return ctx.skip()
    server = await startTestSmtpServer({ implicitTls: material })
    const driver = createSmtpEmailDriver(baseConfig(server.port, { tls: 'implicit' }), {
      transportOptions: { tls: { rejectUnauthorized: false } },
    })
    await driver.send(message)
    expect(server.mails).toHaveLength(1)
  })

  it('delivers over STARTTLS', async (ctx) => {
    const material = generateTestTlsMaterial()
    if (!material) return ctx.skip()
    server = await startTestSmtpServer({
      startTls: material,
      auth: { user: 'login', password: PASSWORD },
    })
    const driver = createSmtpEmailDriver(
      baseConfig(server.port, { tls: 'starttls', user: 'login', password: PASSWORD }),
      { transportOptions: { tls: { rejectUnauthorized: false } } },
    )
    await driver.send(message)
    expect(server.mails[0]?.authUser).toBe('login')
  })
})

describe('smtp driver: transport options', () => {
  const optionsFor = (config: SmtpConfig) => {
    const createTransport = vi.fn((_options: Record<string, unknown>) => ({
      sendMail: vi.fn(async () => ({})),
    }))
    createSmtpEmailDriver(config, { createTransport: createTransport as never })
    return createTransport.mock.calls[0]?.[0] ?? {}
  }

  it('implicit mode uses a secure socket', () => {
    expect(optionsFor(baseConfig(465, { tls: 'implicit' }))).toMatchObject({ secure: true })
  })

  it('starttls mode requires the upgrade and never falls back to plaintext', () => {
    expect(optionsFor(baseConfig(587, { tls: 'starttls' }))).toMatchObject({
      secure: false,
      requireTLS: true,
    })
  })

  it('sets connection, greeting and socket timeouts and no debug logging', () => {
    const options = optionsFor(baseConfig(587, { tls: 'starttls' }))
    expect(options.connectionTimeout).toEqual(expect.any(Number))
    expect(options.greetingTimeout).toEqual(expect.any(Number))
    expect(options.socketTimeout).toEqual(expect.any(Number))
    expect(options.logger).toBeFalsy()
    expect(options.debug).toBeFalsy()
  })
})

describe('smtp driver: typed errors', () => {
  const catchError = async (promise: Promise<unknown>): Promise<EmailDeliveryError> => {
    try {
      await promise
    } catch (e) {
      expect(e).toBeInstanceOf(EmailDeliveryError)
      return e as EmailDeliveryError
    }
    throw new Error('expected EmailDeliveryError')
  }

  it('maps a wrong password to code auth', async () => {
    server = await startTestSmtpServer({ auth: { user: 'login', password: PASSWORD } })
    const driver = createSmtpEmailDriver(
      baseConfig(server.port, { user: 'login', password: 'wrong-password-value' }),
    )
    const error = await catchError(driver.send(message))
    expect(error.code).toBe('auth')
    expect(error.retryable).toBe(false)
  })

  it('maps a refused connection to code connection', async () => {
    server = await startTestSmtpServer()
    const { port } = server
    await server.close()
    server = undefined
    const driver = createSmtpEmailDriver(baseConfig(port))
    const error = await catchError(driver.send(message))
    expect(error.code).toBe('connection')
    expect(error.retryable).toBe(true)
  })

  it('maps a silent server to code timeout', async () => {
    server = await startTestSmtpServer({ silent: true })
    const driver = createSmtpEmailDriver(baseConfig(server.port), { timeoutMs: 300 })
    const error = await catchError(driver.send(message))
    expect(error.code).toBe('timeout')
    expect(error.retryable).toBe(true)
  })

  it('maps a permanently rejected recipient to code rejected', async () => {
    server = await startTestSmtpServer({ rejectRcpt: { code: 550, message: '5.1.1 no such user' } })
    const driver = createSmtpEmailDriver(baseConfig(server.port))
    const error = await catchError(driver.send(message))
    expect(error.code).toBe('rejected')
    expect(error.responseCode).toBe(550)
    expect(error.retryable).toBe(false)
  })

  it('treats a temporary 4xx rejection as retryable', async () => {
    server = await startTestSmtpServer({ rejectRcpt: { code: 451, message: '4.3.0 try later' } })
    const driver = createSmtpEmailDriver(baseConfig(server.port))
    const error = await catchError(driver.send(message))
    expect(error.code).toBe('rejected')
    expect(error.retryable).toBe(true)
  })

  it('fails closed when STARTTLS is required but the server does not offer it', async () => {
    server = await startTestSmtpServer()
    const driver = createSmtpEmailDriver(baseConfig(server.port, { tls: 'starttls' }))
    await catchError(driver.send(message))
    expect(server.mails).toHaveLength(0)
  })
})

describe('smtp driver: secrets stay out of logs and errors', () => {
  const spies: ReturnType<typeof vi.spyOn>[] = []
  const levels = ['log', 'info', 'warn', 'error', 'debug'] as const
  beforeEach(() => {
    for (const level of levels) {
      spies.push(vi.spyOn(console, level).mockImplementation(() => {}))
    }
  })
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore()
  })

  const logged = () =>
    spies.flatMap((spy) => spy.mock.calls.map((call: unknown[]) => call.map(String).join(' ')))

  it('never prints the password, the message body or the recipient, on success or failure', async () => {
    server = await startTestSmtpServer({ auth: { user: 'login', password: PASSWORD } })
    const ok = createSmtpEmailDriver(baseConfig(server.port, { user: 'login', password: PASSWORD }))
    await ok.send({ ...message, text: BODY })

    const bad = createSmtpEmailDriver(
      baseConfig(server.port, { user: 'login', password: `${PASSWORD}-wrong` }),
    )
    let error: unknown
    try {
      await bad.send({ ...message, text: BODY })
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(EmailDeliveryError)

    const surfaces = [
      ...logged(),
      (error as Error).message,
      String((error as Error).stack),
      JSON.stringify(error),
      String((error as { cause?: unknown }).cause),
    ].join('\n')
    expect(surfaces).not.toContain(PASSWORD)
    expect(surfaces).not.toContain('481516')
    expect(surfaces).not.toContain('player@example.test')
  })
})

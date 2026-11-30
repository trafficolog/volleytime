import nodemailer from 'nodemailer'

import type { SmtpConfig } from './smtp-config'
import { EmailDeliveryError, type EmailDriver } from './types'

interface Transport {
  sendMail: (mail: Record<string, unknown>) => Promise<unknown>
}

export interface SmtpDriverOptions {
  /** Один таймаут на соединение, приветствие и простой сокета (мс); по умолчанию 10 с / 30 с. */
  timeoutMs?: number
  /** Только для тестов: подмена фабрики транспорта. */
  createTransport?: (options: Record<string, unknown>) => Transport
  /** Только для тестов: дополнительные опции транспорта (например, самоподписанный TLS). */
  transportOptions?: Record<string, unknown>
}

const CONNECTION_TIMEOUT_MS = 10_000
const SOCKET_TIMEOUT_MS = 30_000

const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'ESOCKETTIMEDOUT'])
const CONNECTION_CODES = new Set([
  'ECONNECTION',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EDNS',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ESOCKET',
  'ETLS',
  'EPROTOCOL',
])

/** Сводит ошибку nodemailer к коду; текст исходной ошибки (ответ сервера, адреса) не сохраняется. */
function toDeliveryError(error: unknown): EmailDeliveryError {
  const { code, responseCode } = (error ?? {}) as { code?: unknown; responseCode?: unknown }
  const smtpCode = typeof responseCode === 'number' ? responseCode : undefined
  const temporary = smtpCode !== undefined && smtpCode >= 400 && smtpCode < 500
  const options = (retryable: boolean) => ({
    retryable,
    ...(smtpCode !== undefined ? { responseCode: smtpCode } : {}),
  })

  if (code === 'EAUTH') return new EmailDeliveryError('auth', options(false))
  if (typeof code === 'string' && TIMEOUT_CODES.has(code)) {
    return new EmailDeliveryError('timeout', options(true))
  }
  if (typeof code === 'string' && CONNECTION_CODES.has(code)) {
    return new EmailDeliveryError('connection', options(true))
  }
  if (code === 'EENVELOPE' || code === 'EMESSAGE') {
    return new EmailDeliveryError('rejected', options(temporary))
  }
  return new EmailDeliveryError('unknown', options(temporary))
}

export function createSmtpEmailDriver(
  config: SmtpConfig,
  options: SmtpDriverOptions = {},
): EmailDriver {
  const createTransport =
    options.createTransport ??
    ((transportOptions: Record<string, unknown>): Transport =>
      nodemailer.createTransport(transportOptions) as unknown as Transport)

  const transport = createTransport({
    host: config.host,
    port: config.port,
    secure: config.tls === 'implicit',
    requireTLS: config.tls === 'starttls',
    ignoreTLS: config.tls === 'none',
    ...(config.user ? { auth: { user: config.user, pass: config.password } } : {}),
    connectionTimeout: options.timeoutMs ?? CONNECTION_TIMEOUT_MS,
    greetingTimeout: options.timeoutMs ?? CONNECTION_TIMEOUT_MS,
    socketTimeout: options.timeoutMs ?? SOCKET_TIMEOUT_MS,
    logger: false,
    debug: false,
    ...options.transportOptions,
  })

  return {
    async send(message) {
      try {
        await transport.sendMail({
          from: config.fromName
            ? { name: config.fromName, address: config.fromAddress }
            : config.fromAddress,
          ...(config.replyTo ? { replyTo: config.replyTo } : {}),
          to: message.to,
          subject: message.subject,
          text: message.text,
          ...(message.html ? { html: message.html } : {}),
        })
      } catch (error) {
        throw toDeliveryError(error)
      }
    },
  }
}

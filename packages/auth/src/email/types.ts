export interface EmailMessage {
  to: string
  subject: string
  text: string
  html?: string
}

export interface EmailDriver {
  send: (message: EmailMessage) => Promise<void>
}

export type EmailDeliveryErrorCode = 'connection' | 'timeout' | 'auth' | 'rejected' | 'unknown'

/**
 * Письмо не доставлено SMTP-серверу. Сообщение содержит только код: ни пароля, ни адресата,
 * ни текста письма, ни ответа сервера. Вызывающий помечает письмо «не доставлено»
 * и по `retryable` решает, повторять ли отправку.
 */
export class EmailDeliveryError extends Error {
  readonly code: EmailDeliveryErrorCode
  /** SMTP-код ответа сервера (4xx/5xx), если он был. */
  readonly responseCode?: number
  /** Временный сбой (соединение, таймаут, 4xx): повтор имеет смысл. */
  readonly retryable: boolean

  constructor(
    code: EmailDeliveryErrorCode,
    options: { responseCode?: number; retryable: boolean },
  ) {
    super(
      options.responseCode === undefined
        ? `Email delivery failed (${code})`
        : `Email delivery failed (${code}, SMTP ${options.responseCode})`,
    )
    this.name = 'EmailDeliveryError'
    this.code = code
    this.retryable = options.retryable
    if (options.responseCode !== undefined) this.responseCode = options.responseCode
  }
}

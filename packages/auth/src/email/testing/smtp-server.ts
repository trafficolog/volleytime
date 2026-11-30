import net from 'node:net'
import tls from 'node:tls'

/**
 * Минимальный SMTP-приёмник для тестов драйвера (без внешней сети): EHLO, STARTTLS,
 * AUTH PLAIN, MAIL/RCPT/DATA, QUIT. Не для production.
 */
export interface CapturedMail {
  from: string
  to: string[]
  data: string
  authUser: string | null
}

export interface TlsMaterial {
  key: string
  cert: string
}

export interface TestSmtpOptions {
  /** Implicit TLS: сокет сразу TLS (порт 465). */
  implicitTls?: TlsMaterial
  /** Объявить STARTTLS (порт 587). */
  startTls?: TlsMaterial
  /** Требовать AUTH PLAIN с этими данными. */
  auth?: { user: string; password: string }
  /** Принять соединение, но не отправлять приветствие (проверка таймаутов). */
  silent?: boolean
  /** Отвечать этим кодом на RCPT TO. */
  rejectRcpt?: { code: number; message: string }
}

export interface TestSmtpServer {
  port: number
  mails: CapturedMail[]
  /** Число принятых TCP-соединений. */
  connections: () => number
  close: () => Promise<void>
}

export async function startTestSmtpServer(options: TestSmtpOptions = {}): Promise<TestSmtpServer> {
  const mails: CapturedMail[] = []
  const sockets = new Set<net.Socket>()
  let connections = 0

  const onConnection = (raw: net.Socket) => {
    connections += 1
    sockets.add(raw)
    raw.on('close', () => sockets.delete(raw))
    raw.on('error', () => {})
    if (options.silent) return

    let socket: net.Socket = raw
    let secured = options.implicitTls !== undefined
    let buffer = ''
    let authUser: string | null = null
    let from = ''
    let to: string[] = []
    let inData = false
    let data = ''
    let expectPlain = false

    const send = (line: string) => socket.write(`${line}\r\n`)

    const handleLine = (line: string) => {
      if (inData) {
        if (line === '.') {
          inData = false
          mails.push({ from, to, data, authUser })
          data = ''
          from = ''
          to = []
          send('250 2.0.0 queued')
        } else {
          data += `${line.startsWith('..') ? line.slice(1) : line}\r\n`
        }
        return
      }
      if (expectPlain) {
        expectPlain = false
        authenticate(line)
        return
      }
      const [verb = '', ...rest] = line.split(' ')
      switch (verb.toUpperCase()) {
        case 'EHLO':
        case 'HELO': {
          const lines = ['test.local']
          if (options.startTls && !secured) lines.push('STARTTLS')
          if (options.auth && (secured || !options.startTls)) lines.push('AUTH PLAIN')
          lines.push('8BITMIME')
          lines.forEach((l, i) => send(`250${i === lines.length - 1 ? ' ' : '-'}${l}`))
          return
        }
        case 'STARTTLS': {
          if (!options.startTls || secured) return send('502 5.5.1 not available')
          send('220 2.0.0 ready')
          raw.removeAllListeners('data')
          const wrapped = new tls.TLSSocket(raw, { isServer: true, ...options.startTls })
          wrapped.on('error', () => {})
          secured = true
          buffer = ''
          socket = wrapped
          wrapped.on('data', onData)
          return
        }
        case 'AUTH': {
          if (!options.auth) return send('502 5.5.1 not available')
          const [mechanism, initial] = rest
          if (mechanism?.toUpperCase() !== 'PLAIN') return send('504 5.5.4 mechanism not supported')
          if (initial) authenticate(initial)
          else {
            expectPlain = true
            send('334 ')
          }
          return
        }
        case 'MAIL':
          if (options.auth && !authUser) return send('530 5.7.0 authentication required')
          from = line.replace(/^MAIL FROM:\s*<?([^>\s]*)>?.*$/i, '$1')
          return send('250 2.1.0 ok')
        case 'RCPT':
          if (options.rejectRcpt) {
            return send(`${options.rejectRcpt.code} ${options.rejectRcpt.message}`)
          }
          to.push(line.replace(/^RCPT TO:\s*<?([^>\s]*)>?.*$/i, '$1'))
          return send('250 2.1.5 ok')
        case 'DATA':
          inData = true
          return send('354 end with <CRLF>.<CRLF>')
        case 'RSET':
        case 'NOOP':
          return send('250 2.0.0 ok')
        case 'QUIT':
          send('221 2.0.0 bye')
          return socket.end()
        default:
          return send('500 5.5.2 unknown command')
      }
    }

    const authenticate = (b64: string) => {
      const [, user, password] = Buffer.from(b64, 'base64').toString('utf8').split('\0')
      if (user === options.auth?.user && password === options.auth?.password) {
        authUser = user ?? null
        send('235 2.7.0 authenticated')
      } else {
        send('535 5.7.8 authentication failed')
      }
    }

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      let index = buffer.indexOf('\r\n')
      while (index !== -1) {
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        handleLine(line)
        index = buffer.indexOf('\r\n')
      }
    }

    raw.on('data', onData)
    send('220 test.local ESMTP')
  }

  const server = options.implicitTls
    ? tls.createServer(options.implicitTls, onConnection as (s: tls.TLSSocket) => void)
    : net.createServer(onConnection)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('smtp test server: no port')

  return {
    port: address.port,
    mails,
    connections: () => connections,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy()
        server.close(() => resolve())
      }),
  }
}

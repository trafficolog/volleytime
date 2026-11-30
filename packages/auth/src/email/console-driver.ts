import type { EmailDriver } from './types'

/** `j***@domain`; без домена — `***`. Полный адрес в production в лог не попадает. */
function maskAddress(address: string): string {
  const at = address.lastIndexOf('@')
  if (at < 1) return '***'
  return `${address[0]}***@${address.slice(at + 1)}`
}

export const consoleEmailDriver: EmailDriver = {
  async send(message) {
    // Production (D-35, решение владельца 2026-11-30): ни тела, ни темы, ни кодов входа в журнале;
    // только маскированная строка. Определение production — как в getEmailDriver/checkEmailConfig.
    if (process.env.NODE_ENV === 'production') {
      console.log(`email to ${maskAddress(message.to)} (не отправлено: SMTP не настроен)`)
      return
    }
    const banner = '═'.repeat(60)
    console.log(`\n${banner}`)
    console.log('📧 [DEV EMAIL]')
    console.log(banner)
    console.log(`To:      ${message.to}`)
    console.log(`Subject: ${message.subject}`)
    console.log('---')
    console.log(message.text)
    console.log(`${banner}\n`)
  },
}

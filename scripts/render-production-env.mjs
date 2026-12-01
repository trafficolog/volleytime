#!/usr/bin/env node
import { chmodSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'

const REQUIRED = [
  'DOMAIN',
  'DB_PASSWORD',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_BOT_USERNAME',
  'WEBHOOK_SECRET_PATH',
  'WEBHOOK_SECRET_TOKEN',
  'BETTER_AUTH_SECRET',
  'BETTER_AUTH_URL',
  'BOT_INTERNAL_SECRET',
  'WEB_URL',
]

const OPTIONAL = [
  'SENTRY_DSN_WEB',
  'SENTRY_DSN_BOT',
  'S3_ENDPOINT',
  'S3_BUCKET',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'SMOKE_TG_ID',
  'BACKUP_AGE_RECIPIENT',
  'HEALTHCHECK_URL',
  // Own-domain SMTP (29.1.4, D-35); all secrets, used only when EMAIL_DRIVER=smtp.
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_TLS',
  'SMTP_USER',
  'SMTP_PASSWORD',
  'SMTP_FROM_ADDRESS',
  'SMTP_FROM_NAME',
  'SMTP_REPLY_TO',
  // Support attachments bucket (29.1.3): all secrets; the full set or none.
  'SUPPORT_S3_ENDPOINT',
  'SUPPORT_S3_REGION',
  'SUPPORT_S3_BUCKET',
  'SUPPORT_S3_ACCESS_KEY_ID',
  'SUPPORT_S3_SECRET_ACCESS_KEY',
]

const SUPPORT_S3 = [
  'SUPPORT_S3_ENDPOINT',
  'SUPPORT_S3_REGION',
  'SUPPORT_S3_BUCKET',
  'SUPPORT_S3_ACCESS_KEY_ID',
  'SUPPORT_S3_SECRET_ACCESS_KEY',
]

const SMTP_REQUIRED = [
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_TLS',
  'SMTP_USER',
  'SMTP_PASSWORD',
  'SMTP_FROM_ADDRESS',
]

// Nonsecret repository variables; see the deploy runbook for when each one may be enabled.
const RELEASE_FLAGS = [
  'EVENT_SPLIT_PRICING_ENABLED',
  'EVENT_BALANCE_ENFORCED',
  'EVENT_MULTI_SEAT_ENABLED',
  'EVENT_INVITE_MODE_ENABLED',
  'SCHEDULER_ENABLED',
  // Read by web per request (login-options), not at build time; 20.5.1, D-05.
  'TELEGRAM_LOGIN_WIDGET_ENABLED',
  // New collections and pledges (21.2.4); read by web at runtime; wired by release task 21.3.1.
  'COLLECTIONS_ENABLED',
]

const DEFAULTS = {
  BOT_MODE: 'polling',
  EMAIL_DRIVER: 'console',
  TRUSTED_PROXY: '1',
  AUTH_RATE_LIMIT: '20',
  AUTH_RATE_WINDOW_MS: '60000',
  RETENTION_DAYS: '21',
}

function valueOf(key) {
  return typeof process.env[key] === 'string' ? process.env[key] : ''
}

function quote(value) {
  return `"${value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')}"`
}

const missing = REQUIRED.filter((key) => valueOf(key).trim() === '')
if (missing.length) {
  console.error(`[prod-env] missing required keys: ${missing.join(', ')}`)
  process.exit(1)
}

const botMode = valueOf('BOT_MODE').trim() || DEFAULTS.BOT_MODE
if (!['polling', 'webhook'].includes(botMode)) {
  console.error('[prod-env] BOT_MODE must be polling or webhook')
  process.exit(1)
}

// Email (29.1.4, D-35): console keeps the previous behaviour until SMTP is configured; smtp needs
// the full set. Only key names are printed, never values.
const emailDriver = valueOf('EMAIL_DRIVER').trim() || DEFAULTS.EMAIL_DRIVER
if (!['console', 'smtp'].includes(emailDriver)) {
  console.error('[prod-env] EMAIL_DRIVER must be console or smtp')
  process.exit(1)
}
if (emailDriver === 'smtp') {
  const missingSmtp = SMTP_REQUIRED.filter((key) => valueOf(key).trim() === '')
  if (missingSmtp.length) {
    console.error(`[prod-env] EMAIL_DRIVER=smtp but missing keys: ${missingSmtp.join(', ')}`)
    process.exit(1)
  }
  if (!['implicit', 'starttls'].includes(valueOf('SMTP_TLS').trim())) {
    console.error('[prod-env] SMTP_TLS must be implicit or starttls')
    process.exit(1)
  }
  if (valueOf('SMTP_PASSWORD').includes('$')) {
    // Compose interpolates $ in env_file values; the password would be silently altered.
    console.error('[prod-env] SMTP_PASSWORD must not contain $ (Compose env_file interpolation)')
    process.exit(1)
  }
}

// Support attachments (29.1.3): none of the keys keeps attachments off; a partial set is a
// mistake and fails before writing. Only key names are printed, never values.
const supportS3Set = SUPPORT_S3.filter((key) => valueOf(key).trim() !== '')
if (supportS3Set.length > 0 && supportS3Set.length < SUPPORT_S3.length) {
  const missingS3 = SUPPORT_S3.filter((key) => !supportS3Set.includes(key))
  console.error(
    `[prod-env] support attachments storage is incomplete, missing: ${missingS3.join(', ')}`,
  )
  process.exit(1)
}
if (supportS3Set.length > 0) {
  if (!/^https?:\/\/[^/\s]+\/?$/.test(valueOf('SUPPORT_S3_ENDPOINT').trim())) {
    console.error('[prod-env] SUPPORT_S3_ENDPOINT must be an http(s) origin without a path')
    process.exit(1)
  }
  if (valueOf('SUPPORT_S3_SECRET_ACCESS_KEY').includes('$')) {
    // Compose interpolates $ in env_file values; the key would be silently altered.
    console.error(
      '[prod-env] SUPPORT_S3_SECRET_ACCESS_KEY must not contain $ (Compose env_file interpolation)',
    )
    process.exit(1)
  }
}

// Scheduler pass interval (20.3.1): unset uses the code default, otherwise an integer 1–60 s.
const schedulerInterval = valueOf('SCHEDULER_INTERVAL_MS') || '15000'
if (
  !/^[1-9][0-9]{3,4}$/.test(schedulerInterval) ||
  Number(schedulerInterval) < 1000 ||
  Number(schedulerInterval) > 60000
) {
  console.error('[prod-env] SCHEDULER_INTERVAL_MS must be an integer from 1000 to 60000')
  process.exit(1)
}

const values = new Map()
for (const key of REQUIRED) values.set(key, valueOf(key))
for (const [key, fallback] of Object.entries(DEFAULTS)) {
  values.set(key, valueOf(key).trim() === '' ? fallback : valueOf(key))
}
for (const key of OPTIONAL) values.set(key, valueOf(key))
// Release capabilities open only for the exact repository-variable value approved by release
// gates (ADR v3 compatibility rules 4 and 5); unset or any other value renders `false`.
for (const key of RELEASE_FLAGS) values.set(key, valueOf(key) === 'true' ? 'true' : 'false')
values.set('SCHEDULER_INTERVAL_MS', schedulerInterval)

const output = resolve(process.argv[2] ?? '.env.production')
const body = [...values].map(([key, value]) => `${key}=${quote(value)}`).join('\n') + '\n'

writeFileSync(output, body, { encoding: 'utf8', mode: 0o600 })
chmodSync(output, 0o600)
console.log(`[prod-env] wrote ${values.size} keys to ${basename(output)}`)

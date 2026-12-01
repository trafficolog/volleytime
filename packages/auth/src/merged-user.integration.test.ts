import { createHmac } from 'node:crypto'

import { platformUserMergeService } from '@volley-time/core'
import { accounts, auditLog, closeDb, db, eq, sessions, userMerges, users } from '@volley-time/db'
import { grantPlatformRole } from '@volley-time/db/test-utils'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'

import { auth } from './config'
import { sentEmails } from './email'

/**
 * Task 30.4.4 (R-11, решения Q1, Q6, Q7): склеенной записью войти нельзя — способы входа у основной;
 * после отмены склейки вход второй записью снова работает.
 */
const BOT_TOKEN = '123456:MERGED_TEST'
const BASE = 'http://localhost:3000/api/auth'
const TG = 8301

function signInitData(tgId: number): string {
  const params: Record<string, string> = {
    user: JSON.stringify({ id: tgId, first_name: 'Игрок', username: `p${tgId}` }),
    auth_date: String(Math.floor(Date.now() / 1000)),
  }
  const dcs = Object.entries(params)
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest()
  const sp = new URLSearchParams(params)
  sp.set('hash', createHmac('sha256', secret).update(dcs).digest('hex'))
  return sp.toString()
}

const post = (path: string, body: unknown) =>
  auth.handler(
    new Request(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
      body: JSON.stringify(body),
    }),
  )

const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')

async function emailSignIn(email: string) {
  await post('/email-otp/send-verification-otp', { email, type: 'sign-in' })
  const otp = sentEmails
    .filter((m) => m.to === email)
    .at(-1)
    ?.text.match(/(\d{6})/)?.[1]
  return post('/sign-in/email-otp', { email, otp })
}

describe('merged user cannot sign in (integration)', { timeout: 30_000 }, () => {
  const origToken = process.env.TELEGRAM_BOT_TOKEN
  const origDriver = process.env.EMAIL_DRIVER
  let root: number

  const clean = async () => {
    await db.delete(auditLog)
    await db.delete(userMerges)
    await db.delete(users)
  }

  beforeEach(async () => {
    process.env.TELEGRAM_BOT_TOKEN = BOT_TOKEN
    process.env.EMAIL_DRIVER = 'memory'
    sentEmails.length = 0
    await clean()
    root = (
      await db.insert(users).values({ name: 'Root', email: 'root-merge@test.by' }).returning()
    )[0]!.id
    await grantPlatformRole(root)
  })
  afterEach(() => {
    if (origToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN
    else process.env.TELEGRAM_BOT_TOKEN = origToken
    if (origDriver === undefined) delete process.env.EMAIL_DRIVER
    else process.env.EMAIL_DRIVER = origDriver
  })
  afterAll(async () => {
    await clean()
    await closeDb()
  })

  it('after a merge both sign-in methods open the main account; after undo Telegram opens the second again', async () => {
    const email = 'merge-main@test.by'
    const [main] = await db
      .insert(users)
      .values({ email, emailVerified: true, name: 'Main' })
      .returning()
    const [second] = await db
      .insert(users)
      .values({ telegramUserId: BigInt(TG), telegramUsername: `p${TG}`, name: 'Second' })
      .returning()
    await db
      .insert(accounts)
      .values({ userId: second!.id, providerId: 'telegram', accountId: String(TG) })

    const merged = await platformUserMergeService.merge(
      { userId: root },
      { primaryUserId: main!.id, secondaryUserId: second!.id },
    )
    const tg = await post('/sign-in/telegram', { initData: signInitData(TG) })
    expect(tg.status).toBe(200)
    const mail = await emailSignIn(email)
    expect(mail.status).toBe(200)
    expect(await db.$count(sessions, eq(sessions.userId, main!.id))).toBe(2)
    expect(await db.$count(sessions, eq(sessions.userId, second!.id))).toBe(0)
    // вход Telegram не создал новую запись: людей по-прежнему трое (root, основная, вторая)
    expect(await db.$count(users)).toBe(3)

    await platformUserMergeService.undo({ userId: root }, merged.id)
    const again = await post('/sign-in/telegram', { initData: signInitData(TG) })
    expect(again.status).toBe(200)
    expect(await db.$count(sessions, eq(sessions.userId, second!.id))).toBe(1)
    expect(await db.$count(users)).toBe(3)
  })

  it('a merged account itself gets 403 user.merged and no session', async () => {
    const [main] = await db.insert(users).values({ name: 'Main' }).returning()
    // склеенная запись, у которой по ошибке остался email: вход ею всё равно запрещён
    const email = 'merged-leftover@test.by'
    const [merged] = await db
      .insert(users)
      .values({
        email,
        emailVerified: true,
        name: 'Merged',
        mergedIntoUserId: main!.id,
        mergedAt: new Date(),
      })
      .returning()
    const res = await emailSignIn(email)
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ code: 'user.merged' })
    expect(cookieOf(res)).not.toContain('session_token')
    expect(await db.$count(sessions, eq(sessions.userId, merged!.id))).toBe(0)
  })
})

import {
  bookingService,
  eventService,
  organizationService,
  memberService,
  supportService,
} from '@volley-time/core'
import { closeDb, db, eq, organizations, supportTickets, users } from '@volley-time/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createTestApi } from './harness'

/** 20.3.3: внутренние вызовы бота — секрет, авторизация по telegramId, идемпотентность, лимит. */
describe('internal bot API (integration)', () => {
  let request: Awaited<ReturnType<typeof createTestApi>>
  const secret = { 'x-internal-secret': 'dev-internal-secret' }
  let ownerId: number, orgId: number, playerId: number, otherTg: string, playerTg: string

  beforeAll(async () => {
    request = await createTestApi()
  })
  afterAll(async () => {
    await db.delete(organizations)
    await db.delete(users)
    await closeDb()
  })
  beforeEach(async () => {
    await db.delete(organizations)
    await db.delete(users)
    const mk = async (name: string, tg: bigint) =>
      (
        await db
          .insert(users)
          .values({ email: `${name}-${Math.random()}@t.by`, name, telegramUserId: tg })
          .returning()
      )[0]!.id
    ownerId = await mk('owner', BigInt(7000001))
    playerId = await mk('player', BigInt(7000002))
    await mk('other', BigInt(7000003))
    playerTg = '7000002'
    otherTg = '7000003'
    orgId = (await organizationService.create({ userId: ownerId }, { name: 'Bot Org' })).id
    await memberService.add({ userId: ownerId }, { organizationId: orgId, userId: playerId })
  })

  const post = (path: string, body: unknown, headers: Record<string, string> = secret) =>
    request('POST', `/api/internal/bot/${path}`, { body, headers })

  it('every route requires the shared secret (401 without or with a wrong one)', async () => {
    for (const [m, p, body] of [
      ['GET', `games?telegramId=${playerTg}`, undefined],
      ['GET', `my?telegramId=${playerTg}`, undefined],
      ['POST', 'reachable', { telegramId: playerTg }],
      ['POST', 'cancel-booking', { telegramId: playerTg, eventId: 1 }],
      ['POST', 'accept-offer', { telegramId: playerTg, eventId: 1 }],
      ['GET', `subscriptions?telegramId=${playerTg}`, undefined],
      ['GET', 'settings', undefined], // 22.3.1
      ['POST', 'event-roster', { telegramId: playerTg, eventId: 1 }],
      ['POST', 'support-solve', { telegramId: playerTg, ticketId: 1 }], // 29.1.2
    ] as const) {
      expect((await request(m, `/api/internal/bot/${p}`, { body })).status, p).toBe(401)
      expect(
        (
          await request(m, `/api/internal/bot/${p}`, {
            body,
            headers: { 'x-internal-secret': 'nope' },
          })
        ).status,
        p,
      ).toBe(401)
    }
  })

  it('wrong secret plus malformed body is 401, not 422 (secret is checked before parsing)', async () => {
    const bad = { 'x-internal-secret': 'nope' }
    expect((await post('reachable', { telegramId: 'abc' }, bad)).status).toBe(401)
    expect((await post('cancel-booking', { telegramId: 1, eventId: '1; drop' }, bad)).status).toBe(
      401,
    )
    expect((await post('accept-offer', 'not-json{', bad)).status).toBe(401)
    expect((await post('reachable', { telegramId: 'abc' }, {})).status).toBe(401)
  })

  it('rejects malformed payloads with 422', async () => {
    expect((await post('reachable', { telegramId: 'abc' })).status).toBe(422)
    expect(
      (await post('cancel-booking', { telegramId: playerTg, eventId: '1; drop' })).status,
    ).toBe(422)
    expect((await post('cancel-booking', { telegramId: playerTg, eventId: -3 })).status).toBe(422)
  })

  it('reachable clears bot_blocked_at', async () => {
    await db.update(users).set({ botBlockedAt: new Date() }).where(eq(users.id, playerId))
    const res = await post('reachable', { telegramId: playerTg })
    expect(res.status).toBe(200)
    const [u] = await db.select().from(users).where(eq(users.id, playerId))
    expect(u!.botBlockedAt).toBeNull()
  })

  it('games / my / cancel round-trip is scoped to the caller', async () => {
    const ev = await eventService.create({ userId: ownerId }, orgId, {
      title: 'Основа',
      startsAt: new Date(Date.now() + 86400_000),
      endsAt: new Date(Date.now() + 93600_000),
      capacity: 4,
      price: 0,
    })
    await bookingService.book({ userId: playerId }, orgId, ev.id, { method: 'free' })
    const games = await request('GET', `/api/internal/bot/games?telegramId=${playerTg}`, {
      headers: secret,
    })
    expect((games.body as { games: unknown[] }).games).toHaveLength(1)
    const stranger = await request('GET', `/api/internal/bot/games?telegramId=${otherTg}`, {
      headers: secret,
    })
    expect((stranger.body as { games: unknown[] }).games).toHaveLength(0)
    const mine = await request('GET', `/api/internal/bot/my?telegramId=${playerTg}`, {
      headers: secret,
    })
    expect((mine.body as { bookings: unknown[] }).bookings).toHaveLength(1)

    expect((await post('cancel-booking', { telegramId: otherTg, eventId: ev.id })).body).toEqual({
      result: 'not_found',
    })
    expect((await post('cancel-booking', { telegramId: playerTg, eventId: ev.id })).body).toEqual({
      result: 'cancelled',
    })
    expect((await post('cancel-booking', { telegramId: playerTg, eventId: ev.id })).body).toEqual({
      result: 'already_cancelled',
    })
  })

  it('subscriptions and event-roster are read-only and scoped to the caller (21.4.9)', async () => {
    const ev = await eventService.create({ userId: ownerId }, orgId, {
      title: 'Основа',
      startsAt: new Date(Date.now() + 86400_000),
      endsAt: new Date(Date.now() + 93600_000),
      capacity: 4,
      price: 0,
    })
    await db.update(users).set({ name: 'Игрок' }).where(eq(users.id, playerId))
    await bookingService.book({ userId: playerId }, orgId, ev.id, { method: 'free' })

    const roster = await post('event-roster', { telegramId: playerTg, eventId: ev.id })
    expect(roster.status).toBe(200)
    expect(roster.body).toMatchObject({
      result: 'ok',
      players: [{ name: 'Игрок', seats: 1 }],
    })
    // чужой Telegram-пользователь (не участник группы) состава не получает
    expect((await post('event-roster', { telegramId: otherTg, eventId: ev.id })).body).toEqual({
      result: 'not_found',
    })
    expect((await post('event-roster', { telegramId: playerTg, eventId: -1 })).status).toBe(422)

    const subs = await request('GET', `/api/internal/bot/subscriptions?telegramId=${playerTg}`, {
      headers: secret,
    })
    expect(subs.status).toBe(200)
    expect(subs.body).toEqual({ subscriptions: [] })
    const bad = await request('GET', '/api/internal/bot/subscriptions?telegramId=abc', {
      headers: secret,
    })
    expect(bad.status).toBe(422)
  })

  it('rate limits a single telegram user (429 with retry-after)', async () => {
    let last = 0
    for (let i = 0; i < 40; i++) last = (await post('reachable', { telegramId: '7000009' })).status
    expect(last).toBe(429)
  })

  it('support-solve: only the author by telegram id; malformed body is 422 (29.1.2)', async () => {
    const t = await supportService.create(
      { userId: playerId },
      { topic: 'Вопрос', body: 'Текст', channel: 'bot' },
    )
    expect((await post('support-solve', { telegramId: otherTg, ticketId: t.id })).body).toEqual({
      result: 'not_found',
    })
    expect((await post('support-solve', { telegramId: playerTg, ticketId: 'x' })).status).toBe(422)
    const res = await post('support-solve', { telegramId: playerTg, ticketId: t.id })
    expect(res.status, res.text).toBe(200)
    expect(res.body).toEqual({ result: 'solved' })
    const [row] = await db.select().from(supportTickets).where(eq(supportTickets.id, t.id))
    expect(row!.status).toBe('solved')
  })
})

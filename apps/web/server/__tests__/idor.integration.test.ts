import {
  bookingService,
  collectionService,
  eventInviteService,
  eventService,
  inviteService,
  memberService,
  organizationBrandingService,
  organizationService,
  paymentMethodService,
  planService,
  scheduleSlotService,
  seriesService,
  telegramChatService,
  venueService,
} from '@volley-time/core'
import {
  asc,
  auditLog,
  bookings,
  collections,
  closeDb,
  db,
  eq,
  eventBalanceEntries,
  eventBalancePurchaseRequests,
  eventInviteRequests,
  events,
  eventSeries,
  inviteLinks,
  ledgerEntries,
  organizationEventBalances,
  organizationLogos,
  organizationMembers,
  organizationOwnershipTransfers,
  organizationPaymentMethods,
  organizations,
  organizationTelegramChats,
  scheduleSlots,
  seriesAutoBookings,
  payments,
  subscriptionPlans,
  subscriptions,
  telegramChatLinkCodes,
  users,
  venues,
  waitlistOffers,
} from '@volley-time/db'
import { grantPlatformRole } from '@volley-time/db/test-utils'
import { defaultGroupPageContent } from '@volley-time/shared'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { createTestApi } from './harness'
import {
  assertRouteTableComplete,
  buildPath,
  expectDenied,
  hasRouteParams,
  splitRouteKey,
  type OrgFixtureIds,
  type OrgRouteTable,
} from './idor'
import { pngBytes } from './logo-fixtures'

/**
 * Task 19.3.1: IDOR-контракт для всех org-scoped эндпоинтов.
 * Таблица = минимальная роль из docs/architecture/permissions-v3.md. Новый роут в
 * server/api/organizations/[orgId]/** без строки здесь роняет первый тест.
 */
/** Даты серий — от текущего дня (через 3+ недели), чтобы фикстура не «протухала» (ревью PR #145). */
const SERIES_START = new Date(Date.now() + 21 * 86_400_000).toISOString().slice(0, 10)

const ROUTES: OrgRouteTable = {
  'GET /api/organizations/:orgId': { access: 'tenant' },
  'PATCH /api/organizations/:orgId': { access: 'owner', body: () => ({ name: 'Renamed' }) },
  'POST /api/organizations/:orgId/archive': { access: 'owner', body: () => ({}) },
  'GET /api/organizations/:orgId/audit': { access: 'manager' },
  'POST /api/organizations/:orgId/bookings/:bookingId/cancel': {
    access: 'member',
    body: () => ({}),
  },
  // 20.1.2: места своей записи — self (чужая запись своей группы — 403, проверяется в сервисе)
  // 30.2.2: «Я оплатил» — своя запись (чужая запись своей группы — 404 в сервисе)
  'GET /api/organizations/:orgId/bookings/:bookingId/payment-claim': { access: 'member' },
  'POST /api/organizations/:orgId/bookings/:bookingId/payment-claim': {
    access: 'member',
    body: () => ({ method: 'transfer' }),
  },
  'DELETE /api/organizations/:orgId/bookings/:bookingId/payment-claim': { access: 'member' },
  // 30.2.2: тренер события с флагом оплаты тоже вправе — проверяет payment-claim-api.integration.test.ts
  'POST /api/organizations/:orgId/bookings/:bookingId/payment-confirm': {
    access: 'manager',
    body: () => ({ decision: 'confirm' }),
  },
  'PATCH /api/organizations/:orgId/bookings/:bookingId': {
    access: 'member',
    body: () => ({ seats: 1 }),
  },
  'GET /api/organizations/:orgId/bookings/my': { access: 'member' },
  // 20.3.1: принять предложение места — self (чужое предложение своей группы — 404 в сервисе)
  'POST /api/organizations/:orgId/waitlist-offers/:offerId/accept': {
    access: 'member',
    body: () => ({}),
  },
  'GET /api/organizations/:orgId/dashboard': { access: 'member' },
  'GET /api/organizations/:orgId/event-balance': { access: 'manager' },
  'GET /api/organizations/:orgId/event-balance/entries': { access: 'manager' },
  'POST /api/organizations/:orgId/event-balance/purchase-requests': {
    access: 'owner',
    body: () => ({ packageCode: 'events_10' }),
  },
  'POST /api/organizations/:orgId/events/:eventId/attendance': {
    access: 'manager',
    body: (ids) => ({ marks: [{ bookingId: ids.bookingId, attended: true }] }),
  },
  // 30.2.1: тренер события тоже вправе (роль на событии) — проверяет attendance-api.integration.test.ts
  'PATCH /api/organizations/:orgId/events/:eventId/attendance': {
    access: 'manager',
    body: (ids) => ({ marks: [{ bookingId: ids.bookingId, status: 'attended' }] }),
  },
  'GET /api/organizations/:orgId/events/:eventId/bookings': { access: 'manager' },
  'POST /api/organizations/:orgId/events/:eventId/bookings': {
    access: 'member',
    body: () => ({ method: 'cash' }),
  },
  'POST /api/organizations/:orgId/events/:eventId/cancel': { access: 'manager', body: () => ({}) },
  // 20.1.3: приглашения на событие — manager; запрос приглашения — member (свой)
  'POST /api/organizations/:orgId/events/:eventId/invites': { access: 'manager', body: () => ({}) },
  'GET /api/organizations/:orgId/events/:eventId/invite-requests': { access: 'manager' },
  'POST /api/organizations/:orgId/events/:eventId/invite-requests': {
    access: 'member',
    body: () => ({ message: 'Можно?' }),
  },
  'POST /api/organizations/:orgId/events/:eventId/invite-requests/:requestId/approve': {
    access: 'manager',
    body: () => ({}),
  },
  'POST /api/organizations/:orgId/events/:eventId/invite-requests/:requestId/decline': {
    access: 'manager',
    body: () => ({}),
  },
  // 20.4.7: состояние приглашения и отзыв своего запроса — member (свои данные)
  'POST /api/organizations/:orgId/events/:eventId/invite-access': {
    access: 'member',
    body: () => ({}),
  },
  'POST /api/organizations/:orgId/events/:eventId/invite-requests/:requestId/cancel': {
    access: 'member',
    body: () => ({}),
  },
  'GET /api/organizations/:orgId/events/:eventId': { access: 'member' },
  'PATCH /api/organizations/:orgId/events/:eventId': {
    access: 'manager',
    body: () => ({ title: 'Renamed event' }),
  },
  'GET /api/organizations/:orgId/events/:eventId/price': { access: 'member' },
  'POST /api/organizations/:orgId/events/:eventId/settle': { access: 'manager', body: () => ({}) },
  'GET /api/organizations/:orgId/events': { access: 'member' },
  // CSV списка событий (21.2.10): manager-only, события только своей группы
  'GET /api/organizations/:orgId/events/export': { access: 'manager' },
  'POST /api/organizations/:orgId/events': {
    access: 'manager',
    body: () => ({
      title: 'New',
      startsAt: new Date(Date.now() + 48 * 3600_000).toISOString(),
      endsAt: new Date(Date.now() + 50 * 3600_000).toISOString(),
      capacity: 10,
      price: 0,
    }),
  },
  'GET /api/organizations/:orgId/invites': { access: 'manager' },
  'POST /api/organizations/:orgId/invites': { access: 'manager', body: () => ({}) },
  'POST /api/organizations/:orgId/invites/:inviteId/revoke': {
    access: 'manager',
    body: () => ({}),
  },
  'POST /api/organizations/:orgId/ledger/expense': {
    access: 'manager',
    body: () => ({ category: 'rent', amount: 1000, description: 'Аренда' }),
  },
  'POST /api/organizations/:orgId/ledger/income': {
    access: 'manager',
    body: () => ({ category: 'donation', amount: 1000, description: 'Донат' }),
  },
  'GET /api/organizations/:orgId/ledger': { access: 'manager' },
  'GET /api/organizations/:orgId/ledger/export': { access: 'manager' },
  // отчёты кабинета (21.2.7): период обязателен, чтобы 403/404 не маскировались 422
  'GET /api/organizations/:orgId/reports': {
    access: 'manager',
    query: '?from=2026-05-01&to=2026-05-31',
  },
  'GET /api/organizations/:orgId/reports/breakdown': {
    access: 'manager',
    query: '?dimension=venue&from=2026-05-01&to=2026-05-31',
  },
  'GET /api/organizations/:orgId/reports/export': {
    access: 'manager',
    query: '?type=finance&from=2026-05-01&to=2026-05-31',
  },
  'POST /api/organizations/:orgId/members/:memberId/approve': {
    access: 'manager',
    body: () => ({}),
  },
  'POST /api/organizations/:orgId/members/:memberId/block': { access: 'manager', body: () => ({}) },
  'PATCH /api/organizations/:orgId/members/:memberId': {
    access: 'owner',
    body: () => ({ role: 'coach' }),
  },
  'POST /api/organizations/:orgId/members/:memberId/reject': {
    access: 'manager',
    body: () => ({}),
  },
  'POST /api/organizations/:orgId/members/:memberId/unblock': {
    access: 'manager',
    body: () => ({}),
  },
  'GET /api/organizations/:orgId/members/excluded': { access: 'manager' },
  'POST /api/organizations/:orgId/members/:memberId/exclude': {
    access: 'manager',
    body: () => ({ reason: 'test' }),
  },
  'PATCH /api/organizations/:orgId/members/:memberId/level': {
    access: 'manager',
    body: () => ({ level: 'v2' }),
  },
  'PATCH /api/organizations/:orgId/members/:memberId/position': {
    access: 'manager',
    body: () => ({ position: 'setter' }),
  },
  // `?stats=1` (21.2.20) — только manager: players-stats.integration.test.ts
  'GET /api/organizations/:orgId/members': { access: 'member' },
  'GET /api/organizations/:orgId/members/me/stats': { access: 'member' },
  'POST /api/organizations/:orgId/members/leave': { access: 'tenant', body: () => ({}) },
  'POST /api/organizations/:orgId/payments/:paymentId/confirm': {
    access: 'manager',
    body: () => ({}),
  },
  'POST /api/organizations/:orgId/payments/:paymentId/reject': {
    access: 'manager',
    body: () => ({}),
  },
  'GET /api/organizations/:orgId/payments/history': { access: 'manager' },
  'GET /api/organizations/:orgId/payments': { access: 'manager' },
  'POST /api/organizations/:orgId/plans/:planId/archive': { access: 'manager', body: () => ({}) },
  'PATCH /api/organizations/:orgId/plans/:planId': {
    access: 'manager',
    body: () => ({ name: 'Renamed plan' }),
  },
  'GET /api/organizations/:orgId/plans': { access: 'member' },
  'POST /api/organizations/:orgId/plans': {
    access: 'manager',
    body: () => ({ name: 'P-4', totalSessions: 4, price: 4000 }),
  },
  // 20.2.2: серии событий — manager (черновики и списание баланса)
  'POST /api/organizations/:orgId/series/preview': { access: 'manager', body: () => seriesBody() },
  // ключ идемпотентности обязателен для создания (решение координатора 2026-10-15)
  'POST /api/organizations/:orgId/series': {
    access: 'manager',
    body: () => ({ ...seriesBody(), idempotencyKey: 'idor-series-0001' }),
  },
  'GET /api/organizations/:orgId/series/:seriesId': { access: 'manager' },
  'PATCH /api/organizations/:orgId/series/:seriesId': {
    access: 'manager',
    query: `?scope=following&from=${SERIES_START}`,
    body: () => ({ capacity: 11 }),
  },
  'POST /api/organizations/:orgId/series/:seriesId/cancel': {
    access: 'manager',
    body: () => ({ from: SERIES_START }),
  },
  // 30.3.2: автозапись на серию — подписка и пропуск дат у участника, лимит — manager
  'GET /api/organizations/:orgId/series/:seriesId/auto-booking': { access: 'member' },
  'PUT /api/organizations/:orgId/series/:seriesId/auto-booking': {
    access: 'member',
    body: () => ({ method: 'cash' }),
  },
  'DELETE /api/organizations/:orgId/series/:seriesId/auto-booking': { access: 'member' },
  'POST /api/organizations/:orgId/series/:seriesId/auto-booking/skip': {
    access: 'member',
    body: (ids) => ({ eventId: ids.seriesEventId, skipped: true }),
  },
  'PUT /api/organizations/:orgId/series/:seriesId/auto-booking-limit': {
    access: 'manager',
    body: () => ({ limit: 4 }),
  },
  // 20.5.2: поиск кабинета — member; платежи и черновики в выдаче — только manager
  'GET /api/organizations/:orgId/search': { access: 'member', query: '?q=secret' },
  // 20.3.4: привязка Telegram-чата и анонс события в чат — manager
  'GET /api/organizations/:orgId/telegram-chat': { access: 'manager' },
  'DELETE /api/organizations/:orgId/telegram-chat': { access: 'manager' },
  'POST /api/organizations/:orgId/telegram-chat/link-code': {
    access: 'manager',
    body: () => ({}),
  },
  'POST /api/organizations/:orgId/telegram-chat/test-message': {
    access: 'manager',
    body: () => ({}),
  },
  'POST /api/organizations/:orgId/events/:eventId/telegram-announce': {
    access: 'manager',
    body: () => ({}),
  },
  'GET /api/organizations/:orgId/settings': { access: 'manager' },
  'PATCH /api/organizations/:orgId/settings': {
    access: 'owner',
    body: () => ({ maxSeatsPerBooking: 2 }),
  },
  // 24.1.1 (D-24): страница группы — читает manager, сохраняет только владелец
  'GET /api/organizations/:orgId/group-page': { access: 'manager' },
  'PUT /api/organizations/:orgId/group-page': {
    access: 'owner',
    body: () => ({
      sections: defaultGroupPageContent().sections,
      metaTitle: 'x',
      metaDescription: null,
    }),
  },
  'POST /api/organizations/:orgId/subscriptions': {
    access: 'member',
    body: (ids) => ({ planId: ids.planId, method: 'cash' }),
  },
  'GET /api/organizations/:orgId/subscriptions/my': { access: 'member' },
  'GET /api/organizations/:orgId/venues': { access: 'member' },
  // 21.2.4: сборы — читают участники (черновики — manager), управляет manager, взнос — свой
  'GET /api/organizations/:orgId/collections': { access: 'member' },
  'POST /api/organizations/:orgId/collections': {
    access: 'manager',
    body: () => ({ title: 'Мячи', targetAmount: 25000 }),
  },
  'GET /api/organizations/:orgId/collections/:collectionId': { access: 'member' },
  'PATCH /api/organizations/:orgId/collections/:collectionId': {
    access: 'manager',
    body: () => ({ title: 'Мячи и сетка' }),
  },
  'POST /api/organizations/:orgId/collections/:collectionId/complete': {
    access: 'manager',
    body: () => ({}),
  },
  'POST /api/organizations/:orgId/collections/:collectionId/cancel': {
    access: 'manager',
    body: () => ({}),
  },
  'POST /api/organizations/:orgId/collections/:collectionId/contributions': {
    access: 'member',
    body: () => ({ amount: 1500, method: 'cash' }),
  },
  'POST /api/organizations/:orgId/collections/:collectionId/contributions/:contributionId/confirm':
    { access: 'manager', body: () => ({}) },
  'POST /api/organizations/:orgId/collections/:collectionId/contributions/:contributionId/reject': {
    access: 'manager',
    body: () => ({}),
  },
  // 21.4.13: тело с ценой за час — отказ по роли и чужой группе не меняет цену (снимок venues)
  'POST /api/organizations/:orgId/venues': {
    access: 'manager',
    body: () => ({ name: 'Зал 2', hourlyPrice: 1550 }),
  },
  // 21.2.11: способы оплаты — читают участники (игрок видит только включённые), правит manager
  'GET /api/organizations/:orgId/payment-methods': { access: 'member' },
  'PATCH /api/organizations/:orgId/payment-methods/:method': {
    access: 'manager',
    body: () => ({ enabled: true, bank: 'Банк', cardLast4: '3214', recipient: 'Иван П.' }),
  },
  // 21.2.16: логотип читают все без входа (решение владельца 2026-11-09), грузит и удаляет manager;
  // короткую ссылку и предпроверку адреса — только owner
  'GET /api/organizations/:orgId/logo': { access: 'public' },
  'POST /api/organizations/:orgId/logo': { access: 'manager', body: () => logoForm() },
  'DELETE /api/organizations/:orgId/logo': { access: 'manager' },
  'PUT /api/organizations/:orgId/short-link': {
    access: 'owner',
    body: (ids) => ({ shortLink: `idor-link-${ids.orgId}` }),
  },
  'GET /api/organizations/:orgId/short-link/availability': {
    access: 'owner',
    query: '?value=idor-free-link',
  },
  // 21.2.13: правка и удаление/архив зала — manager, зал чужой группы недоступен
  'PATCH /api/organizations/:orgId/venues/:venueId': {
    access: 'manager',
    body: () => ({ name: 'Зал переименован', hourlyPrice: 2000 }),
  },
  'DELETE /api/organizations/:orgId/venues/:venueId': { access: 'manager' },
  // 21.2.12: слоты расписания — только manager, слот чужой группы недоступен
  'GET /api/organizations/:orgId/schedule-slots': { access: 'manager' },
  'POST /api/organizations/:orgId/schedule-slots': {
    access: 'manager',
    body: () => ({ weekday: 2, startTime: '19:00', title: 'Вечер', capacity: 10 }),
  },
  'PATCH /api/organizations/:orgId/schedule-slots/:slotId': {
    access: 'manager',
    body: () => ({ title: 'Слот переименован' }),
  },
  'DELETE /api/organizations/:orgId/schedule-slots/:slotId': { access: 'manager' },
  // 21.2.17: передача владения, удаление и восстановление — только owner. Тело удаления нарочно с
  // неверным названием: положительный контроль проходит проверку доступа (422), фикстуры не удаляются
  'GET /api/organizations/:orgId/ownership-transfer': { access: 'owner' },
  'POST /api/organizations/:orgId/ownership-transfer': {
    access: 'owner',
    body: (ids) => ({ recipientMemberId: ids.memberId }),
  },
  'DELETE /api/organizations/:orgId/ownership-transfer': { access: 'owner' },
  'POST /api/organizations/:orgId/delete': {
    access: 'owner',
    body: () => ({ confirmName: 'не то название' }),
  },
  'POST /api/organizations/:orgId/restore': { access: 'owner', body: () => ({}) },
  // 21.2.14: переключатели уведомлений группы — только manager, чужая группа недоступна
  'GET /api/organizations/:orgId/notification-settings': { access: 'manager' },
  'PATCH /api/organizations/:orgId/notification-settings': {
    access: 'manager',
    body: () => ({ reminder_24h: false }),
  },
}

/** Минимальный допустимый квадратный PNG (заголовок IHDR 64x64). */
const PNG_BYTES = pngBytes(64)

function logoForm(): FormData {
  const form = new FormData()
  form.set('file', new Blob([PNG_BYTES], { type: 'image/png' }), 'logo.png')
  return form
}

function seriesBody(extra: Record<string, unknown> = {}) {
  return {
    rule: { freq: 'weekly', weekdays: [3], startDate: SERIES_START, count: 2 },
    template: { title: 'Серия', startTime: '19:00', durationMinutes: 90, capacity: 10, ...extra },
  }
}

interface OrgFixture {
  ids: OrgFixtureIds
  owner: number
  organizer: number
  assistant: number
  player: number
  applicant: number
  marker: string
}

const ENTRIES = Object.entries(ROUTES)

describe('IDOR: org-scoped API contract (19.3.1)', () => {
  let request: Awaited<ReturnType<typeof createTestApi>>
  let A: OrgFixture
  let B: OrgFixture
  let root: number

  const newUser = async (name: string, extra: Partial<typeof users.$inferInsert> = {}) =>
    (
      await db
        .insert(users)
        .values({ email: `${name}-${Math.random()}@idor.test`, name, ...extra })
        .returning()
    )[0]!.id

  async function makeOrg(label: string): Promise<OrgFixture> {
    const marker = `secret-${label}-${Math.random().toString(36).slice(2, 8)}`
    const owner = await newUser(`owner${label}`)
    const organizer = await newUser(`organizer${label}`)
    const assistant = await newUser(`assistant${label}`)
    const player = await newUser(`player${label}`)
    const applicant = await newUser(`applicant${label}`)
    const org = await organizationService.create({ userId: owner }, { name: `Org ${label}` })
    const add = (userId: number, extra: Record<string, unknown> = {}) =>
      memberService.add({ userId: owner }, { organizationId: org.id, userId, ...extra })
    await add(organizer, { role: 'organizer' })
    await add(assistant, { role: 'coach' })
    const playerMember = await add(player)
    await add(applicant, { status: 'pending' })
    const venue = await venueService.create(
      { userId: owner },
      { organizationId: org.id, name: `Зал ${marker}` },
    )
    const ev = await eventService.create({ userId: owner }, org.id, {
      title: `Игра ${marker}`,
      venueId: venue.id,
      startsAt: new Date(Date.now() + 24 * 3600_000),
      endsAt: new Date(Date.now() + 26 * 3600_000),
      capacity: 10,
      price: 1500,
      // событие «по приглашению» (20.1.3): у фикстуры есть приглашение и ожидающий запрос
      joinMode: 'invite',
    })
    const { invite: eventInvite } = await eventInviteService.create(
      { userId: owner },
      org.id,
      ev.id,
    )
    const booking = await bookingService.book({ userId: player }, org.id, ev.id, {
      method: 'cash',
      inviteToken: eventInvite.token,
    })
    // ожидающий запрос игрока фикстуры (игрок уже записан, поэтому строка — напрямую): его отзывает
    // сам автор (20.4.7), решают организаторы
    const [request] = await db
      .insert(eventInviteRequests)
      .values({ organizationId: org.id, eventId: ev.id, userId: player })
      .returning()
    if (!request) throw new Error('request fixture')
    const plan = await planService.create(
      { userId: owner },
      { organizationId: org.id, name: `План ${marker}`, totalSessions: 8, price: 8000 },
    )
    const invite = await inviteService.create({ userId: owner }, { organizationId: org.id })
    const { series, events: seriesDates } = await seriesService.create({ userId: owner }, org.id, {
      ...seriesBody({ venueId: venue.id }),
      template: { ...seriesBody().template, title: `Серия ${marker}`, venueId: venue.id },
      idempotencyKey: `idor-fixture-${label}`,
    })
    // привязанный чат группы (20.3.4): отказы не должны его менять, чужая группа не видит
    const { code: chatCode } = await telegramChatService.issueCode({ userId: owner }, org.id)
    await telegramChatService.claim({
      verdict: 'admin',
      code: chatCode,
      chatId: `-100${Math.floor(1e9 + Math.random() * 9e9)}`,
      chatType: 'supergroup',
      title: `Чат ${marker}`,
      botCanPost: true,
      confirmedByTelegramId: '777',
    })
    const [offer] = await db
      .insert(waitlistOffers)
      .values({
        organizationId: org.id,
        eventId: ev.id,
        bookingId: booking.id,
        seats: 1,
        expiresAt: new Date(Date.now() + 30 * 60_000),
      })
      .returning()
    // слот расписания с залом группы (21.2.12)
    const slot = await scheduleSlotService.create({ userId: owner }, org.id, {
      weekday: 1,
      startTime: '20:00',
      title: `Слот ${marker}`,
      capacity: 12,
      venueId: venue.id,
    })
    // активный сбор с ожидающим взносом игрока (21.2.4)
    const collection = await collectionService.create({ userId: owner }, org.id, {
      title: `Сбор ${marker}`,
      targetAmount: 25_000,
    })
    const { contribution } = await collectionService.contribute(
      { userId: player },
      org.id,
      collection.id,
      {
        amount: 1500,
        method: 'cash',
      },
    )
    // реквизиты перевода с маркером группы: чужая группа их не увидит и не изменит (21.2.11)
    await paymentMethodService.update({ userId: owner }, org.id, 'transfer', {
      bank: `Банк ${marker}`,
      cardLast4: '3214',
      recipient: 'Иван П.',
    })
    // логотип и короткая ссылка группы (21.2.16): чужая группа их не увидит и не изменит
    await organizationBrandingService.setLogo({ userId: owner }, org.id, {
      declaredType: 'image/png',
      data: PNG_BYTES,
    })
    await organizationBrandingService.setShortLink({ userId: owner }, org.id, {
      shortLink: `fixture-${label.toLowerCase()}-${marker.slice(-6)}`,
    })
    return {
      ids: {
        orgId: org.id,
        method: 'transfer',
        venueId: venue.id,
        slotId: slot.id,
        eventId: ev.id,
        bookingId: booking.id,
        memberId: playerMember.id,
        paymentId: booking.paymentId!,
        planId: plan.id,
        inviteId: invite.id,
        requestId: request.id,
        seriesId: series.id,
        seriesEventId: seriesDates[0]!.id,
        offerId: offer!.id,
        collectionId: collection.id,
        contributionId: contribution.id,
      },
      owner,
      organizer,
      assistant,
      player,
      applicant,
      marker,
    }
  }

  /**
   * Состояние всех строк группы, всего журнала и всех пользователей — чтобы доказать, что
   * отказ ничего не изменил (ни в группе, ни в аудите, ни в профилях).
   */
  async function snapshot(orgId: number): Promise<string> {
    const rows = await Promise.all([
      db.select().from(organizations).where(eq(organizations.id, orgId)),
      db.select().from(organizationMembers).where(eq(organizationMembers.organizationId, orgId)),
      db.select().from(venues).where(eq(venues.organizationId, orgId)),
      db.select().from(scheduleSlots).where(eq(scheduleSlots.organizationId, orgId)),
      db.select().from(organizationLogos).where(eq(organizationLogos.organizationId, orgId)),
      db
        .select()
        .from(organizationPaymentMethods)
        .where(eq(organizationPaymentMethods.organizationId, orgId)),
      db.select().from(events).where(eq(events.organizationId, orgId)),
      db.select().from(eventSeries).where(eq(eventSeries.organizationId, orgId)),
      db.select().from(seriesAutoBookings).where(eq(seriesAutoBookings.organizationId, orgId)),
      db.select().from(bookings).where(eq(bookings.organizationId, orgId)),
      db.select().from(waitlistOffers).where(eq(waitlistOffers.organizationId, orgId)),
      db.select().from(payments).where(eq(payments.organizationId, orgId)),
      db.select().from(collections).where(eq(collections.organizationId, orgId)),
      db.select().from(subscriptionPlans).where(eq(subscriptionPlans.organizationId, orgId)),
      db.select().from(subscriptions).where(eq(subscriptions.organizationId, orgId)),
      db.select().from(inviteLinks).where(eq(inviteLinks.organizationId, orgId)),
      db.select().from(eventInviteRequests).where(eq(eventInviteRequests.organizationId, orgId)),
      db.select().from(ledgerEntries).where(eq(ledgerEntries.organizationId, orgId)),
      db
        .select()
        .from(organizationEventBalances)
        .where(eq(organizationEventBalances.organizationId, orgId)),
      db.select().from(eventBalanceEntries).where(eq(eventBalanceEntries.organizationId, orgId)),
      db
        .select()
        .from(eventBalancePurchaseRequests)
        .where(eq(eventBalancePurchaseRequests.organizationId, orgId)),
      db
        .select()
        .from(organizationTelegramChats)
        .where(eq(organizationTelegramChats.organizationId, orgId)),
      db
        .select()
        .from(telegramChatLinkCodes)
        .where(eq(telegramChatLinkCodes.organizationId, orgId)),
      db
        .select()
        .from(organizationOwnershipTransfers)
        .where(eq(organizationOwnershipTransfers.organizationId, orgId)),
      db.select().from(auditLog).orderBy(asc(auditLog.id)),
      db.select().from(users).orderBy(asc(users.id)),
    ])
    return JSON.stringify(rows, (_, v) => (typeof v === 'bigint' ? v.toString() : v))
  }

  // Фикстуры общие для файла: каждый тест доказывает снимком, что отказ ничего не изменил.
  beforeAll(async () => {
    vi.stubEnv('EVENT_INVITE_MODE_ENABLED', 'true')
    vi.stubEnv('COLLECTIONS_ENABLED', 'true')
    request = await createTestApi()
    await db.delete(organizations)
    await db.delete(users)
    A = await makeOrg('A')
    B = await makeOrg('B')
    root = await newUser('root')
    await grantPlatformRole(root)
  }, 60_000)

  it('every route under organizations/[orgId] is in the IDOR table', async () => {
    await assertRouteTableComplete(ROUTES)
  })

  it.each(ENTRIES.filter(([, spec]) => spec.access !== 'public'))(
    '%s: member of another group (any role) gets 403 and nothing changes',
    async (key, spec) => {
      const { method, route } = splitRouteKey(key)
      const before = await snapshot(A.ids.orgId)
      for (const user of [B.owner, B.organizer, B.player, root]) {
        const res = await request(method, buildPath(route, A.ids) + (spec.query ?? ''), {
          user,
          body: spec.body?.(A.ids),
        })
        expect(res.status, `${key} as outsider ${user}`).toBe(403)
        expect((res.body as { data?: { code?: string } }).data?.code).toBe('permission.not_member')
        expect(res.text).not.toContain(A.marker)
      }
      expect(await snapshot(A.ids.orgId)).toBe(before)
    },
  )

  it.each(ENTRIES.filter(([key]) => hasRouteParams(splitRouteKey(key).route)))(
    '%s: own-group path with another group resource id → 403/404, other group untouched',
    async (key, spec) => {
      const { method, route } = splitRouteKey(key)
      const before = await snapshot(B.ids.orgId)
      // owner — максимальная роль в своей группе: если он не достаёт чужой ресурс, не достанет никто
      const res = await request(method, buildPath(route, A.ids, B.ids) + (spec.query ?? ''), {
        user: A.owner,
        body: spec.body?.(B.ids),
      })
      expectDenied(res, key, [B.marker])
      expect(await snapshot(B.ids.orgId)).toBe(before)
    },
  )

  it.each(ENTRIES.filter(([, spec]) => spec.access !== 'tenant' && spec.access !== 'public'))(
    '%s: role below the matrix minimum is denied with 403',
    async (key, spec) => {
      const { method, route } = splitRouteKey(key)
      const below: number[] =
        spec.access === 'member'
          ? [A.applicant]
          : spec.access === 'manager'
            ? [A.applicant, A.player, A.assistant]
            : [A.applicant, A.player, A.assistant, A.organizer]
      const before = await snapshot(A.ids.orgId)
      for (const user of below) {
        const res = await request(method, buildPath(route, A.ids) + (spec.query ?? ''), {
          user,
          body: spec.body?.(A.ids),
        })
        expect(res.status, `${key} as user ${user}`).toBe(403)
      }
      expect(await snapshot(A.ids.orgId)).toBe(before)
    },
  )

  // 21.2.16: логотип публичен (решение владельца 2026-11-09): без входа отдаётся логотип именно
  // запрошенной группы; нет логотипа, нет группы и неверный id неразличимы (404); изменяют только manager
  it('public logo: anonymous reads exactly the requested group, misses are one 404', async () => {
    const a = await request('GET', `/api/organizations/${A.ids.orgId}/logo`)
    const b = await request('GET', `/api/organizations/${B.ids.orgId}/logo`)
    expect(a.status).toBe(200)
    expect(a.headers.get('content-type')).toBe('image/png')
    expect(a.headers.get('x-content-type-options')).toBe('nosniff')
    expect(a.headers.get('content-security-policy')).toContain('sandbox')
    expect(a.headers.get('cache-control')).toContain('public')
    expect(Buffer.compare(a.bytes, PNG_BYTES)).toBe(0)
    expect(b.status).toBe(200)
    await organizationBrandingService.removeLogo({ userId: B.owner }, B.ids.orgId)
    const noLogo = await request('GET', `/api/organizations/${B.ids.orgId}/logo`)
    const missing = await request('GET', '/api/organizations/2147483000/logo')
    const garbage = await request('GET', '/api/organizations/abc/logo')
    for (const res of [noLogo, missing, garbage]) {
      expect(res.status).toBe(404)
      expect(res.text).toBe(noLogo.text)
    }
    // изменять анонимно нельзя
    for (const method of ['POST', 'DELETE'] as const) {
      const res = await request(method, `/api/organizations/${A.ids.orgId}/logo`, {
        body: method === 'POST' ? logoForm() : undefined,
      })
      expect(res.status).toBe(401)
    }
    // обычный игрок чужой группы не может ни загрузить, ни удалить
    const foreign = await request('DELETE', `/api/organizations/${A.ids.orgId}/logo`, {
      user: B.owner,
    })
    expect(foreign.status).toBe(403)
    expect((await request('GET', `/api/organizations/${A.ids.orgId}/logo`)).status).toBe(200)
    await organizationBrandingService.setLogo({ userId: B.owner }, B.ids.orgId, {
      declaredType: 'image/png',
      data: PNG_BYTES,
    })
  })

  // 20.5.2: поиск по маркеру чужой группы ничего не находит, по своему — находит; игрок не видит платежи
  it('search: finds only own-group data and keeps payments manager-only', async () => {
    const own = await request('GET', `/api/organizations/${A.ids.orgId}/search?q=${A.marker}`, {
      user: A.owner,
    })
    expect(own.status).toBe(200)
    const ownData = own.body as { events: { items: unknown[] }; payments: unknown }
    expect(ownData.events.items.length).toBeGreaterThan(0)
    expect(ownData.payments).not.toBeNull()
    const foreign = await request('GET', `/api/organizations/${A.ids.orgId}/search?q=${B.marker}`, {
      user: A.owner,
    })
    expect(foreign.status).toBe(200)
    const foreignData = foreign.body as {
      players: { items: unknown[] }
      events: { items: unknown[] }
      payments: { items: unknown[] }
    }
    expect(foreignData.players.items).toEqual([])
    expect(foreignData.events.items).toEqual([])
    expect(foreignData.payments.items).toEqual([])
    const asPlayer = await request(
      'GET',
      `/api/organizations/${A.ids.orgId}/search?q=${A.marker}`,
      {
        user: A.player,
      },
    )
    expect(asPlayer.status).toBe(200)
    expect((asPlayer.body as { payments: unknown }).payments).toBeNull()
  })

  it.each([
    [
      'events.post with venue of another group',
      'POST',
      '/events',
      (b: OrgFixtureIds) => ({
        title: 'X',
        venueId: b.venueId,
        startsAt: new Date(Date.now() + 48 * 3600_000).toISOString(),
        endsAt: new Date(Date.now() + 50 * 3600_000).toISOString(),
        capacity: 5,
        price: 0,
      }),
    ],
    [
      'subscriptions.post with plan of another group',
      'POST',
      '/subscriptions',
      (b: OrgFixtureIds) => ({ planId: b.planId, method: 'cash' }),
    ],
    [
      'ledger.expense with event of another group',
      'POST',
      '/ledger/expense',
      (b: OrgFixtureIds) => ({
        category: 'rent',
        amount: 1000,
        description: 'Аренда',
        eventId: b.eventId,
      }),
    ],
    [
      'ledger.income with event of another group',
      'POST',
      '/ledger/income',
      (b: OrgFixtureIds) => ({
        category: 'donation',
        amount: 1000,
        description: 'Донат',
        eventId: b.eventId,
      }),
    ],
    [
      'series.preview with venue of another group',
      'POST',
      '/series/preview',
      (b: OrgFixtureIds) => seriesBody({ venueId: b.venueId }),
    ],
    [
      'series.post with venue of another group',
      'POST',
      '/series',
      (b: OrgFixtureIds) => ({
        ...seriesBody({ venueId: b.venueId }),
        idempotencyKey: 'idor-foreign-0001',
      }),
    ],
    [
      'attendance with booking of another group',
      'POST',
      '/events/:eventId/attendance',
      (b: OrgFixtureIds) => ({ marks: [{ bookingId: b.bookingId, attended: false }] }),
    ],
    [
      'attendance (PATCH) with booking of another group',
      'PATCH',
      '/events/:eventId/attendance',
      (b: OrgFixtureIds) => ({ marks: [{ bookingId: b.bookingId, status: 'no_show' }] }),
    ],
  ] as const)(
    'foreign id in body: %s is rejected and changes nothing',
    async (_label, method, suffix, body) => {
      const beforeA = await snapshot(A.ids.orgId)
      const beforeB = await snapshot(B.ids.orgId)
      const res = await request(method, buildPath(`/api/organizations/:orgId${suffix}`, A.ids), {
        user: A.owner,
        body: body(B.ids),
      })
      expect(res.status, res.text.slice(0, 200)).toBeGreaterThanOrEqual(400)
      expect(res.status).toBeLessThan(500)
      expect(res.text).not.toContain(B.marker)
      expect(await snapshot(A.ids.orgId)).toBe(beforeA)
      expect(await snapshot(B.ids.orgId)).toBe(beforeB)
    },
  )

  // 21.4.13: цена за час — чужой зал через свою группу не меняется, игрок не правит, неверная
  // цена — 422 без записи; владелец своей группы сохраняет и сбрасывает цену
  it('venue hourly price: foreign venue, player and invalid values change nothing', async () => {
    const foreignPath = `/api/organizations/${A.ids.orgId}/venues/${B.ids.venueId}`
    const ownPath = `/api/organizations/${A.ids.orgId}/venues/${A.ids.venueId}`
    const priceOf = async (id: number) =>
      (await db.select().from(venues).where(eq(venues.id, id)))[0]!.hourlyPrice
    const beforeB = await priceOf(B.ids.venueId)

    const foreign = await request('PATCH', foreignPath, {
      user: A.owner,
      body: { hourlyPrice: 1 },
    })
    expect(foreign.status).toBe(404)
    expect(await priceOf(B.ids.venueId)).toBe(beforeB)

    const asPlayer = await request('PATCH', ownPath, { user: A.player, body: { hourlyPrice: 1 } })
    expect(asPlayer.status).toBe(403)
    expect(await priceOf(A.ids.venueId)).toBeNull()

    for (const hourlyPrice of [-1, 15.5, 10_000_001, '1500']) {
      const bad = await request('PATCH', ownPath, { user: A.owner, body: { hourlyPrice } })
      expect(bad.status, String(hourlyPrice)).toBe(422)
    }
    expect(await priceOf(A.ids.venueId)).toBeNull()

    const ok = await request('PATCH', ownPath, { user: A.owner, body: { hourlyPrice: 1550 } })
    expect(ok.status).toBe(200)
    expect((ok.body as { venue: { hourlyPrice: number } }).venue.hourlyPrice).toBe(1550)
    const list = await request('GET', `/api/organizations/${A.ids.orgId}/venues`, {
      user: A.player,
    })
    expect(
      (list.body as { venues: { id: number; hourlyPrice: number | null }[] }).venues.find(
        (v) => v.id === A.ids.venueId,
      )?.hourlyPrice,
    ).toBe(1550)
    const cleared = await request('PATCH', ownPath, { user: A.owner, body: { hourlyPrice: null } })
    expect((cleared.body as { venue: { hourlyPrice: null } }).venue.hourlyPrice).toBeNull()
  })

  // Положительный контроль: минимальная роль из матрицы с тем же телом проходит проверку
  // доступа. Иначе отказы выше могли бы быть ложными (сломанный путь или тело тоже дают 403/404).
  // Своя свежая группа на каждый роут: мутации не портят общие фикстуры A/B.
  it.each(ENTRIES)(
    '%s: minimum role passes the access check (positive control)',
    async (key, spec) => {
      const { method, route } = splitRouteKey(key)
      const C = await makeOrg(`C${Math.random().toString(36).slice(2, 6)}`)
      const user = {
        tenant: C.applicant,
        member: C.player,
        manager: C.organizer,
        owner: C.owner,
        public: undefined,
      }[spec.access]
      const res = await request(method, buildPath(route, C.ids) + (spec.query ?? ''), {
        user,
        body: spec.body?.(C.ids),
      })
      expect(
        [401, 403, 404],
        `${key} as ${spec.access} → ${res.status} ${res.text.slice(0, 200)}`,
      ).not.toContain(res.status)
      expect(res.status, `${key} → ${res.text.slice(0, 200)}`).toBeLessThan(500)
    },
    20_000,
  )

  afterAll(async () => {
    vi.unstubAllEnvs()
    await db.delete(organizations)
    await db.delete(users)
    await closeDb()
  })
})

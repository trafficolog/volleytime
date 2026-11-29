import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { bookingMethodEnum, bookings } from './bookings'
import { eventSeries } from './event-series'
import { events } from './events'
import { organizations } from './organizations'
import { subscriptions } from './subscriptions'
import { users } from './users'

/**
 * Автозапись игрока на серию (30.3.2, M-30): игрок подписан — при открытии записи на дату серии
 * запись создаётся до общей очереди тем же путём, что ручная (`bookingService.book`, тот же способ
 * оплаты и абонемент). Порядок подписки (`created_at`, `id`) — приоритет при лимите серии
 * (`event_series.auto_booking_limit`). Отписка удаляет строку; созданные записи остаются обычными.
 */
export const seriesAutoBookings = pgTable(
  'series_auto_bookings',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    seriesId: integer('series_id')
      .notNull()
      .references(() => eventSeries.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    method: bookingMethodEnum('method').notNull(),
    subscriptionId: integer('subscription_id').references(() => subscriptions.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('series_auto_bookings_series_user_uniq').on(t.seriesId, t.userId),
    index('series_auto_bookings_series_order_idx').on(t.seriesId, t.createdAt, t.id),
    index('series_auto_bookings_user_idx').on(t.userId),
  ],
)

/**
 * Итог даты серии для подписки (30.3.2), одна строка на подписку и дату — она же защищает от
 * повторной автозаписи (повторный проход, повторное открытие, параллельная ручная запись — под
 * advisory-lock события). `booked` — автозапись создала запись `booking_id`; `skipped` — игрок
 * пропустил дату («Пропустить»: до открытия дата не обрабатывается, после — автозапись снимается без
 * штрафа, пока запись не закрыта; `booking_id` снятой записи остаётся); `failed` — запись не создана
 * (`reason` — код ошибки сервиса записи). Нет строки — дата ещё не обработана. Лимит серии
 * считается по строкам с `booking_id`: сколько автозаписей на дату уже создано.
 */
export const seriesAutoBookingDates = pgTable(
  'series_auto_booking_dates',
  {
    autoBookingId: integer('auto_booking_id')
      .notNull()
      .references(() => seriesAutoBookings.id, { onDelete: 'cascade' }),
    eventId: integer('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    state: text('state').notNull(),
    bookingId: integer('booking_id').references(() => bookings.id, { onDelete: 'set null' }),
    reason: text('reason'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.autoBookingId, t.eventId] }),
    index('series_auto_booking_dates_event_idx').on(t.eventId),
    check(
      'series_auto_booking_dates_state_chk',
      sql`${t.state} IN ('skipped', 'booked', 'failed')`,
    ),
  ],
)

export type SeriesAutoBooking = typeof seriesAutoBookings.$inferSelect
export type SeriesAutoBookingDate = typeof seriesAutoBookingDates.$inferSelect

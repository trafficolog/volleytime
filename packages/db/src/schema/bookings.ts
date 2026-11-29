import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  serial,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core'

import { events } from './events'
import { inviteLinks } from './invite-links'
import { organizations } from './organizations'
import { subscriptions } from './subscriptions'
import { users } from './users'

export const bookingStatusEnum = pgEnum('booking_status', [
  'pending_payment',
  'confirmed',
  'waitlisted',
  'attended',
  'no_show',
  'cancelled',
])

/** Посещение места записи (30.2.1, P-19): «опоздал» — тоже посещение. */
export const attendanceMarkEnum = pgEnum('attendance_mark', ['attended', 'late', 'no_show'])
/** Откуда отметка: вручную, «пришёл без записи», автоматический no-show планировщика. */
export const attendanceSourceEnum = pgEnum('attendance_source', ['manual', 'walk_in', 'auto'])

export const bookingMethodEnum = pgEnum('booking_method', [
  'subscription',
  'cash',
  'transfer',
  'online',
  'free',
])

export const bookings = pgTable(
  'bookings',
  {
    id: serial('id').primaryKey(),
    eventId: integer('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    organizationId: integer('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    status: bookingStatusEnum('status').notNull(),
    method: bookingMethodEnum('method').notNull(),
    subscriptionId: integer('subscription_id').references(() => subscriptions.id, {
      onDelete: 'set null',
    }),
    // FK → payments(id) ON DELETE SET NULL добавлен SQL-миграцией 0014 (цикл импортов bookings↔payments)
    paymentId: integer('payment_id'),
    allocatedAmount: integer('allocated_amount'), // immutable minor units after split settlement
    // места записи (20.1.2, ADR v3): seats — места в своём статусе (основа или очередь целиком),
    // waitlist_seats — ещё места в очереди у записи в основе; incarnation растёт при реактивации
    // отменённой записи (триггер БД), платежи прошлых воплощений не «живые»
    seats: integer('seats').notNull().default(1),
    waitlistSeats: integer('waitlist_seats').notNull().default(0),
    incarnation: integer('incarnation').notNull().default(1),
    // приглашение, по которому создана запись (20.1.3); у записей на событие `open` — NULL
    inviteId: integer('invite_id').references(() => inviteLinks.id, { onDelete: 'set null' }),
    // посещаемость (30.2.1): отметка по каждому месту, автор и источник последней отметки;
    // `status` остаётся сводной осью (attended — хотя бы одно место пришло, иначе no_show)
    attendanceSeats: attendanceMarkEnum('attendance_seats').array(),
    attendanceMarkedByUserId: integer('attendance_marked_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    attendanceMarkedAt: timestamp('attendance_marked_at', { withTimezone: true }),
    attendanceSource: attendanceSourceEnum('attendance_source'),
    bookedAt: timestamp('booked_at', { withTimezone: true }).notNull().defaultNow(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('bookings_event_user_unique').on(t.eventId, t.userId),
    index('bookings_event_status_idx').on(t.eventId, t.status),
    index('bookings_user_idx').on(t.userId),
    index('bookings_waitlist_order_idx').on(t.eventId, t.bookedAt),
    check(
      'bookings_allocated_amount_positive',
      sql`${t.allocatedAmount} IS NULL OR ${t.allocatedAmount} > 0`,
    ),
    check('bookings_seats_positive', sql`${t.seats} >= 1`),
    check('bookings_waitlist_seats_non_negative', sql`${t.waitlistSeats} >= 0`),
    check(
      'bookings_waitlist_seats_status',
      sql`${t.waitlistSeats} = 0 OR ${t.status} IN ('confirmed', 'pending_payment')`,
    ),
    check('bookings_incarnation_positive', sql`${t.incarnation} >= 1`),
    check(
      'bookings_attendance_seats_chk',
      sql`${t.attendanceSeats} IS NULL OR cardinality(${t.attendanceSeats}) >= 1`,
    ),
  ],
)

export type Booking = typeof bookings.$inferSelect
export type NewBooking = typeof bookings.$inferInsert

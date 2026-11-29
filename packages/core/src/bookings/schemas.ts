import { z } from 'zod'

export const BookInput = z.object({
  method: z.enum(['subscription', 'cash', 'transfer', 'online', 'free']),
  subscriptionId: z.number().int().positive().optional(),
  /** Места в записи (20.1.2); верхняя граница — `organizations.max_seats_per_booking` (CHECK 1..10). */
  seats: z.number().int().min(1).max(10).default(1),
  /** Явное согласие игрока: места сверх свободных — в очередь («часть в основу, часть в очередь»). */
  allowWaitlist: z.boolean().default(false),
  /** Токен личного приглашения на событие `invite` (20.1.3, startapp `event_<id>_<token>`). */
  inviteToken: z.string().min(1).max(64).optional(),
})
export type BookInput = z.input<typeof BookInput>

/** PATCH …/bookings/{id}: новое общее число мест записи (основа + очередь), 20.1.2. */
export const ChangeSeatsInput = z.object({ seats: z.number().int().min(1).max(10) }).strict()
export type ChangeSeatsInput = z.input<typeof ChangeSeatsInput>

export const AttendanceInput = z
  .array(z.object({ bookingId: z.number().int().positive(), attended: z.boolean() }))
  .min(1)
  .max(500)

/** Отметка места (30.2.1, P-19): «опоздал» — тоже посещение. */
export const AttendanceMark = z.enum(['attended', 'late', 'no_show'])
export type AttendanceMark = z.infer<typeof AttendanceMark>

/**
 * PATCH …/events/{id}/attendance (30.2.1): `marks` — записи события (статус всей записи или по
 * местам), `walkIns` — «пришёл без записи» (участник группы, запись задним числом).
 */
export const SaveAttendanceInput = z
  .object({
    marks: z
      .array(
        z.union([
          z.object({ bookingId: z.number().int().positive(), status: AttendanceMark }).strict(),
          z
            .object({
              bookingId: z.number().int().positive(),
              seats: z.array(AttendanceMark).min(1).max(10),
            })
            .strict(),
        ]),
      )
      .max(500)
      .default([]),
    walkIns: z
      .array(
        z
          .object({
            userId: z.number().int().positive(),
            status: z.enum(['attended', 'late']).default('attended'),
            seats: z.number().int().min(1).max(10).optional(),
          })
          .strict(),
      )
      .max(100)
      .default([]),
  })
  .strict()
  .refine((v) => v.marks.length + v.walkIns.length > 0, 'At least one mark is required')
  .refine(
    (v) => new Set(v.marks.map((m) => m.bookingId)).size === v.marks.length,
    'Duplicate bookingId',
  )
  .refine(
    (v) => new Set(v.walkIns.map((w) => w.userId)).size === v.walkIns.length,
    'Duplicate userId',
  )
export type SaveAttendanceInput = z.input<typeof SaveAttendanceInput>

export const PageInput = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
})

import {
  attendanceService,
  canManageContent,
  eventService,
  requireCanCoachEvent,
} from '@volley-time/core'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['bookings'],
    summary: 'Сохранить посещаемость события (пакетно)',
    description:
      'Отметки «пришёл / опоздал / не пришёл» по записи или по каждому месту и «пришёл без записи» ' +
      '(30.2.1, P-19). Владелец и организатор; тренер — только событий, где он назначен. Открыто с ' +
      'начала события до +24 ч, позже — только владелец и организатор. Пакет атомарный; повторная ' +
      'отметка перезаписывает места и автора; в журнал пишется attendance.saved. Деньги не меняются.',
    parameters: [
      { in: 'path', name: 'orgId', required: true, schema: { type: 'integer' } },
      { in: 'path', name: 'eventId', required: true, schema: { type: 'integer' } },
    ],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              marks: {
                type: 'array',
                maxItems: 500,
                items: {
                  type: 'object',
                  required: ['bookingId'],
                  properties: {
                    bookingId: { type: 'integer' },
                    status: { type: 'string', enum: ['attended', 'late', 'no_show'] },
                    seats: {
                      type: 'array',
                      items: { type: 'string', enum: ['attended', 'late', 'no_show'] },
                      description: 'по месту; длина = числу мест записи (вместо status)',
                    },
                  },
                },
              },
              walkIns: {
                type: 'array',
                maxItems: 100,
                items: {
                  type: 'object',
                  required: ['userId'],
                  properties: {
                    userId: { type: 'integer' },
                    status: { type: 'string', enum: ['attended', 'late'], default: 'attended' },
                    seats: { type: 'integer', minimum: 1, maximum: 10 },
                  },
                },
                description:
                  'пришёл без записи: активный участник без записи, с отменённой или из листа ожидания',
              },
            },
          },
        },
      },
    },
    responses: {
      200: {
        description:
          '{ saved, bookings: [{ bookingId, userId, status, attendance: { seats, source, markedAt } }] }',
      },
      401: { description: 'Нет сессии' },
      403: {
        description:
          'Не управляющий и не тренер события (forbidden.coach_event); тренеру после +24 ч ' +
          '(booking.attendance_window_closed)',
      },
      404: {
        description: 'Событие или запись не этой группы (event.not_found, booking.not_found)',
      },
      409: { description: '«Без записи» для уже записанного (booking.already_booked)' },
      422: {
        description:
          'До начала события (booking.attendance_too_early); событие отменено или запись не ' +
          'отмечается (booking.event_not_bookable, в деталях bookingId записи); не участник группы (booking.walk_in_not_member); ' +
          'тело не по схеме (validation_failed)',
      },
    },
  },
})

/** Посещаемость пакетом (30.2.1): права — роль в группе ∪ роль на событии (30.1.1). */
export default defineApiHandler(async (event) => {
  const member = event.context.member ?? null
  const ctx = createServiceContextFromEvent(event)
  const orgId = event.context.organization!.id
  const eventId = Number(getRouterParam(event, 'eventId'))
  const ev = await eventService.getById(ctx, eventId)
  if (ev.organizationId !== orgId) {
    throw createError({ statusCode: 404, statusMessage: 'Event not found' })
  }
  requireCanCoachEvent(member, ev)
  const body = await readBody(event)
  return attendanceService.save(ctx, orgId, eventId, body ?? {}, {
    manager: canManageContent(member),
  })
})

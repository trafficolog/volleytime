import { listCoachEvents } from '@volley-time/core'

defineRouteMeta({
  openAPI: {
    tags: ['me'],
    summary: 'Мои тренировки',
    description:
      '30.1.3 (M-25): события, где я тренер, в группах, где я действующий участник; без черновиков ' +
      'и отменённых, идущее событие — до конца. Состав и посещаемость без сумм. `from` — с какого ' +
      'момента (по умолчанию сейчас), `organizationId` — одна группа.',
    parameters: [
      { in: 'query', name: 'from', schema: { type: 'string', format: 'date-time' } },
      { in: 'query', name: 'organizationId', schema: { type: 'integer' } },
    ],
    responses: {
      200: {
        description:
          '{ events: [{ id, organizationId, title, startsAt, endsAt, status, capacity, taken, ' +
          'locationText, venue }] }',
      },
      401: { description: 'Нет сессии' },
      422: { description: 'Неверный from или organizationId' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requireAuth(event)
  return { events: await listCoachEvents({ userId: user.id }, getQuery(event)) }
})

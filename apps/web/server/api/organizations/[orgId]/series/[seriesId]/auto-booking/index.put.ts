import { requireOrgMember, seriesAutoBookingService } from '@volley-time/core'

defineRouteMeta({
  openAPI: {
    tags: ['events'],
    summary: 'Включить автозапись на серию',
    description:
      'M-30, 30.3.2: подписка текущего игрока или смена способа оплаты. При открытии записи на ' +
      'дату запись создаётся до общей очереди тем же сервисом, что ручная (POST …/events/{id}/bookings); ' +
      'уже открытые даты записываются сразу. Подписчики — по порядку подписки в пределах лимита ' +
      'организатора; без свободного места в лист ожидания не ставит. Участник группы.',
    parameters: [
      { in: 'path', name: 'orgId', required: true, schema: { type: 'integer' } },
      { in: 'path', name: 'seriesId', required: true, schema: { type: 'integer' } },
    ],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['method'],
            properties: {
              method: { type: 'string', enum: ['subscription', 'cash', 'transfer', 'free'] },
              subscriptionId: { type: 'integer', description: 'Свой абонемент этой группы' },
            },
          },
        },
      },
    },
    responses: {
      200: { description: '{ seriesId, enabled, limit, subscription, dates }' },
      401: { description: 'Нет сессии' },
      403: { description: 'Не участник группы; абонементы выключены' },
      404: {
        description:
          'Серия не найдена (series.not_found); абонемент не свой (subscription.not_found)',
      },
      409: { description: 'Организатор не включил автозапись (series.auto_booking_disabled)' },
      422: { description: 'Неверное тело (validation_failed)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  requireOrgMember(event.context.member ?? null)
  const seriesId = pathId(getRouterParam(event, 'seriesId'))
  const body = await readBody(event)
  const ctx = createServiceContextFromEvent(event)
  return withNotifications((notifications) =>
    seriesAutoBookingService.subscribe(
      { ...ctx, notifications },
      event.context.organization!.id,
      seriesId,
      body,
    ),
  )
})

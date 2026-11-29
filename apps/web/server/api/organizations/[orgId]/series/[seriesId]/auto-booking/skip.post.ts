import { requireOrgMember, seriesAutoBookingService } from '@volley-time/core'

defineRouteMeta({
  openAPI: {
    tags: ['events'],
    summary: 'Пропустить или вернуть дату автозаписи',
    description:
      'M-30, 30.3.2: skipped=true — «Пропустить»: до открытия дата не обрабатывается, после ' +
      'автозаписи запись снимается без штрафа (без запрета и срока отмены группы), пока запись на ' +
      'дату не закрыта. skipped=false — «Вернуть»: открытая дата записывается сразу в пределах ' +
      'лимита. Участник группы со своей подпиской.',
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
            required: ['eventId', 'skipped'],
            properties: { eventId: { type: 'integer' }, skipped: { type: 'boolean' } },
          },
        },
      },
    },
    responses: {
      200: { description: '{ seriesId, enabled, limit, subscription, dates }' },
      401: { description: 'Нет сессии' },
      403: { description: 'Не участник группы' },
      404: {
        description: 'Серия не найдена (series.not_found); дата не этой серии (event.not_found)',
      },
      409: {
        description:
          'Нет подписки (series.auto_booking_not_subscribed); запись на дату закрыта ' +
          '(series.auto_booking_closed)',
      },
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
    seriesAutoBookingService.setDateSkipped(
      { ...ctx, notifications },
      event.context.organization!.id,
      seriesId,
      body,
    ),
  )
})

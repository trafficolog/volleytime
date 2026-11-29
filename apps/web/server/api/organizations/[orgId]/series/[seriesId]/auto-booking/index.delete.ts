import { requireOrgMember, seriesAutoBookingService } from '@volley-time/core'

defineRouteMeta({
  openAPI: {
    tags: ['events'],
    summary: 'Выключить автозапись на серию',
    description:
      'M-30, 30.3.2: отписка текущего игрока. Уже созданные записи остаются обычными записями. ' +
      'Повтор безопасен. Участник группы.',
    parameters: [
      { in: 'path', name: 'orgId', required: true, schema: { type: 'integer' } },
      { in: 'path', name: 'seriesId', required: true, schema: { type: 'integer' } },
    ],
    responses: {
      200: { description: '{ seriesId, enabled, limit, subscription, dates }' },
      401: { description: 'Нет сессии' },
      403: { description: 'Не участник группы' },
      404: { description: 'Серия не найдена в этой группе (series.not_found)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  requireOrgMember(event.context.member ?? null)
  const seriesId = pathId(getRouterParam(event, 'seriesId'))
  return seriesAutoBookingService.unsubscribe(
    createServiceContextFromEvent(event),
    event.context.organization!.id,
    seriesId,
  )
})

import { requireOrgMember, seriesAutoBookingService } from '@volley-time/core'

defineRouteMeta({
  openAPI: {
    tags: ['events'],
    summary: 'Моя автозапись на серию',
    description:
      'M-30, 30.3.2: включена ли автозапись (лимит организатора), моя подписка и ближайшие даты ' +
      'серии с итогом: pending — не обработана (limitReached — лимит исчерпан, остаётся обычная ' +
      'запись), booked, skipped, failed (reason — код отказа записи). Участник группы.',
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
  return seriesAutoBookingService.getMine(
    createServiceContextFromEvent(event),
    event.context.organization!.id,
    seriesId,
  )
})

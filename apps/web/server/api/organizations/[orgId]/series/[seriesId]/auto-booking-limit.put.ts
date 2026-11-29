import { requireCanManageContent, seriesAutoBookingService } from '@volley-time/core'

defineRouteMeta({
  openAPI: {
    tags: ['events'],
    summary: 'Лимит автозаписей серии',
    description:
      'M-30, 30.3.2: сколько подписчиков (по порядку подписки) получают место на каждую дату при ' +
      'открытии записи; остальные записываются как все. limit=null выключает автозапись, подписки ' +
      'сохраняются. Владелец и организатор.',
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
            required: ['limit'],
            properties: { limit: { type: 'integer', minimum: 1, maximum: 500, nullable: true } },
          },
        },
      },
    },
    responses: {
      200: { description: '{ limit, subscribers }' },
      401: { description: 'Нет сессии' },
      403: { description: 'Роль ниже организатора (forbidden.manage_content)' },
      404: { description: 'Серия не найдена в этой группе (series.not_found)' },
      422: { description: 'Неверное тело (validation_failed)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  requireCanManageContent(event.context.member ?? null)
  const seriesId = pathId(getRouterParam(event, 'seriesId'))
  const body = await readBody(event)
  return seriesAutoBookingService.setLimit(
    createServiceContextFromEvent(event),
    event.context.organization!.id,
    seriesId,
    body,
  )
})

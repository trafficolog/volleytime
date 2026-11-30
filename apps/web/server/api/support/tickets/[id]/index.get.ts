import { supportService } from '@volley-time/core'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['support'],
    summary: 'Обращение и его сообщения',
    description:
      '29.1.1 (P-22): автору или владельцу группы обращения. Внутренние заметки не отдаются, ' +
      'имена сотрудников скрыты. Чужое или несуществующее обращение — одинаковый 404.',
    parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'integer' } }],
    responses: {
      200: { description: 'SupportTicketDetail' },
      401: { description: 'Нет сессии' },
      404: { description: 'Обращение не найдено (support.ticket_not_found)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requireAuth(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  return supportService.get({ userId: user.id }, pathId(getRouterParam(event, 'id')))
})

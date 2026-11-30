import { supportService } from '@volley-time/core'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['support'],
    summary: 'Мои обращения или обращения группы',
    description:
      '29.1.1 (P-22): по умолчанию (mine=1) — обращения вошедшего автора; org={id} — обращения ' +
      'группы, только её владельцу (иначе 403). Внутренние заметки и исполнитель не отдаются. ' +
      'До 100 записей, свежие сверху.',
    parameters: [
      { in: 'query', name: 'mine', schema: { type: 'string', enum: ['1'] } },
      { in: 'query', name: 'org', schema: { type: 'integer' } },
    ],
    responses: {
      200: { description: 'SupportTicketList: { items }' },
      401: { description: 'Нет сессии' },
      403: { description: 'Не владелец группы (support.organization_unavailable)' },
      422: { description: 'Неверный запрос (validation_failed)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requireAuth(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  return supportService.list({ userId: user.id }, getQuery(event))
})

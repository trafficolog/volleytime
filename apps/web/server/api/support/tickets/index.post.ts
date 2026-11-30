import { supportService } from '@volley-time/core'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['support'],
    summary: 'Создать обращение в поддержку',
    description:
      '29.1.1 (P-22): обращение вошедшего пользователя с первым сообщением. Номер S-NNNN, статус ' +
      'new, срок первого ответа — 4 рабочих часа поддержки (Europe/Minsk). organizationId — ' +
      'группа, где автор активный участник (иначе 403); роль автора берётся из членства. ' +
      'Повторная отправка с тем же clientKey возвращает уже созданное обращение.',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['topic', 'body', 'channel'],
            properties: {
              topic: { type: 'string', maxLength: 120 },
              body: { type: 'string', maxLength: 4000 },
              channel: { type: 'string', enum: ['mini_app', 'cabinet', 'bot', 'help_site'] },
              organizationId: { type: 'integer', nullable: true },
              clientKey: { type: 'string', maxLength: 64 },
            },
          },
        },
      },
    },
    responses: {
      200: { description: 'SupportTicketDetail (без внутренних заметок)' },
      401: { description: 'Нет сессии' },
      403: { description: 'Группа недоступна (support.organization_unavailable)' },
      422: { description: 'Неверный запрос (validation_failed)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requireAuth(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  return supportService.create({ userId: user.id }, (await readBody(event)) ?? {})
})

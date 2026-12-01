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
              topic: { type: 'string' },
              body: { type: 'string' },
              channel: { type: 'string', enum: ['mini_app', 'cabinet', 'bot', 'help_site'] },
              organizationId: { type: 'integer' },
              clientKey: { type: 'string' },
              attachments: {
                type: 'array',
                maxItems: 3,
                items: { type: 'integer' },
                description: 'id своих загрузок из POST /api/support/uploads (29.1.3)',
              },
              context: {
                type: 'object',
                description:
                  'Контекст из приложения (29.1.3): eventId и subscriptionId — из GET ' +
                  '/api/support/context, screen, appVersion, platform (telegram | browser). Роль и ' +
                  'группа — с сервера; снимок не меняется (support.context_invalid — 422).',
                properties: {
                  eventId: { type: 'integer' },
                  subscriptionId: { type: 'integer' },
                  screen: { type: 'string' },
                  appVersion: { type: 'string' },
                  platform: { type: 'string', enum: ['telegram', 'browser'] },
                },
              },
            },
          },
        },
      },
    },
    responses: {
      200: { description: 'SupportTicketDetail (без внутренних заметок)' },
      401: { description: 'Нет сессии' },
      403: { description: 'Группа недоступна (support.organization_unavailable)' },
      422: {
        description:
          'Неверный запрос (validation_failed); вложения (29.1.3): support.attachment_invalid, ' +
          'support.attachment_not_uploaded, support.attachment_type_mismatch, support.attachments_limit',
      },
      503: { description: 'Вложения не настроены (support.attachments_unavailable)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requireAuth(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  return supportService.create({ userId: user.id }, (await readBody(event)) ?? {})
})

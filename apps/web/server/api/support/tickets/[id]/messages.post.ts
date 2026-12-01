import { supportService } from '@volley-time/core'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['support'],
    summary: 'Сообщение в обращение',
    description:
      '29.1.1 (P-22): только автор. «Есть ответ» → «в работе»; «решено» возвращается в работу в ' +
      'течение 7 дней, позже — 409. Тот же clientKey не создаёт второе сообщение.',
    parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'integer' } }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['body'],
            properties: {
              body: { type: 'string' },
              clientKey: { type: 'string' },
              attachments: {
                type: 'array',
                maxItems: 3,
                items: { type: 'integer' },
                description: 'id своих загрузок из POST /api/support/uploads (29.1.3)',
              },
            },
          },
        },
      },
    },
    responses: {
      200: { description: 'SupportTicketDetail' },
      401: { description: 'Нет сессии' },
      404: { description: 'Обращение не найдено (support.ticket_not_found)' },
      409: { description: 'Решено больше 7 дней назад (support.ticket_closed)' },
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
  return supportService.postMessage(
    { userId: user.id },
    pathId(getRouterParam(event, 'id')),
    (await readBody(event)) ?? {},
  )
})

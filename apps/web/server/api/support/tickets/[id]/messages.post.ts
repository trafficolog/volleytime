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
              body: { type: 'string', maxLength: 4000 },
              clientKey: { type: 'string', maxLength: 64 },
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
      422: { description: 'Неверный запрос (validation_failed)' },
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

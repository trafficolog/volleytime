import { platformSupportService } from '@volley-time/core'
import { PLATFORM_POLICIES } from '@volley-time/shared'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    summary: 'Ответ поддержки или внутренняя заметка',
    description:
      '29.1.1 (P-22, R-13): kind support — ответ пользователю: статус answered, фиксируется первый ' +
      'ответ, без исполнителя — назначается отвечающий. kind internal — заметка, пользователю не ' +
      'видна. Тот же clientKey не создаёт второе сообщение. Owner, Admin, Support.',
    parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'integer' } }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['kind', 'body'],
            properties: {
              kind: { type: 'string', enum: ['support', 'internal'] },
              body: { type: 'string', maxLength: 4000 },
              clientKey: { type: 'string', maxLength: 64 },
            },
          },
        },
      },
    },
    responses: {
      200: { description: 'PlatformSupportTicketDetail' },
      401: { description: 'Нет сессии' },
      403: { description: 'Нет доступа к разделу (forbidden.root_only / forbidden.platform_role)' },
      404: { description: 'Обращение не найдено (support.ticket_not_found)' },
      409: { description: 'Обращение решено (support.ticket_solved)' },
      422: { description: 'Неверный запрос (validation_failed)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requirePlatformRole(event, ...PLATFORM_POLICIES.support)
  setResponseHeader(event, 'cache-control', 'no-store')
  return forPlatformRole(
    user,
    await platformSupportService.reply(
      { userId: user.id },
      pathId(getRouterParam(event, 'id')),
      (await readBody(event)) ?? {},
    ),
  )
})

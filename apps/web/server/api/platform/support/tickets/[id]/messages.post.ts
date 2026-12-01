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
      200: { description: 'PlatformSupportTicketDetail' },
      401: { description: 'Нет сессии' },
      403: { description: 'Нет доступа к разделу (forbidden.root_only / forbidden.platform_role)' },
      404: { description: 'Обращение не найдено (support.ticket_not_found)' },
      409: { description: 'Обращение решено (support.ticket_solved)' },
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

import { platformSupportService } from '@volley-time/core'
import { PLATFORM_POLICIES } from '@volley-time/shared'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    summary: 'Изменить статус, исполнителя или тему обращения',
    description:
      '29.1.1 (P-22): исполнитель — член команды с доступом к поддержке (иначе 422), null — ' +
      'снять. Назначение нового обращения берёт его в работу. Каждое изменение — запись журнала. ' +
      'Owner, Admin, Support.',
    parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'integer' } }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              status: { type: 'string', enum: ['new', 'in_progress', 'answered', 'solved'] },
              assigneeUserId: { type: 'integer', nullable: true },
              topic: { type: 'string', maxLength: 120 },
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
      422: { description: 'Неверный запрос или исполнитель (support.assignee_invalid)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requirePlatformRole(event, ...PLATFORM_POLICIES.support)
  setResponseHeader(event, 'cache-control', 'no-store')
  return forPlatformRole(
    user,
    await platformSupportService.update(
      { userId: user.id },
      pathId(getRouterParam(event, 'id')),
      (await readBody(event)) ?? {},
    ),
  )
})

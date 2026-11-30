import { platformSupportService } from '@volley-time/core'
import { PLATFORM_POLICIES } from '@volley-time/shared'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    summary: 'Очередь обращений в поддержку',
    description:
      '29.1.1 (P-22, R-12): Owner, Admin, Support. status: open (по умолчанию, всё кроме solved), ' +
      'all или конкретный статус; assignee: me, none или id; q — номер (S-0042 или 42) или тема, ' +
      'по контактам не ищет. undelivered=1 — только «не доставлено» (29.1.2). dueState: ok, near (≤ 1 рабочего часа), overdue, met, missed. ' +
      'До 200 записей, сначала ближайший срок.',
    parameters: [
      {
        in: 'query',
        name: 'status',
        schema: {
          type: 'string',
          enum: ['open', 'all', 'new', 'in_progress', 'answered', 'solved'],
          default: 'open',
        },
      },
      { in: 'query', name: 'assignee', schema: { type: 'string' } },
      { in: 'query', name: 'q', schema: { type: 'string' } },
      // 29.1.2: только «не доставлено» (undelivered: { at, reason } у строки)
      { in: 'query', name: 'undelivered', schema: { type: 'string', enum: ['1', 'true'] } },
    ],
    responses: {
      200: { description: 'PlatformSupportTicketList: { items }' },
      401: { description: 'Нет сессии' },
      403: { description: 'Нет доступа к разделу (forbidden.root_only / forbidden.platform_role)' },
      422: { description: 'Неверный запрос (validation_failed)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requirePlatformRole(event, ...PLATFORM_POLICIES.support)
  setResponseHeader(event, 'cache-control', 'no-store')
  return forPlatformRole(
    user,
    await platformSupportService.queue({ userId: user.id }, getQuery(event)),
  )
})

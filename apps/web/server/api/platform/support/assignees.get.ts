import { platformSupportService } from '@volley-time/core'
import { PLATFORM_POLICIES } from '@volley-time/shared'

defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    summary: 'Кому можно передать обращение',
    description:
      '29.3.6 (R-13): Owner, Admin, Support. Активные члены команды с доступом к поддержке — те, ' +
      'кого принимает PATCH обращения. Только id и имя, без контактов и ролей.',
    responses: {
      200: { description: 'PlatformSupportAssigneeList: { items: [{ id, name }] }' },
      401: { description: 'Нет сессии' },
      403: { description: 'Нет доступа к разделу (forbidden.root_only / forbidden.platform_role)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requirePlatformRole(event, ...PLATFORM_POLICIES.support)
  setResponseHeader(event, 'cache-control', 'no-store')
  return platformSupportService.assignees({ userId: user.id })
})

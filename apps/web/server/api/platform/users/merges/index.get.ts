import { platformUserMergeService } from '@volley-time/core'
import { PLATFORM_POLICIES } from '@volley-time/shared'

defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    summary: 'Последние склейки пользователей',
    description:
      '30.4.4 (R-11): склейки, новые сверху, со сроком отмены (7 дней) и признаком canUndo. ' +
      'Только Owner и Admin.',
    responses: {
      200: { description: 'UserMergesList' },
      401: { description: 'Нет сессии' },
      403: { description: 'Не Owner и не Admin (forbidden.root_only, forbidden.platform_role)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requirePlatformRole(event, ...PLATFORM_POLICIES.usersManage)
  setResponseHeader(event, 'cache-control', 'no-store')
  return platformUserMergeService.list({ userId: user.id })
})

import { platformUserMergeService } from '@volley-time/core'
import { PLATFORM_POLICIES } from '@volley-time/shared'

defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    summary: 'Отменить склейку пользователей',
    description:
      '30.4.4 (R-11): в течение 7 дней возвращает второй записи ровно перенесённое и способы ' +
      'входа; новые данные остаются у основной, её сессии закрываются. Цепочка — только в ' +
      'обратном порядке. Пишется audit_log user.merge_undone. Только Owner и Admin.',
    responses: {
      200: { description: 'UserMergeSummary' },
      401: { description: 'Нет сессии' },
      403: { description: 'Не Owner и не Admin (forbidden.root_only, forbidden.platform_role)' },
      404: { description: 'Склейка не найдена (platform.user_merge_not_found)' },
      409: {
        description:
          'Уже отменена (platform.user_merge_undone), срок вышел (platform.user_merge_expired), ' +
          'основная склеена дальше (platform.user_merge_not_last) или данные изменились ' +
          '(platform.user_merge_conflict)',
      },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requirePlatformRole(event, ...PLATFORM_POLICIES.usersManage)
  setResponseHeader(event, 'cache-control', 'no-store')
  return platformUserMergeService.undo({ userId: user.id }, pathId(getRouterParam(event, 'id')))
})

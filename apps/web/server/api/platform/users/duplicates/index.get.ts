import { platformUserMergeService } from '@volley-time/core'
import { PLATFORM_POLICIES } from '@volley-time/shared'

defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    summary: 'Возможные дубли пользователей',
    description:
      '30.4.4 (R-11): пары «запись с Telegram без email — запись с email без Telegram», похожие ' +
      'по имени, телефону или email. Без склеенных, заблокированных, команды платформы и пар ' +
      '«Разные люди». Первой в паре — более старая запись. Только Owner и Admin.',
    responses: {
      200: { description: 'UserDuplicatesList' },
      401: { description: 'Нет сессии' },
      403: { description: 'Не Owner и не Admin (forbidden.root_only, forbidden.platform_role)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requirePlatformRole(event, ...PLATFORM_POLICIES.usersManage)
  setResponseHeader(event, 'cache-control', 'no-store')
  return platformUserMergeService.duplicates({ userId: user.id })
})

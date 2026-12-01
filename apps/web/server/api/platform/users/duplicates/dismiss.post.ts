import { platformUserMergeService } from '@volley-time/core'
import { PLATFORM_POLICIES } from '@volley-time/shared'

defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    summary: 'Скрыть пару «Разные люди»',
    description:
      '30.4.4 (R-11): пара больше не предлагается в дублях. Повтор — без ошибки. Пишется ' +
      'audit_log user.duplicate_dismissed. Только Owner и Admin.',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['userIds'],
            additionalProperties: false,
            properties: {
              userIds: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
            },
          },
        },
      },
    },
    responses: {
      200: { description: '{ dismissed: true }' },
      401: { description: 'Нет сессии' },
      403: { description: 'Не Owner и не Admin (forbidden.root_only, forbidden.platform_role)' },
      404: { description: 'Пользователь не найден (platform.user_not_found)' },
      422: {
        description: 'Неверное тело или одна запись (validation_failed, platform.user_merge_self)',
      },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requirePlatformRole(event, ...PLATFORM_POLICIES.usersManage)
  setResponseHeader(event, 'cache-control', 'no-store')
  const body = await readBody(event).catch(() => null)
  return platformUserMergeService.dismiss({ userId: user.id }, body ?? {})
})

import { platformUserMergeService } from '@volley-time/core'
import { PLATFORM_POLICIES } from '@volley-time/shared'

defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    summary: 'Склеить дубли пользователя',
    description:
      '30.4.4 (R-11): записи, платежи, абонементы, членства, владение группами и способы входа ' +
      'второй записи переходят к основной одной транзакцией; вторая помечается склеенной, её ' +
      'сессии закрываются. Пишется audit_log user.merged. Отмена — 7 дней. Только Owner и Admin.',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['primaryUserId', 'secondaryUserId'],
            additionalProperties: false,
            properties: {
              primaryUserId: { type: 'integer', description: 'основная запись (остаётся)' },
              secondaryUserId: { type: 'integer', description: 'вторая запись (склеивается)' },
            },
          },
        },
      },
    },
    responses: {
      201: { description: 'UserMergeSummary' },
      401: { description: 'Нет сессии' },
      403: { description: 'Не Owner и не Admin (forbidden.root_only, forbidden.platform_role)' },
      404: { description: 'Пользователь не найден (platform.user_not_found)' },
      409: {
        description:
          'Уже склеена (platform.user_merged), команда платформы (platform.user_merge_staff), ' +
          'заблокирована (platform.user_merge_blocked) или конфликты ' +
          '(platform.user_merge_conflict, поле conflicts)',
      },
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
  const merged = await platformUserMergeService.merge({ userId: user.id }, body ?? {})
  setResponseStatus(event, 201)
  return merged
})

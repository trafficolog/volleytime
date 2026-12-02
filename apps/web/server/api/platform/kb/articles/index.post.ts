import { platformKbService } from '@volley-time/core'
import { PLATFORM_POLICIES } from '@volley-time/shared'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    summary: 'Новая статья базы знаний',
    description:
      '29.4.1 (H-01): Owner, Admin, Support. Черновик, версия 1: slug, title, sectionId, body (Markdown), roles, supportTopics.',
    responses: {
      201: { description: 'KbAdminArticle' },
      401: { description: 'Нет сессии' },
      403: { description: 'Нет доступа к разделу (forbidden.root_only / forbidden.platform_role)' },
      409: { description: 'Адрес занят текущей или прежней статьёй (kb.slug_taken)' },
      422: { description: 'Неверный запрос или раздел (validation_failed / kb.section_invalid)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requirePlatformRole(event, ...PLATFORM_POLICIES.support)
  setResponseHeader(event, 'cache-control', 'no-store')
  const created = await platformKbService.createArticle({ userId: user.id }, await readBody(event))
  setResponseStatus(event, 201)
  return created
})

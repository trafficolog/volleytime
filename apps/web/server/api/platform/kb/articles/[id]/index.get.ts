import { platformKbService } from '@volley-time/core'
import { PLATFORM_POLICIES } from '@volley-time/shared'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    summary: 'Статья базы знаний в редакторе',
    description:
      '29.4.1 (H-01): Owner, Admin, Support. Текст, темы обращений, прежние адреса, токен предпросмотра.',
    parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'integer' } }],
    responses: {
      200: { description: 'KbAdminArticle' },
      401: { description: 'Нет сессии' },
      403: { description: 'Нет доступа к разделу (forbidden.root_only / forbidden.platform_role)' },
      404: { description: 'Статья не найдена (kb.article_not_found)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requirePlatformRole(event, ...PLATFORM_POLICIES.support)
  setResponseHeader(event, 'cache-control', 'no-store')
  return platformKbService.getArticle({ userId: user.id }, pathId(getRouterParam(event, 'id')))
})

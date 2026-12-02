import { platformKbService } from '@volley-time/core'
import { PLATFORM_POLICIES } from '@volley-time/shared'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    summary: 'Статьи базы знаний',
    description:
      '29.4.1 (H-01): Owner, Admin, Support. Все статусы, без текста, свежие первыми; status, sectionId, q — часть названия.',
    parameters: [
      {
        in: 'query',
        name: 'status',
        schema: { type: 'string', enum: ['draft', 'published', 'archived'] },
      },
      { in: 'query', name: 'sectionId', schema: { type: 'integer' } },
      { in: 'query', name: 'q', schema: { type: 'string' } },
    ],
    responses: {
      200: { description: 'KbAdminArticleListItem[]' },
      401: { description: 'Нет сессии' },
      403: { description: 'Нет доступа к разделу (forbidden.root_only / forbidden.platform_role)' },
      422: { description: 'Неверный запрос (validation_failed)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requirePlatformRole(event, ...PLATFORM_POLICIES.support)
  setResponseHeader(event, 'cache-control', 'no-store')
  return platformKbService.listArticles({ userId: user.id }, getQuery(event))
})

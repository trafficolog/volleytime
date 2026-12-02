import { platformKbService } from '@volley-time/core'
import { PLATFORM_POLICIES } from '@volley-time/shared'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    summary: 'Правка статьи базы знаний',
    description:
      '29.4.1 (H-01): Owner, Admin, Support. version обязателен; поля статьи и status (draft → published | archived, published → archived, archived → draft). Смена slug оставляет 301 со старого адреса.',
    parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'integer' } }],
    responses: {
      200: { description: 'KbAdminArticle' },
      401: { description: 'Нет сессии' },
      403: { description: 'Нет доступа к разделу (forbidden.root_only / forbidden.platform_role)' },
      404: { description: 'Статья не найдена (kb.article_not_found)' },
      409: { description: 'kb.stale, kb.slug_taken, kb.status_transition' },
      422: { description: 'Неверный запрос или раздел (validation_failed / kb.section_invalid)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requirePlatformRole(event, ...PLATFORM_POLICIES.support)
  setResponseHeader(event, 'cache-control', 'no-store')
  return platformKbService.updateArticle(
    { userId: user.id },
    pathId(getRouterParam(event, 'id')),
    await readBody(event),
  )
})

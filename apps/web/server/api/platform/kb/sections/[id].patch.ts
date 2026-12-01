import { platformKbService } from '@volley-time/core'
import { PLATFORM_POLICIES } from '@volley-time/shared'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    summary: 'Правка раздела базы знаний',
    description: '29.4.1 (H-01): Owner, Admin, Support. title и sortOrder; slug в теле — 422.',
    parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'integer' } }],
    responses: {
      200: { description: 'KbAdminSection' },
      401: { description: 'Нет сессии' },
      403: { description: 'Нет доступа к разделу (forbidden.root_only / forbidden.platform_role)' },
      404: { description: 'Раздел не найден (kb.section_not_found)' },
      422: { description: 'Неверный запрос (validation_failed)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requirePlatformRole(event, ...PLATFORM_POLICIES.support)
  setResponseHeader(event, 'cache-control', 'no-store')
  return platformKbService.updateSection(
    { userId: user.id },
    pathId(getRouterParam(event, 'id')),
    await readBody(event),
  )
})

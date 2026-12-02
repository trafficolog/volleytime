import { platformKbService } from '@volley-time/core'
import { PLATFORM_POLICIES } from '@volley-time/shared'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['platform'],
    summary: 'Новый раздел базы знаний',
    description:
      '29.4.1 (H-01): Owner, Admin, Support. slug (не меняется после создания), title, sortOrder.',
    responses: {
      201: { description: 'KbAdminSection' },
      401: { description: 'Нет сессии' },
      403: { description: 'Нет доступа к разделу (forbidden.root_only / forbidden.platform_role)' },
      409: { description: 'Адрес раздела занят (kb.section_slug_taken)' },
      422: { description: 'Неверный запрос (validation_failed)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requirePlatformRole(event, ...PLATFORM_POLICIES.support)
  setResponseHeader(event, 'cache-control', 'no-store')
  const created = await platformKbService.createSection({ userId: user.id }, await readBody(event))
  setResponseStatus(event, 201)
  return created
})

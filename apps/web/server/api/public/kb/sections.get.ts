import { kbService } from '@volley-time/core'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['public'],
    summary: 'Разделы сайта помощи',
    description:
      '29.4.1 (H-01): без авторизации. Разделы с опубликованными статьями; role (player, coach, organizer) — только статьи этой роли. Черновики и архив не попадают.',
    parameters: [
      {
        in: 'query',
        name: 'role',
        schema: { type: 'string', enum: ['player', 'coach', 'organizer'] },
      },
    ],
    responses: {
      200: { description: 'KbSectionView[] (тип в @volley-time/shared)' },
      422: { description: 'Неизвестная роль (validation_failed)' },
      429: { description: 'Слишком много запросов (rate_limited)' },
    },
  },
})

/** Разделы базы знаний для help.volleytime.by (H-02 читает этот ответ). */
export default defineApiHandler(async (event) => {
  const { role } = getQuery(event)
  const sections = await kbService.sections(role)
  setResponseHeader(event, 'x-robots-tag', 'noindex, nofollow')
  setResponseHeader(
    event,
    'cache-control',
    'public, max-age=60, s-maxage=60, stale-while-revalidate=120',
  )
  return { sections }
})

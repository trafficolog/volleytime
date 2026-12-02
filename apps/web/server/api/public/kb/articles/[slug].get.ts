import { kbService } from '@volley-time/core'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['public'],
    summary: 'Статья сайта помощи',
    description:
      '29.4.1 (H-01): без авторизации. Опубликованная статья; прежний адрес — 301 на текущий; черновик и архив — только с preview (токен ссылки предпросмотра), без кеша. Неизвестный адрес, черновик, архив и неверный токен отвечают одинаково: 404.',
    parameters: [
      { in: 'path', name: 'slug', required: true, schema: { type: 'string' } },
      { in: 'query', name: 'preview', schema: { type: 'string' } },
    ],
    responses: {
      200: { description: 'KbArticleView (тип в @volley-time/shared)' },
      301: { description: 'Адрес сменился: Location — текущий адрес статьи' },
      404: { description: 'Статья не найдена' },
      429: { description: 'Слишком много запросов (rate_limited)' },
    },
  },
})

/** Статья базы знаний для help.volleytime.by (H-02 читает этот ответ). */
export default defineApiHandler(async (event) => {
  const { preview } = getQuery(event)
  const result = await kbService.article(
    getRouterParam(event, 'slug') ?? '',
    typeof preview === 'string' ? preview : undefined,
  )
  setResponseHeader(event, 'x-robots-tag', 'noindex, nofollow')
  if (!result) {
    setResponseHeader(event, 'cache-control', 'no-store')
    throw createError({
      statusCode: 404,
      statusMessage: 'Статья не найдена',
      data: { code: 'kb.article_not_found' },
    })
  }
  if ('redirect' in result) {
    setResponseHeader(event, 'cache-control', 'public, max-age=300, s-maxage=300')
    return sendRedirect(
      event,
      `/api/public/kb/articles/${encodeURIComponent(result.redirect)}`,
      301,
    )
  }
  setResponseHeader(
    event,
    'cache-control',
    result.article.preview
      ? 'no-store'
      : 'public, max-age=60, s-maxage=60, stale-while-revalidate=120',
  )
  return result.article
})

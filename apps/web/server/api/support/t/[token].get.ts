import { supportLinkService } from '@volley-time/core'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['support'],
    summary: 'Переписка по ссылке из письма',
    description:
      '29.1.2 (P-23): без сессии, по одноразовому токену из письма (30 дней). Первое открытие гасит ' +
      'ссылку. Только чтение: без внутренних заметок и имён сотрудников. Неизвестная, истёкшая, ' +
      'использованная и отозванная ссылка — одинаковый 404. Публичный лимит частоты по клиенту.',
    parameters: [{ in: 'path', name: 'token', required: true, schema: { type: 'string' } }],
    responses: {
      200: { description: 'SupportTicketDetail (mine: false, canReopen: false)' },
      404: { description: 'Ссылка недействительна (support.link_invalid)' },
      429: { description: 'Слишком много запросов (rate_limited)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'no-store')
  setResponseHeader(event, 'referrer-policy', 'no-referrer')
  return supportLinkService.open(getRouterParam(event, 'token') ?? '')
})

import { supportContextService } from '@volley-time/core'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['support'],
    summary: 'Варианты «К чему относится» для нового обращения',
    description:
      '29.1.3 (P-24): события, где у пользователя есть запись, и события групп, где он владелец, ' +
      'организатор или тренер (±30 дней), и его абонементы, купленные за 30 дней или действующие. ' +
      'Без сумм и реквизитов. Только свои данные вошедшего пользователя.',
    responses: {
      200: { description: 'SupportContextOptions: events, subscriptions' },
      401: { description: 'Нет сессии' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requireAuth(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  return supportContextService.options({ userId: user.id })
})

import { supportService } from '@volley-time/core'
import { z } from 'zod'

const Body = z.object({
  telegramId: TelegramIdParam,
  ticketId: z.number().int().positive().max(2_147_483_647),
})

/**
 * Кнопка бота «Вопрос решён» (29.1.2): закрыть своё обращение по Telegram id нажавшего; чужое
 * обращение — `not_found` без изменений, повтор безопасен.
 */
export default defineApiHandler(async (event) => {
  requireInternalSecret(event)
  const { telegramId, ticketId } = parseOrThrow(Body, await readBody(event))
  limitBotCall(event, telegramId)
  return { result: await supportService.solveFromBot(telegramId, ticketId) }
})

import { attendanceService } from '../bookings/attendance'
import { expireDueOffers, offerFreeSeatsSweep } from '../bookings/offers'
import { closeDueEvents, type CloseSummary } from '../events/auto-close'
import { purgeExpiredFeatureEvents } from '../feature-analytics/service'
import { ownershipTransferService } from '../organization-lifecycle/service'
import { autoBookOpenSeriesDates } from '../series/auto-booking'
import { cleanupSupportUploads } from '../support/attachments'
import { runSupportAutoClose } from '../support/service'

import { enqueueBookingOpened, enqueueReminders } from './event-notifications'
import { processDueJobs, purgeCompletedJobs, type DeliverySummary } from './journal'

const PURGE_INTERVAL_MS = 3600_000
let lastPurgeAt = 0

export interface TickSummary {
  expiredOffers: number
  close: CloseSummary
  enqueued: number
  delivery: DeliverySummary | null
  errors: string[]
}

/**
 * Один проход планировщика (20.3.1). Все переходы выводятся из состояния БД на момент `now`, поэтому
 * проход переживает перезапуск (расписание не хранится отдельно и не теряется), повторный и
 * параллельный проходы идемпотентны. Порядок: автозапись на серию (30.3.2) → истечение предложений → закрытие записи (и фиксация
 * split) → постановка «запись открыта» и напоминаний → автоматический no-show → доставка журнала → очистка журнала старше
 * 90 дней. Сбой шага не останавливает остальные.
 */
export async function runSchedulerTick(
  opts: { now?: Date; deliver?: boolean } = {},
): Promise<TickSummary> {
  const now = opts.now ?? new Date()
  const summary: TickSummary = {
    expiredOffers: 0,
    close: { closed: 0, settled: 0, skipped: 0 },
    enqueued: 0,
    delivery: null,
    errors: [],
  }
  const step = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn()
    } catch (e) {
      summary.errors.push(name)
      console.error(`[scheduler] ${name} failed`, e)
    }
  }
  // автозапись на серию (30.3.2) — первой: подписчики получают места открытых дат до общей очереди
  await step('series.auto_booking', async () => {
    await autoBookOpenSeriesDates(now)
  })
  await step('offers.expire', async () => {
    summary.expiredOffers = await expireDueOffers(now)
  })
  await step('offers.sweep', async () => {
    await offerFreeSeatsSweep(now)
  })
  await step('events.close', async () => {
    summary.close = await closeDueEvents(now)
  })
  await step('notify.booking_opened', async () => {
    summary.enqueued += await enqueueBookingOpened(now)
  })
  await step('notify.reminders', async () => {
    summary.enqueued += await enqueueReminders(now)
  })
  // автоматический no-show (30.2.1): записи, не отмеченные через 24 ч после начала события
  await step('attendance.auto_no_show', async () => {
    await attendanceService.autoMarkNoShows(now)
  })
  // передачи владения (21.2.17): истёкшие ссылки закрываются с записью в журнале
  await step('ownership_transfers.expire', async () => {
    await ownershipTransferService.expireDue(now)
  })
  // автозакрытие обращений (29.1.1): отметка предупреждения за сутки и «решено» после 3 дней
  await step('support.autoclose', async () => {
    await runSupportAutoClose(now)
  })
  // непривязанные загрузки вложений старше часа (29.1.3): объект в бакете, затем строка
  await step('support.uploads_cleanup', async () => {
    await cleanupSupportUploads(now)
  })
  if (opts.deliver !== false)
    await step('notify.deliver', async () => {
      summary.delivery = await processDueJobs({ now })
    })
  // очистка — не чаще раза в час на процесс (индекс по completed_at, ревью PR #150)
  if (now.getTime() - lastPurgeAt >= PURGE_INTERVAL_MS) {
    lastPurgeAt = now.getTime()
    await step('journal.purge', async () => {
      await purgeCompletedJobs(now)
    })
    // события функций игрока старше 180 дней (23.1.2, D-25)
    await step('feature_events.purge', async () => {
      await purgeExpiredFeatureEvents(now)
    })
  }
  return summary
}

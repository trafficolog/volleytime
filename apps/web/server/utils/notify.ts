import {
  createNotificationCollector,
  dispatchNotifications,
  notificationsCommitted,
} from '@volley-time/core'
import type { PendingNotification } from '@volley-time/core'

/**
 * Обёртка collect-then-notify для endpoint:
 * создаёт коллектор, передаёт в сервис, шлёт уведомления после коммита. Ошибка сервиса, помеченная
 * `markNotificationsCommitted` (часть работы зафиксирована, 30.3.2), тоже отправляет собранное.
 */
export async function withNotifications<T>(
  fn: (notifications: PendingNotification[]) => Promise<T>,
): Promise<T> {
  const notifications = createNotificationCollector()
  // fire-and-forget: не ждём доставку, не роняем ответ
  const dispatch = () =>
    void dispatchNotifications(notifications).catch((e) =>
      console.error('[notify] dispatch failed', e),
    )
  let result: T
  try {
    result = await fn(notifications)
  } catch (error) {
    if (notificationsCommitted(error)) dispatch()
    throw error
  }
  dispatch()
  return result
}

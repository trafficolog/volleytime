import { getEmailDriver } from '@volley-time/auth'
import { setSupportEmailSender } from '@volley-time/core'

/**
 * Письма поддержки (29.1.2): тот же драйвер, что у кода входа (`EMAIL_DRIVER`: console/memory).
 * Реальная отправка в проде — драйвер Unisender (LEG-29), отдельная задача; до неё письмо уходит в
 * журнал процесса (console).
 */
export default defineNitroPlugin(() => {
  setSupportEmailSender((message) => getEmailDriver().send(message))
})

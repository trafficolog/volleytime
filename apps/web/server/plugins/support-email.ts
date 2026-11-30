import { getEmailDriver } from '@volley-time/auth'
import { setSupportEmailSender } from '@volley-time/core'

/**
 * Письма поддержки (29.1.2): тот же драйвер, что у кода входа (`EMAIL_DRIVER`: console/memory/smtp).
 * В production реальная отправка — драйвер smtp (29.1.4); с `console` core не отправляет письмо
 * с живой ссылкой и помечает обращение «не доставлено».
 */
export default defineNitroPlugin(() => {
  setSupportEmailSender((message) => getEmailDriver().send(message))
})

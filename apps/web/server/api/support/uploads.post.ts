import { supportAttachmentService } from '@volley-time/core'

// defineRouteMeta разбирается Nitro статически: схема описывается литералом прямо здесь.
defineRouteMeta({
  openAPI: {
    tags: ['support'],
    summary: 'Ссылка на загрузку вложения обращения',
    description:
      '29.1.3 (P-24): подписанная PUT-ссылка в приватный бакет на 5 минут. Только PNG, JPEG, HEIC ' +
      'до 10 МБ; тип и размер входят в подпись — клиент отправляет заголовки из ответа и ровно ' +
      'заявленное число байт. Содержимое проверяется при отправке сообщения (attachments). Не больше ' +
      '10 непривязанных загрузок за час. Любой вошедший пользователь.',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['contentType', 'size'],
            properties: {
              contentType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/heic'] },
              size: { type: 'integer', minimum: 1, maximum: 10485760 },
            },
          },
        },
      },
    },
    responses: {
      200: { description: 'SupportUploadTicket: id, method PUT, uploadUrl, headers, expiresAt' },
      401: { description: 'Нет сессии' },
      422: {
        description:
          'Тип не PNG/JPEG/HEIC (support.attachment_type_unsupported), больше 10 МБ ' +
          '(support.attachment_too_large), много загрузок (support.attachments_limit), неверный ' +
          'запрос (validation_failed)',
      },
      503: { description: 'Хранилище вложений не настроено (support.attachments_unavailable)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requireAuth(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  return supportAttachmentService.requestUpload({ userId: user.id }, (await readBody(event)) ?? {})
})

/** Ошибки обращений в поддержку (29.1.1, P-22); HTTP-статусы — `handle-errors.ts`. */
export class SupportError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'SupportError'
  }
}

/** Нет обращения или оно не видно пользователю — один и тот же 404 (IDOR). */
export class SupportTicketNotFoundError extends SupportError {
  constructor() {
    super('support.ticket_not_found', 'Обращение не найдено')
  }
}

/** «Решено» больше 7 дней назад: ответом не вернуть (409). */
export class SupportTicketClosedError extends SupportError {
  constructor() {
    super('support.ticket_closed', 'Обращение закрыто, создайте новое')
  }
}

/** Ответ поддержки в решённое обращение (409): сначала вернуть его в работу. */
export class SupportTicketSolvedError extends SupportError {
  constructor() {
    super('support.ticket_solved', 'Обращение решено')
  }
}

/** Группа обращения недоступна: автор не участник, список группы — не владелец (403). */
export class SupportOrganizationUnavailableError extends SupportError {
  constructor() {
    super('support.organization_unavailable', 'Группа недоступна')
  }
}

/** Исполнитель — не член команды с доступом к поддержке (422). */
export class SupportAssigneeInvalidError extends SupportError {
  constructor() {
    super('support.assignee_invalid', 'Исполнитель должен быть в команде поддержки')
  }
}

/** Ссылка из письма неизвестна, истекла, использована или отозвана — один и тот же 404 (29.1.2). */
export class SupportLinkInvalidError extends SupportError {
  constructor() {
    super('support.link_invalid', 'Ссылка недействительна')
  }
}

/** Вложения не настроены: нет хранилища (29.1.3) — 503, обращения работают без вложений. */
export class SupportAttachmentsUnavailableError extends SupportError {
  constructor() {
    super('support.attachments_unavailable', 'Вложения сейчас недоступны')
  }
}

/** Тип файла не PNG, JPEG или HEIC — отказ до загрузки (422). */
export class SupportAttachmentTypeUnsupportedError extends SupportError {
  constructor() {
    super('support.attachment_type_unsupported', 'Можно приложить только PNG, JPEG или HEIC')
  }
}

/** Файл больше 10 МБ — отказ до загрузки (422). */
export class SupportAttachmentTooLargeError extends SupportError {
  constructor() {
    super('support.attachment_too_large', 'Файл больше 10 МБ')
  }
}

/** Больше 3 вложений в сообщении или слишком много непривязанных загрузок (422). */
export class SupportAttachmentsLimitError extends SupportError {
  constructor() {
    super('support.attachments_limit', 'Слишком много вложений')
  }
}

/** Загрузка чужая, неизвестная, уже привязана или просрочена — одна и та же 422 (IDOR). */
export class SupportAttachmentInvalidError extends SupportError {
  constructor() {
    super('support.attachment_invalid', 'Вложение недоступно, загрузите файл заново')
  }
}

/** Объект не загружен в хранилище или его размер не совпал с заявленным (422). */
export class SupportAttachmentNotUploadedError extends SupportError {
  constructor() {
    super('support.attachment_not_uploaded', 'Файл не загружен, попробуйте ещё раз')
  }
}

/** Содержимое не совпало с заявленным типом изображения; объект удалён (422). */
export class SupportAttachmentTypeMismatchError extends SupportError {
  constructor() {
    super('support.attachment_type_mismatch', 'Файл не является изображением PNG, JPEG или HEIC')
  }
}

/** Событие или абонемент контекста не из вариантов пользователя (422). */
export class SupportContextInvalidError extends SupportError {
  constructor() {
    super('support.context_invalid', 'Событие или абонемент недоступны')
  }
}

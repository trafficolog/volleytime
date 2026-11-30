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

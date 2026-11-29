/** Ошибки серий событий (20.2.2); статусы — `CODE_STATUS` в apps/web/server/utils/handle-errors.ts. */
export class SeriesError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'SeriesError'
  }
}

export class SeriesNotFoundError extends SeriesError {
  constructor(id: number) {
    super('series.not_found', `Series ${id} not found`)
  }
}

export class SeriesInvalidRuleError extends SeriesError {
  constructor(message: string) {
    super('series.invalid_rule', message)
  }
}

export class SeriesTooManyDatesError extends SeriesError {
  constructor(message: string) {
    super('series.too_many_dates', message)
  }
}

/** Тот же ключ идемпотентности с другим содержимым запроса. */
export class SeriesIdempotencyConflictError extends SeriesError {
  constructor() {
    super(
      'series.idempotency_conflict',
      'Idempotency key was already used for a different series request',
    )
  }
}

/** Отмена «это и последующие» с даты раньше сегодняшней: прошедшие даты не отменяются. */
export class SeriesFromInPastError extends SeriesError {
  constructor() {
    super('series.from_in_past', 'Series dates before today cannot be cancelled')
  }
}

/** Автозапись на серию выключена: организатор не задал лимит (30.3.2). */
export class SeriesAutoBookingDisabledError extends SeriesError {
  constructor() {
    super('series.auto_booking_disabled', 'Auto booking is not enabled for this series')
  }
}

/** Пропуск или возврат даты без подписки на автозапись серии (30.3.2). */
export class SeriesAutoBookingNotSubscribedError extends SeriesError {
  constructor() {
    super('series.auto_booking_not_subscribed', 'You are not subscribed to this series')
  }
}

/** Запись на дату закрыта (или дата прошла, отменена): пропуск без штрафа уже невозможен (30.3.2). */
export class SeriesAutoBookingClosedError extends SeriesError {
  constructor() {
    super('series.auto_booking_closed', 'Booking for this date is closed')
  }
}

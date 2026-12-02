import {
  ForbiddenError,
  InviteError,
  MemberError,
  VenueError,
  EventError,
  PlanError,
  BookingError,
  SubscriptionError,
  PaymentError,
  OrganizationError,
  TenantError,
  CurrencyMismatchError,
  EventBalanceError,
  SeriesError,
  TelegramChatError,
  CollectionError,
  PaymentMethodError,
  BrandingError,
  ScheduleSlotError,
  NotificationSettingsError,
  OrganizationLifecycleError,
  GroupPageError,
  SupportError,
  KbError,
} from '@volley-time/core'

/** HTTP-статусы для доменных error-кодов. */
const CODE_STATUS: Record<string, number> = {
  // organization
  'organization.not_found': 404,
  'organization.archived': 410,
  'group_page.venue_invalid': 422,
  // модерация страниц групп (24.1.3)
  'group_page.not_found': 404,
  'group_page.moderation_locked': 409,
  'group_page.moderation_same_state': 409,
  'group_page.owner_noindex': 409,
  'group_page.not_moderated': 409,
  'group_page.complaint_not_found': 404,
  'group_page.complaint_closed': 409,
  'group_page.complaint_limited': 429,
  'organization.suspended': 403,
  'organization.slug_taken': 409,
  'organization.subscriptions_disabled': 409,
  'organization.invalid_settings': 422,
  // режим Mini App не своей роли (30.1.3)
  'membership.mode_unavailable': 422,
  'payment_method.invalid': 422,
  // владелец вручную создаваемой группы (22.1.3)
  'platform.owner_not_found': 404,
  'platform.owner_ambiguous': 409,
  'platform.owner_inactive': 409,
  // блокировка пользователя платформы (22.1.4)
  'platform.user_not_found': 404,
  'platform.user_cannot_block_self': 422,
  'platform.user_cannot_block_root': 422,
  'platform.user_already_blocked': 409,
  'platform.user_not_blocked': 409,
  // склейка дублей пользователей (30.4.4, R-11)
  'platform.user_merge_self': 422,
  'platform.user_merged': 409,
  'platform.user_merge_staff': 409,
  'platform.user_merge_blocked': 409,
  'platform.user_merge_conflict': 409,
  'platform.user_merge_not_found': 404,
  'platform.user_merge_undone': 409,
  'platform.user_merge_expired': 409,
  'platform.user_merge_not_last': 409,
  // обращения в поддержку (29.1.1, P-22)
  'support.ticket_not_found': 404,
  'support.ticket_closed': 409,
  'support.ticket_solved': 409,
  'support.organization_unavailable': 403,
  'support.assignee_invalid': 422,
  'support.link_invalid': 404,
  // 29.1.3: вложения и контекст
  'support.attachments_unavailable': 503,
  'support.attachment_type_unsupported': 422,
  'support.attachment_too_large': 422,
  'support.attachments_limit': 422,
  'support.attachment_invalid': 422,
  'support.attachment_not_uploaded': 422,
  'support.attachment_type_mismatch': 422,
  'support.context_invalid': 422,
  // база знаний (29.4.1, H-01)
  'kb.article_not_found': 404,
  'kb.section_not_found': 404,
  'kb.section_invalid': 422,
  'kb.slug_taken': 409,
  'kb.section_slug_taken': 409,
  'kb.stale': 409,
  'kb.status_transition': 409,
  // команда платформы (29.3.1, R-15)
  'platform.staff_not_found': 404,
  'platform.staff_exists': 409,
  'platform.staff_same_role': 409,
  'platform.staff_last_owner': 409,
  'platform.staff_user_not_found': 404,
  'platform.staff_user_ambiguous': 409,
  'platform.staff_user_inactive': 409,
  'platform.grant_org_deleted': 409,
  'platform.grant_idempotency_conflict': 409,
  // решения root по заявкам на покупку баланса (22.2.3)
  'purchase_request.not_found': 404,
  'purchase_request.not_pending': 409,
  'platform.purchase_org_deleted': 409,
  // настройки платформы (22.3.1)
  'platform_settings.stale': 409,
  'platform_settings.unknown_key': 422,
  // дневной лимит опубликованных событий группы (22.3.1)
  'event.daily_limit_reached': 409,
  // логотип и короткая ссылка группы (21.2.16)
  'logo.not_found': 404,
  'logo.invalid': 422,
  'logo.too_large': 413,
  'logo.not_square': 422,
  'short_link.invalid': 422,
  'short_link.reserved': 422,
  'short_link.taken': 409,
  // передача владения и мягкое удаление группы (21.2.17)
  'organization.deleted': 410,
  'organization.not_deleted': 409,
  'organization.restore_window_closed': 410,
  'organization.transfer_pending': 409,
  'organization.delete_confirmation_mismatch': 422,
  'ownership_transfer.pending_exists': 409,
  'ownership_transfer.invalid': 404,
  'ownership_transfer.expired': 410,
  'ownership_transfer.cancelled': 410,
  'ownership_transfer.used': 409,
  'ownership_transfer.recipient_invalid': 422,
  'ownership_transfer.recipient_not_member': 409,
  // member
  'member.already_exists': 409,
  'member.not_found': 404,
  'member.cannot_block_owner': 422,
  'member.cannot_exclude_owner': 422,
  'member.cannot_exclude_self': 422,
  'member.cannot_change_owner_role': 422,
  'member.owner_cannot_leave': 422,
  'member.cannot_change_own_role': 422,
  'member.blocked': 403,
  'member.invalid_transition': 409,
  'member.not_coach': 422,
  'event.invalid_coach': 422,
  'member.level_not_assignable': 409,
  'member.position_not_assignable': 409,
  // invite
  'invite.not_found': 404,
  'invite.revoked': 410,
  'invite.expired': 410,
  'invite.uses_exhausted': 409,
  // приглашения на событие (20.1.3)
  'invite_request.not_found': 404,
  'invite_request.already_pending': 409,
  'invite_request.not_pending': 409,
  'event.invite_mode_disabled': 409,
  'event.join_mode_open': 409,
  'booking.invite_required': 403,
  'venue.not_found': 404,
  // шаблоны слотов расписания (21.2.12)
  'schedule_slot.not_found': 404,
  'schedule_slot.limit_reached': 422,
  // переключатели уведомлений группы (21.2.14)
  'notification_settings.mandatory': 422,
  'notification_settings.empty': 422,
  'event.not_found': 404,
  'event.not_editable': 409,
  'event.split_pricing_disabled': 409,
  'event.pricing_locked': 409,
  'event.settlement_required': 409,
  'event.not_split': 409,
  'event.not_settleable': 409,
  'event.split_empty': 409,
  'event.split_over_capacity': 409,
  'event.split_target_too_small': 409,
  'event.split_booking_invalid': 409,
  'event.venue_not_in_org': 422,
  'event.venue_archived': 422,
  'plan.not_found': 404,
  'plan.not_available': 409,
  'booking.already_booked': 409,
  'booking.event_not_bookable': 422,
  'booking.not_found': 404,
  'booking.attendance_too_early': 422,
  'booking.attendance_window_closed': 403,
  'booking.walk_in_not_member': 422,
  'booking.method_not_allowed': 422,
  'booking.not_cancellable': 409,
  'booking.seats_over_limit': 422,
  // места в записи (20.1.2)
  'booking.not_enough_seats': 409,
  'booking.multi_seat_disabled': 409,
  'subscription.not_enough_sessions': 409,
  'event.starts_in_past': 422,
  'event.capacity_below_taken': 422,
  'money.currency_mismatch': 422,
  'booking.deadline_passed': 422,
  'booking.cancellation_not_allowed': 422,
  'booking.cannot_cancel_others': 403,
  'subscription.not_found': 404,
  'subscription.no_active': 409,
  'subscription.pending_exists': 409,
  'subscription.not_pending': 409,
  'payment.not_found': 404,
  'payment.not_pending': 409,
  'payment.not_succeeded': 409,
  // «Я оплатил» (30.2.2)
  'payment.claim_not_found': 409,
  'booking.not_payable': 422,
  'booking.payment_not_required': 422,
  // баланс событий (20.2.1)
  'event_balance.insufficient': 409,
  // каталог пакетов баланса событий (22.2.1): неизвестный, скрытый и архивный пакет — один ответ
  'event_balance.package_unavailable': 409,
  'event_balance_package.not_found': 404,
  'event_balance_package.units_taken': 409,
  'event_balance_package.stale': 409,
  'event_balance_package.archived': 409,
  // серии событий (20.2.2)
  'series.not_found': 404,
  'series.invalid_rule': 422,
  'series.too_many_dates': 422,
  'series.idempotency_conflict': 409,
  'series.from_in_past': 422,
  // автозапись на серию (30.3.2)
  'series.auto_booking_disabled': 409,
  'series.auto_booking_not_subscribed': 409,
  'series.auto_booking_closed': 409,
  'series.auto_booking_full': 409,
  'event.series_date_locked': 409,
  // фоновые задачи события (20.3.1): время открытия записи и предложения мест из очереди
  'event.scheduler_disabled': 409,
  'event.booking_opens_in_past': 422,
  'event.booking_opens_after_close': 422,
  'event.booking_already_open': 409,
  'booking.not_open_yet': 422,
  'waitlist_offer.not_found': 404,
  'waitlist_offer.expired': 410,
  // привязка Telegram-чата и анонс (20.3.4)
  'telegram_chat.group_has_chat': 409,
  'telegram_chat.not_linked': 409,
  'telegram_chat.bot_removed': 409,
  'telegram_chat.no_rights': 409,
  'telegram_chat.migrated': 409,
  'telegram_chat.event_not_announceable': 409,
  'telegram_chat.rate_limited': 429,
  'telegram_chat.delivery_failed': 502,
  // сборы (21.2.4)
  'collection.not_found': 404,
  'collection.not_active': 409,
  'collection.disabled': 409,
  // forbidden
  'forbidden.manage_content': 403,
  'forbidden.manage_members': 403,
  'forbidden.owner_only': 403,
  'forbidden.invite_role': 403,
  'forbidden.moderate': 403,
  'forbidden.exclude': 403,
  'forbidden.coach_event': 403,
  'forbidden.accept_payment': 403,
  'forbidden.pending_approval': 403,
  'forbidden.not_member': 403,
  'forbidden.root_only': 403,
  'forbidden.platform_role': 403,
}

/**
 * Преобразует доменную ошибку в HTTP-ошибку (createError).
 * Используется в catch API-обработчиков.
 */
export function handleServiceError(e: unknown): never {
  if (
    e instanceof OrganizationError ||
    e instanceof MemberError ||
    e instanceof InviteError ||
    e instanceof VenueError ||
    e instanceof EventError ||
    e instanceof PlanError ||
    e instanceof BookingError ||
    e instanceof SubscriptionError ||
    e instanceof PaymentError ||
    e instanceof ForbiddenError ||
    e instanceof CurrencyMismatchError ||
    e instanceof EventBalanceError ||
    e instanceof SeriesError ||
    e instanceof TelegramChatError ||
    e instanceof CollectionError ||
    e instanceof PaymentMethodError ||
    e instanceof BrandingError ||
    e instanceof ScheduleSlotError ||
    e instanceof NotificationSettingsError ||
    e instanceof OrganizationLifecycleError ||
    e instanceof GroupPageError ||
    e instanceof SupportError ||
    e instanceof KbError
  ) {
    const status = CODE_STATUS[e.code] ?? 400
    // доменная ошибка может нести безопасные детали ответа (например, `{ date, limit }` дневного лимита)
    const details = (e as { details?: Record<string, unknown> }).details
    throw createError({
      statusCode: status,
      statusMessage: e.message,
      data: { code: e.code, ...(details ?? {}) },
    })
  }
  if (e instanceof TenantError) {
    throw createError({
      statusCode: e.httpStatus,
      statusMessage: e.message,
      data: { code: e.code },
    })
  }
  // zod: 422 с кратким списком проблем, без дампа схемы/значений (Task 4.9.11)
  if (e && typeof e === 'object' && 'name' in e && (e as { name: string }).name === 'ZodError') {
    const issues = (
      (e as { issues?: { path: PropertyKey[]; message: string }[] }).issues ?? []
    ).map((i) => ({ path: i.path.map(String).join('.'), message: i.message }))
    throw createError({
      statusCode: 422,
      statusMessage: 'Validation failed',
      data: { code: 'validation_failed', issues },
    })
  }
  // уже HTTP-ошибка (createError) — пробрасываем как есть
  if (e && typeof e === 'object' && 'statusCode' in e) throw e
  // неизвестная ошибка (SQL и т.п.): логируем на сервере, клиенту — без деталей
  console.error('[api] unexpected error', e)
  throw createError({
    statusCode: 500,
    statusMessage: 'Внутренняя ошибка',
    data: { code: 'internal_error' },
  })
}

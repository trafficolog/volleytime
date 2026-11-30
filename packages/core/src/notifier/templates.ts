export type NotificationType =
  | 'booking_confirmed'
  | 'booking_pending_payment'
  | 'booking_waitlisted'
  | 'waitlist_promoted'
  | 'split_booking_reserved'
  | 'split_price_settled'
  | 'split_settled_organizer'
  | 'payment_confirmed'
  | 'payment_rejected'
  | 'payment_pending_organizer'
  | 'event_cancelled'
  | 'reminder_24h'
  | 'reminder_2h'
  // фоновые задачи события (20.3.1)
  | 'booking_opened'
  | 'waitlist_offer'
  | 'waitlist_offer_expired'
  // запросы приглашения на событие «по приглашению» (20.4.7)
  | 'invite_request_organizer'
  | 'invite_request_decided'
  // исключение из группы (21.2.21): игроку — об исключении, управляющим — о последствиях для записей
  | 'member_excluded'
  | 'member_excluded_organizer'
  // передача владения группой (21.4.7): получателю — личная ссылка, прежнему owner — исход
  | 'ownership_transfer_link'
  | 'ownership_transfer_accepted'
  | 'ownership_transfer_cancelled'
  | 'ownership_transfer_expired'
  // получателю — что ожидающая передача отменена или истекла (21.4.20); без ссылки и токена
  | 'ownership_transfer_cancelled_recipient'
  | 'ownership_transfer_expired_recipient'
  // решение root по странице группы (24.1.3): владельцу и организаторам
  | 'group_page_hidden'
  | 'group_page_noindex'
  | 'group_page_restored'
  // поддержка (29.1.2, P-23): автору обращения — бот или письмо, команде поддержки — бот; без ленты
  | 'support_ticket_received'
  | 'support_reply'
  | 'support_status_changed'
  | 'support_autoclose_warning'
  | 'support_closed'
  | 'support_staff_new_ticket'
  | 'support_staff_user_reply'

export interface KeyboardButton {
  text: string
  url?: string
  webAppUrl?: string
  /**
   * Inline-кнопка с действием (`cx:<id события>` — отмена записи, `oa:<id>` — принять место, 20.3.3;
   * `ss:<id обращения>` — «Вопрос решён», 29.1.2).
   */
  callbackData?: string
}

export interface RenderedMessage {
  text: string
  keyboard?: KeyboardButton[][]
}

/** HTML-экранирование для Telegram parse_mode=HTML. */
export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Сумма в формате ru-RU: «15,00 BYN» (8.8.5). */
export function formatMoney(minor: number, currency = 'BYN'): string {
  if (minor === 0) return 'Бесплатно'
  const n = new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(minor / 100)
  return `${n} ${currency}`
}

export interface TemplateParams {
  eventTitle?: string
  /** ISO-дата события; форматируется в TZ организации при отправке (8.8.5). */
  eventDate?: string
  /** Контекст для форматирования даты и кнопки (заполняется notifierService). */
  organizationId?: number
  eventId?: number
  planName?: string
  /** Сбор, в который внесён взнос (21.2.4). */
  collectionTitle?: string
  /** Конкретный сбор: диплинк уведомления об обещании взноса (21.4.5). */
  collectionId?: number
  /** Куда ведёт кнопка: экран события, платежей организатора, абонементов, сбора. */
  target?: 'event' | 'payments' | 'subscriptions' | 'org' | 'collection' | 'group_page'
  amount?: number
  targetAmount?: number
  participantCount?: number
  currency?: string
  playerName?: string
  method?: string
  needsPayment?: boolean
  refunded?: boolean
  miniAppUrl?: string
  /** Места операции (20.1.2): записано, продвинуто из очереди, оплачено. */
  seats?: number
  /** Места записи в очереди сверх основы («часть в основу, часть в очередь»). */
  waitlistSeats?: number
  /** Оплаченные места, оставшиеся у записи после отклонения неоплаченных (20.1.2). */
  keptSeats?: number
  /** Ответ организатора на запрос приглашения: `true` — приглашение выдано (20.4.7). */
  inviteApproved?: boolean
  /** Название группы для сообщений об исключении (21.2.21): игроку без ссылки в группу. */
  organizationName?: string
  /** Сколько будущих записей отменено исключением (21.2.21). */
  cancelledBookings?: number
  /** Оплаченные места отменённых записей: возврат — только вручную (D-14, 21.2.21). */
  paidSeats?: number
  /** Запрос приглашения организатору: в ленте показывается не как заявка на оплату (20.4.7). */
  inviteRequest?: boolean
  /** Личная ссылка передачи владения (21.4.7): только в сообщении получателю, не хранится. */
  transferUrl?: string
  /** Имя прежнего owner (кто передаёт) и получателя (21.4.7). */
  fromName?: string
  toName?: string
  /** Вид записи ленты организатора (`organizer_action_required`); для модерации — тип шаблона. */
  kind?: string
  /** Решение root по странице группы (24.1.3): причина и «Что исправить»; автор не передаётся. */
  reasonTitle?: string
  note?: string
  /** Обращение в поддержку (29.1.2): id, номер `S-NNNN`, тема; текст ответа поддержки. */
  ticketId?: number
  /** Сообщение обращения, итог доставки которого фиксируется (ответ поддержки). */
  messageId?: number
  ticketNumber?: string
  ticketTopic?: string
  replyText?: string
  /** Новый статус обращения (`support_status_changed`); `autoclose` — закрыто автоматически. */
  ticketStatus?: string
  autoclose?: boolean
}

/** Подписи статусов обращения для пользователя (P-22). */
const SUPPORT_STATUS_LABEL: Record<string, string> = {
  new: 'Новое',
  in_progress: 'В работе',
  answered: 'Есть ответ',
  solved: 'Решено',
}

/** Предел текста ответа в сообщении бота: лимит Telegram 4096 символов вместе с заголовком. */
const SUPPORT_REPLY_MAX = 3500

/** « · мест: N» для операций над несколькими местами; одно место — текст R0.7 без изменений. */
const seatsNote = (p: TemplateParams): string =>
  (p.seats && p.seats > 1 ? `\n🎟 Мест: ${p.seats}` : '') +
  (p.waitlistSeats ? `\n📋 Ещё в очереди: ${p.waitlistSeats}` : '')

/** Рендер уведомления: текст + опциональная клавиатура. */
export function renderMessage(type: NotificationType, p: TemplateParams): RenderedMessage {
  const openBtn = (): KeyboardButton[][] | undefined =>
    p.miniAppUrl
      ? [
          [
            {
              text: p.target === 'payments' ? 'Открыть оплаты' : 'Открыть',
              webAppUrl: p.miniAppUrl,
            },
          ],
        ]
      : undefined

  // кабинет — веб-страница, не Mini App: обычная ссылка
  const cabinetBtn = (): KeyboardButton[][] | undefined =>
    p.miniAppUrl ? [[{ text: 'Открыть кабинет', url: p.miniAppUrl }]] : undefined

  // кнопка действия под ссылкой «Открыть»; id события — не секрет, права проверяет web по Telegram id
  const withAction = (text: string, prefix: 'cx' | 'oa'): KeyboardButton[][] | undefined => {
    const rows = openBtn() ?? []
    if (!p.eventId) return rows.length ? rows : undefined
    return [...rows, [{ text, callbackData: `${prefix}:${p.eventId}` }]]
  }

  // поддержка (29.1.2): «Ответить» открывает переписку в Mini App, «Вопрос решён» — callback бота
  const ticket = `${p.ticketNumber ? esc(p.ticketNumber) : 'Обращение'}${
    p.ticketTopic ? ` · «${esc(p.ticketTopic)}»` : ''
  }`
  const supportButtons = (withSolve: boolean): KeyboardButton[][] | undefined => {
    const rows: KeyboardButton[][] = p.miniAppUrl
      ? [[{ text: 'Ответить', webAppUrl: p.miniAppUrl }]]
      : []
    if (withSolve && p.ticketId)
      rows.push([{ text: 'Вопрос решён', callbackData: `ss:${p.ticketId}` }])
    return rows.length ? rows : undefined
  }
  const supportOpen = (): KeyboardButton[][] | undefined =>
    p.miniAppUrl ? [[{ text: 'Открыть переписку', webAppUrl: p.miniAppUrl }]] : undefined
  // команда поддержки работает в кабинете (R-13): обычная ссылка
  const staffOpen = (): KeyboardButton[][] | undefined =>
    p.miniAppUrl ? [[{ text: 'Открыть обращение', url: p.miniAppUrl }]] : undefined

  const title = p.eventTitle ? esc(p.eventTitle) : 'событие'
  const when = p.eventDate ? `\n📅 ${esc(p.eventDate)}` : ''

  switch (type) {
    case 'booking_confirmed':
      return {
        text: `✅ Вы записаны на <b>${title}</b>${when}${seatsNote(p)}`,
        keyboard: openBtn(),
      }
    // бронь держится до подтверждения оплаты — отдельный текст, чтобы место не считали закреплённым (8.9.1)
    case 'booking_pending_payment':
      return {
        text:
          `📝 Место на <b>${title}</b>${when} забронировано.${seatsNote(p)}\n\n` +
          `💳 Оплатите ${formatMoney(p.amount ?? 0, p.currency)}` +
          (p.method === 'transfer' ? ' переводом' : ' наличными') +
          ` организатору — держим место до подтверждения оплаты.`,
        keyboard: openBtn(),
      }
    case 'booking_waitlisted':
      return {
        text: `📋 Вы в листе ожидания на <b>${title}</b>${when}${seatsNote(p)}\n\nЕсли место освободится, мы сообщим.`,
        keyboard: openBtn(),
      }
    case 'split_booking_reserved':
      return {
        text: `📝 Место на <b>${title}</b>${when} забронировано.\n\nТочная сумма после закрытия записи.`,
        keyboard: openBtn(),
      }
    case 'split_price_settled':
      return {
        text:
          `💳 Запись на <b>${title}</b>${when} закрыта.\n\n` +
          `Ваша доля: ${formatMoney(p.amount ?? 0, p.currency)}.\n` +
          `Оплатите ${formatMoney(p.amount ?? 0, p.currency)}` +
          (p.method === 'transfer' ? ' переводом' : ' наличными') +
          ' организатору.',
        keyboard: openBtn(),
      }
    case 'split_settled_organizer':
      return {
        text:
          `📊 Расчёт для <b>${title}</b>${when} завершён.\n\n` +
          `Распределено: ${formatMoney(p.targetAmount ?? 0, p.currency)}\n` +
          `Участников: ${p.participantCount ?? 0}\nДоли рассчитаны. Ожидается оплата.`,
        keyboard: openBtn(),
      }
    case 'waitlist_promoted':
      return {
        text:
          `🎉 Освободилось место — вы в составе на <b>${title}</b>${when}${seatsNote(p)}` +
          (p.needsPayment ? '\n\n💳 Не забудьте оплатить участие.' : ''),
        keyboard: openBtn(),
      }
    case 'payment_confirmed':
      return {
        text:
          `✅ Оплата ${formatMoney(p.amount ?? 0, p.currency)} подтверждена.\n` +
          (p.planName
            ? `Абонемент «${esc(p.planName)}» активирован.`
            : p.collectionTitle
              ? `Взнос в сбор «${esc(p.collectionTitle)}». Спасибо!`
              : `<b>${title}</b>${when}${seatsNote(p)}`),
        keyboard: openBtn(),
      }
    case 'payment_rejected':
      return {
        text: p.planName
          ? `❌ Оплата абонемента «${esc(p.planName)}» отклонена.\n\nСвяжитесь с организатором.`
          : p.collectionTitle
            ? `❌ Взнос в сбор «${esc(p.collectionTitle)}» отклонён.\n\nСвяжитесь с организатором.`
            : p.keptSeats
              ? `❌ Оплата за <b>${title}</b>${when} отклонена. Неоплаченные места сняты, оплаченных мест: ${p.keptSeats}.\n\nСвяжитесь с организатором.`
              : `❌ Оплата за <b>${title}</b>${when} отклонена. Запись отменена.\n\nСвяжитесь с организатором.`,
        keyboard: openBtn(),
      }
    case 'payment_pending_organizer':
      return {
        text:
          `💰 Новая заявка на оплату\n` +
          (p.planName
            ? `Абонемент «${esc(p.planName)}»\n`
            : p.collectionTitle
              ? `Взнос в сбор «${esc(p.collectionTitle)}»\n`
              : `<b>${title}</b>${when}\n`) +
          `Игрок: ${esc(p.playerName ?? '—')}\n` +
          (p.seats && p.seats > 1 ? `Мест: ${p.seats}\n` : '') +
          `Сумма: ${formatMoney(p.amount ?? 0, p.currency)}` +
          (p.method ? ` (${p.method === 'transfer' ? 'перевод' : 'наличные'})` : ''),
        keyboard: openBtn(),
      }
    case 'event_cancelled':
      return {
        text:
          `⚠️ Событие отменено: <b>${title}</b>${when}` +
          (p.refunded ? '\n\n💸 Оплата возвращена / занятие восстановлено.' : ''),
        keyboard: openBtn(),
      }
    case 'reminder_24h':
      return {
        text: `🏐 Напоминание: завтра <b>${title}</b>${when}`,
        keyboard: withAction('Не смогу прийти', 'cx'),
      }
    case 'reminder_2h':
      return {
        text: `⏰ Через 2 часа: <b>${title}</b>${when}\n\nДо встречи!`,
        keyboard: withAction('Не смогу', 'cx'),
      }
    case 'booking_opened':
      return { text: `📣 Запись открыта: <b>${title}</b>${when}`, keyboard: openBtn() }
    // предложение места из листа ожидания с TTL 30 мин (D-03)
    case 'waitlist_offer':
      return {
        text:
          `🎉 Освободилось место на <b>${title}</b>${when}${seatsNote(p)}\n\n` +
          `Подтвердите участие в течение 30 мин — иначе место уйдёт следующему в очереди.`,
        keyboard: withAction('Беру место', 'oa'),
      }
    // запрос приглашения на событие `invite`: организатору — запрос, игроку — ответ (20.4.7)
    case 'invite_request_organizer':
      return {
        text:
          `🔑 Запрос приглашения\n<b>${title}</b>${when}\n` +
          `Игрок: ${esc(p.playerName ?? '—')}\n\nОтветьте на запрос, чтобы игрок смог записаться.`,
        keyboard: openBtn(),
      }
    case 'invite_request_decided':
      return {
        text: p.inviteApproved
          ? `🎟 Организатор пригласил вас на <b>${title}</b>${when}\n\n` +
            `Приглашение одноразовое. Место не держится, пока вы не запишетесь.`
          : `Организатор не смог пригласить вас на <b>${title}</b>${when}.\n\n` +
            `Вы можете отправить запрос снова.`,
        keyboard: openBtn(),
      }
    // исключение без блокировки (21.2.21): вернуться можно по новому приглашению
    case 'member_excluded':
      return {
        text:
          `Вас исключили из группы <b>${p.organizationName ? esc(p.organizationName) : 'группа'}</b>.` +
          (p.cancelledBookings
            ? `

Будущие записи отменены: ${p.cancelledBookings}. Деньги за оплаченные места ` +
              `автоматически не возвращаются — уточните у организатора.`
            : '') +
          `

Абонемент остаётся за вами. Вы можете вернуться по новому приглашению организатора.`,
      }
    case 'member_excluded_organizer':
      return {
        text:
          `Игрок ${esc(p.playerName ?? '—')} исключён из группы.
` +
          `Отменено будущих записей: ${p.cancelledBookings ?? 0}` +
          (p.paidSeats
            ? `
💸 Оплаченных мест: ${p.paidSeats} — возврат автоматически не делается, ` +
              `верните деньги вручную.`
            : ''),
        keyboard: openBtn(),
      }
    // передача владения (21.4.7): `eventDate` здесь — срок ссылки в часовом поясе группы
    case 'ownership_transfer_link':
      return {
        text:
          `🔑 ${esc(p.fromName ?? 'Владелец')} передаёт вам группу ` +
          `<b>${p.organizationName ? esc(p.organizationName) : 'группа'}</b>.` +
          (p.eventDate
            ? `
⏳ Ссылка действует до ${esc(p.eventDate)}.`
            : '') +
          `

Принять можете только вы, под своей учётной записью. После принятия владельцем ` +
          `станете вы, прежний владелец — организатором. Не пересылайте ссылку.` +
          (p.transferUrl
            ? `

<a href="${esc(p.transferUrl).replace(/"/g, '&quot;')}">Принять передачу</a>`
            : ''),
        keyboard: p.transferUrl ? [[{ text: 'Принять передачу', url: p.transferUrl }]] : undefined,
      }
    case 'ownership_transfer_accepted':
      return {
        text:
          `✅ ${esc(p.toName ?? 'Участник')} принял передачу группы ` +
          `<b>${p.organizationName ? esc(p.organizationName) : 'группа'}</b>.

` +
          `Теперь он владелец, вы — организатор.`,
        keyboard: openBtn(),
      }
    case 'ownership_transfer_cancelled':
      return {
        text:
          `Передача группы <b>${p.organizationName ? esc(p.organizationName) : 'группа'}</b> ` +
          `отменена, ссылка больше не работает. Владелец — вы.`,
        keyboard: openBtn(),
      }
    case 'ownership_transfer_expired':
      return {
        text:
          `⌛ Срок ссылки передачи группы <b>${p.organizationName ? esc(p.organizationName) : 'группа'}</b> ` +
          `истёк, передача не состоялась. Владелец — вы; чтобы передать группу, начните заново.`,
        keyboard: openBtn(),
      }
    case 'ownership_transfer_cancelled_recipient':
      return {
        text:
          `${esc(p.fromName ?? 'Владелец')} отменил передачу вам группы ` +
          `<b>${p.organizationName ? esc(p.organizationName) : 'группа'}</b>. ` +
          `Ссылка из прежнего сообщения больше не работает.`,
      }
    case 'ownership_transfer_expired_recipient':
      return {
        text:
          `⌛ Срок ссылки на передачу вам группы ` +
          `<b>${p.organizationName ? esc(p.organizationName) : 'группа'}</b> истёк, ` +
          `передача не состоялась. Ссылка из прежнего сообщения больше не работает.`,
      }
    // решение root по странице группы (24.1.3); «Открыть кабинет» — раздел «Страница группы»
    case 'group_page_hidden':
    case 'group_page_noindex': {
      const hidden = type === 'group_page_hidden'
      const group = p.organizationName ? esc(p.organizationName) : 'группа'
      return {
        text:
          `${hidden ? '⛔ <b>Страница группы скрыта</b>' : '🔍 <b>Страница закрыта от поиска</b>'}
` +
          `«${group}» · ${hidden ? 'по ссылке теперь не открывается' : 'по ссылке открывается, в поиске её нет'}
` +
          `Причина: ${p.reasonTitle ? esc(p.reasonTitle) : '—'}` +
          (p.note
            ? `
${esc(p.note)}`
            : ''),
        keyboard: cabinetBtn(),
      }
    }
    case 'group_page_restored':
      return {
        text:
          `✅ <b>Решение администрации снято</b>
` +
          `«${p.organizationName ? esc(p.organizationName) : 'группа'}» · страница снова открывается ` +
          `по ссылке; индексацию решает ваша настройка.`,
        keyboard: cabinetBtn(),
      }
    case 'support_ticket_received':
      return {
        text:
          `📨 <b>Обращение принято</b>\n${ticket}\n\n` +
          `Ответим в рабочее время: пн–пт 9:00–20:00, сб–вс 10:00–18:00. Ответ придёт сюда.`,
        keyboard: supportOpen(),
      }
    case 'support_reply': {
      const body = p.replyText ?? ''
      // по code points: срез по UTF-16 разорвал бы суррогатную пару (эмодзи) на границе
      const points = Array.from(body)
      const text =
        points.length > SUPPORT_REPLY_MAX ? `${points.slice(0, SUPPORT_REPLY_MAX).join('')}…` : body
      return {
        text: `💬 <b>Ответ поддержки</b>\n${ticket}\n\n${esc(text)}`,
        keyboard: supportButtons(true),
      }
    }
    case 'support_status_changed':
      return {
        text:
          `🔄 ${ticket}\n` +
          `Статус: <b>${esc(SUPPORT_STATUS_LABEL[p.ticketStatus ?? ''] ?? p.ticketStatus ?? '—')}</b>`,
        keyboard: supportOpen(),
      }
    case 'support_autoclose_warning':
      return {
        text:
          `⏳ <b>Закроем через сутки</b>\n${ticket}\n\n` +
          `Если вопрос остался — ответьте, и мы продолжим. Если всё решено — нажмите «Вопрос решён».`,
        keyboard: supportButtons(true),
      }
    case 'support_closed':
      return {
        text:
          `✅ <b>Обращение закрыто</b>\n${ticket}\n\n` +
          (p.autoclose ? `3 дня без ответа — закрыли автоматически. ` : '') +
          `Если вопрос вернётся — ответьте в течение 7 дней.`,
        keyboard: supportButtons(false),
      }
    case 'support_staff_new_ticket':
      return { text: `🆕 <b>Новое обращение</b>\n${ticket}`, keyboard: staffOpen() }
    case 'support_staff_user_reply':
      return { text: `💬 <b>Ответ пользователя</b>\n${ticket}`, keyboard: staffOpen() }
    case 'waitlist_offer_expired':
      return {
        text:
          `⌛ Вы не подтвердили место на <b>${title}</b>${when} за 30 мин.\n\n` +
          `Место передано следующему, запись в листе ожидания снята.`,
        keyboard: openBtn(),
      }
  }
}

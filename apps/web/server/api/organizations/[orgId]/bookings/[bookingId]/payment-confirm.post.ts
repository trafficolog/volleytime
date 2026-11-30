import { paymentClaimService, requireOrgMember } from '@volley-time/core'

defineRouteMeta({
  openAPI: {
    tags: ['bookings'],
    summary: 'Подтвердить оплату записи или отклонить «Я оплатил»',
    description:
      'Владелец и организатор; тренер — только своего события и с флагом «Принимает оплату» ' +
      '(30.2.2, P-20). confirm: все неоплаченные места записи → оплачены, доход кассы по каждому ' +
      'платежу в той же транзакции, автор — подтвердивший; заявление не обязательно (наличные на ' +
      'игре). reject: заявление отклонено, платёж и запись остаются, игрок может отметить снова. ' +
      'Повтор и гонка двух решений — 409.',
    parameters: [
      { in: 'path', name: 'orgId', required: true, schema: { type: 'integer' } },
      { in: 'path', name: 'bookingId', required: true, schema: { type: 'integer' } },
    ],
    requestBody: {
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              decision: { type: 'string', enum: ['confirm', 'reject'], default: 'confirm' },
            },
          },
        },
      },
    },
    responses: {
      200: { description: '{ claim: PaymentClaimView }' },
      403: { description: 'Нет права принимать оплату события (forbidden.accept_payment)' },
      404: { description: 'Запись не этой группы (booking.not_found)' },
      409: {
        description:
          'Уже оплачено (payment.not_pending); отклонять нечего (payment.claim_not_found)',
      },
      422: { description: 'Запись или событие отменены; денег к оплате нет; тело не по схеме' },
    },
  },
})

export default defineApiHandler(async (event) => {
  requireOrgMember(event.context.member ?? null)
  const ctx = createServiceContextFromEvent(event)
  const bookingId = Number(getRouterParam(event, 'bookingId'))
  const orgId = event.context.organization!.id
  const body = await readBody(event)
  const claim = await withNotifications((notifications) =>
    paymentClaimService.decide({ ...ctx, notifications }, orgId, bookingId, body ?? {}),
  )
  return { claim }
})

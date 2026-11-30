import { paymentClaimService, requireOrgMember } from '@volley-time/core'

defineRouteMeta({
  openAPI: {
    tags: ['bookings'],
    summary: '«Я оплатил»: игрок отмечает оплату своей записи',
    description:
      'Отметка на всех неоплаченных местах записи (30.2.2, P-20): способ transfer (перевёл на ' +
      'карту) или cash (отдам наличными на игре). Платёж остаётся pending, касса не меняется до ' +
      'подтверждения. Повтор с тем же способом ничего не меняет; новый способ заменяет прежний; ' +
      'после отказа отметку можно поставить снова. В журнал — payment.claimed.',
    parameters: [
      { in: 'path', name: 'orgId', required: true, schema: { type: 'integer' } },
      { in: 'path', name: 'bookingId', required: true, schema: { type: 'integer' } },
    ],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['method'],
            properties: { method: { type: 'string', enum: ['transfer', 'cash'] } },
          },
        },
      },
    },
    responses: {
      200: { description: '{ claim: PaymentClaimView }' },
      404: { description: 'Запись не этой группы или чужая (booking.not_found)' },
      409: { description: 'Уже оплачено (payment.not_pending)' },
      422: {
        description:
          'Запись или событие отменены (booking.not_payable); денег к оплате нет — абонемент, ' +
          'бесплатно, split до расчёта (booking.payment_not_required); тело не по схеме',
      },
    },
  },
})

export default defineApiHandler(async (event) => {
  requireOrgMember(event.context.member ?? null)
  const ctx = createServiceContextFromEvent(event)
  const bookingId = Number(getRouterParam(event, 'bookingId'))
  const body = await readBody(event)
  const orgId = event.context.organization!.id
  return { claim: await paymentClaimService.claim(ctx, orgId, bookingId, body ?? {}) }
})

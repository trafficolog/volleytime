import { paymentClaimService, requireOrgMember } from '@volley-time/core'

defineRouteMeta({
  openAPI: {
    tags: ['bookings'],
    summary: '«Снять отметку»: игрок отменяет своё «Я оплатил»',
    description:
      'Снимает отметку об оплате с неоплаченных мест своей записи (30.2.2, P-20). Без отметки ' +
      'ничего не меняется; после подтверждения — 409. В журнал — payment.claim_withdrawn.',
    parameters: [
      { in: 'path', name: 'orgId', required: true, schema: { type: 'integer' } },
      { in: 'path', name: 'bookingId', required: true, schema: { type: 'integer' } },
    ],
    responses: {
      200: { description: '{ claim: PaymentClaimView }' },
      404: { description: 'Запись не этой группы или чужая (booking.not_found)' },
      409: { description: 'Уже оплачено (payment.not_pending)' },
      422: { description: 'Запись или событие отменены; денег к оплате нет' },
    },
  },
})

export default defineApiHandler(async (event) => {
  requireOrgMember(event.context.member ?? null)
  const ctx = createServiceContextFromEvent(event)
  const bookingId = Number(getRouterParam(event, 'bookingId'))
  const orgId = event.context.organization!.id
  return { claim: await paymentClaimService.withdraw(ctx, orgId, bookingId) }
})

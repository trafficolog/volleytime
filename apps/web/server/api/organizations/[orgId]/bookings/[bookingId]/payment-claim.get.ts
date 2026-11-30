import { paymentClaimService, requireOrgMember } from '@volley-time/core'

defineRouteMeta({
  openAPI: {
    tags: ['bookings'],
    summary: 'Статус оплаты записи («Я оплатил»)',
    description:
      'Статус оплаты записи (30.2.2, P-20): unpaid, claimed (игрок отметил, ждёт подтверждения), ' +
      'rejected, confirmed, not_required; сумма в минорных единицах. Игрок — своей записи; ' +
      'владелец, организатор и тренер события с флагом «Принимает оплату».',
    parameters: [
      { in: 'path', name: 'orgId', required: true, schema: { type: 'integer' } },
      { in: 'path', name: 'bookingId', required: true, schema: { type: 'integer' } },
    ],
    responses: {
      200: {
        description:
          '{ claim: { bookingId, state, claimMethod, claimedAt, amount, currency, seats } }',
      },
      403: { description: 'Тренер события без флага оплаты (forbidden.accept_payment)' },
      404: { description: 'Запись не этой группы или чужая (booking.not_found)' },
    },
  },
})

export default defineApiHandler(async (event) => {
  requireOrgMember(event.context.member ?? null)
  const ctx = createServiceContextFromEvent(event)
  const bookingId = Number(getRouterParam(event, 'bookingId'))
  return { claim: await paymentClaimService.read(ctx, event.context.organization!.id, bookingId) }
})

import { organizationService } from '@volley-time/core'

defineRouteMeta({
  openAPI: {
    tags: ['me'],
    summary: 'Запомнить режим Mini App в группе',
    description:
      '30.1.3 (M-25): последний режим Mini App («Играю», «Управляю», «Веду») запоминается на ' +
      'своём действующем членстве. Допустимы только режимы роли в этой группе: owner и organizer — ' +
      'play и manage, coach — play и coach, игрок — play. Чужая группа, заявка, удалённая группа — 404.',
    parameters: [{ in: 'path', name: 'groupId', required: true, schema: { type: 'integer' } }],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['lastMode'],
            additionalProperties: false,
            properties: { lastMode: { type: 'string', enum: ['play', 'manage', 'coach'] } },
          },
        },
      },
    },
    responses: {
      200: { description: '{ organizationId, lastMode }' },
      401: { description: 'Нет сессии' },
      404: { description: 'Нет действующего членства в группе' },
      422: { description: 'Неизвестный режим или режим не своей роли' },
    },
  },
})

export default defineApiHandler(async (event) => {
  const user = await requireAuth(event)
  const groupId = pathId(getRouterParam(event, 'groupId'))
  const body = await readBody(event)
  return organizationService.setLastMode({ userId: user.id }, groupId, body ?? {})
})

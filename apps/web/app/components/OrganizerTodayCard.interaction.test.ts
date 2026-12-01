// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import OrganizerTodayCard from './OrganizerTodayCard.vue'

const event = {
  id: 71,
  title: 'Основа',
  status: 'published',
  startsAt: '2026-11-20T17:00:00.000Z',
  endsAt: '2026-11-20T19:00:00.000Z',
  capacity: 12,
  taken: 9,
}

function mountCard(over: Record<string, unknown> = {}) {
  return mount(OrganizerTodayCard, {
    props: { orgId: 30, event, tz: 'Europe/Minsk', ...over },
    global: {
      stubs: {
        NuxtLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
        VtIcon: { template: '<i />' },
      },
    },
  })
}

describe('OrganizerTodayCard (30.2.3, M-26)', () => {
  it('«Сегодня · Основа в 20:00» leads to the roster of the event', () => {
    const w = mountCard()
    expect(w.text()).toContain('Сегодня · Основа в 20:00')
    expect(w.text()).toContain('9 / 12')
    expect(w.get('a').attributes('href')).toBe('/m/orgs/30/events/71/roster')
  })

  it('says which action it opens: «Состав и отметка»', () => {
    expect(mountCard().text()).toContain('Состав и отметка')
  })
})

// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import Segment from './vt/Segment.vue'
import MemberModeBar from './MemberModeBar.vue'

const VtSheet = {
  props: ['modelValue', 'title'],
  template: '<div v-if="modelValue" role="dialog" :aria-label="title"><slot /></div>',
}

function mountBar(mode: string, modes = ['play', 'manage']) {
  return mount(MemberModeBar, {
    props: {
      label: 'VolleyTime Минск · владелец',
      options: modes.map((value) => ({
        value,
        label: { play: 'Играю', manage: 'Управляю', coach: 'Веду' }[value]!,
      })),
      mode,
    },
    global: { components: { VtSegment: Segment }, stubs: { VtSheet } },
  })
}

/** Task 30.1.3 (M-25): полоса режима под статус-баром и кнопка «?». */
describe('MemberModeBar (30.1.3)', () => {
  it('shows the group with the role and the mode segment', () => {
    const wrapper = mountBar('manage')
    expect(wrapper.text()).toContain('VolleyTime Минск · владелец')
    const radios = wrapper.findAll('[role="radio"]')
    expect(radios.map((r) => r.text())).toEqual(['Играю', 'Управляю'])
    expect(radios[1]!.attributes('aria-checked')).toBe('true')
  })

  it('emits the chosen mode', async () => {
    const wrapper = mountBar('coach', ['play', 'coach'])
    await wrapper.findAll('[role="radio"]')[0]!.trigger('click')
    expect(wrapper.emitted('change')).toEqual([['play']])
  })

  it('opens help from the «?» button in any mode', async () => {
    for (const mode of ['play', 'manage']) {
      const wrapper = mountBar(mode)
      const help = wrapper.get('button[aria-label="Помощь и поддержка"]')
      await help.trigger('click')
      expect(wrapper.find('[role="dialog"][aria-label="Помощь и поддержка"]').exists()).toBe(true)
    }
  })
})

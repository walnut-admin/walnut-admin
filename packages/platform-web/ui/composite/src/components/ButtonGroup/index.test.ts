import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ButtonGroup from './index.vue'

describe('buttonGroup', () => {
  it('按 groups 顺序渲染按钮并透传文案', () => {
    const wrapper = mount(ButtonGroup, {
      props: {
        groups: [{ textProp: 'Save' }, { textProp: 'Cancel' }],
      },
    })

    const buttons = wrapper.findAll('button')
    expect(buttons).toHaveLength(2)
    expect(buttons.map((button) => button.text())).toEqual(['Save', 'Cancel'])

    wrapper.unmount()
  })

  it('把单条 item 的 naive 按钮 props 透传给对应按钮', () => {
    const wrapper = mount(ButtonGroup, {
      props: {
        groups: [{ textProp: 'Primary', type: 'primary' }, { textProp: 'Default' }],
      },
    })

    const buttons = wrapper.findAll('button')
    expect(buttons[0]?.classes()).toContain('n-button--primary-type')
    expect(buttons[1]?.classes()).not.toContain('n-button--primary-type')

    wrapper.unmount()
  })
})

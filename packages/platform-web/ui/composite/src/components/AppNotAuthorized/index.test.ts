import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import AppNotAuthorized from './index.vue'

describe('appNotAuthorized', () => {
  it('未 provide i18n 座位时渲染英文 fallback 文案，而不是裸 key', () => {
    const wrapper = mount(AppNotAuthorized)

    expect(wrapper.text()).toContain('Unauthorized')
    expect(wrapper.text()).toContain('Please contact the administrator')
    expect(wrapper.text()).not.toContain('app.authorize.tip')

    wrapper.unmount()
  })

  it('presetWidth / presetHeight 落到外层容器样式上', () => {
    const wrapper = mount(AppNotAuthorized, {
      props: { presetWidth: '320px', presetHeight: '200px' },
    })

    const style = wrapper.attributes('style')
    expect(style).toContain('width: 320px')
    expect(style).toContain('height: 200px')

    wrapper.unmount()
  })
})

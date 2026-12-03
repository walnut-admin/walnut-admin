import { addIcon } from '@iconify/vue'
import { mount } from '@vue/test-utils'
import { beforeAll, describe, expect, it } from 'vitest'
import Arrow from './index.vue'

/**
 * 预置图标数据：WIcon 走 @iconify/vue 的 `loadIcons`，未预置时会发 API 请求。
 * 组件冒烟测试不该依赖网络，这里只在 iconify 的内存 storage 里补一条数据。
 */
beforeAll(() => {
  addIcon('ant-design:down-outlined', {
    body: '<path d="M0 0h24v24H0z" />',
    width: 24,
    height: 24,
  })
})

describe('arrow', () => {
  it('默认 active=false：渲染默认图标与 w-arrow，不挂旋转激活类', () => {
    const wrapper = mount(Arrow)

    expect(wrapper.find('svg').exists()).toBe(true)
    expect(wrapper.classes()).toContain('w-arrow')
    expect(wrapper.classes()).not.toContain('w-arrow--active')

    wrapper.unmount()
  })

  it('active 时挂 w-arrow 与 w-arrow--active，并保留方向类', () => {
    const wrapper = mount(Arrow, { props: { active: true, left: true } })

    expect(wrapper.classes()).toEqual(
      expect.arrayContaining(['w-arrow', 'w-arrow--active', 'left']),
    )

    wrapper.unmount()
  })

  it('active=false 时不挂激活类，right 方向类仍然生效', () => {
    const wrapper = mount(Arrow, { props: { active: false, right: true } })

    expect(wrapper.classes()).toContain('w-arrow')
    expect(wrapper.classes()).toContain('right')
    expect(wrapper.classes()).not.toContain('w-arrow--active')

    wrapper.unmount()
  })
})

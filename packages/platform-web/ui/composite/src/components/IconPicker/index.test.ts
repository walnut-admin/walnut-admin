import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import IconPicker from './index.vue'

// WIcon 会用 @iconify/vue 发起网络请求；冒烟只验证 tab / 分页派生，图标本体用空实现占位
vi.mock('@iconify/vue', () => ({
  Icon: { name: 'Icon', props: { icon: String }, render: () => null },
  iconLoaded: () => true,
  loadIcons: () => () => {},
}))

// 只断言 tab 的 name（naive 2.45.3 的标签文本在 jsdom 下渲染成注释，属上游行为；
// name 才是 tab 分组的契约，文本由 locale 包提供）
function getTabNames() {
  return [...document.body.querySelectorAll('.n-tabs-tab')].map((el) =>
    el.getAttribute('data-name'),
  )
}

async function openPicker(wrapper: ReturnType<typeof mount>) {
  await wrapper.find('input').trigger('click')
  await nextTick()
  await nextTick()
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('iconPicker', () => {
  it('省略 sets 时按 icons 的前缀去重派生 tab 分组', async () => {
    const wrapper = mount(IconPicker, {
      props: {
        icons: ['ant-design:home-outlined', 'ant-design:user-outlined', 'mdi:home'],
        value: '',
      },
      attachTo: document.body,
    })

    await openPicker(wrapper)

    expect(getTabNames()).toEqual(['All', 'ant-design', 'mdi'])

    wrapper.unmount()
  })

  it('过滤没有图标的前缀，模型前缀不在生效分组里时回落 All', async () => {
    const wrapper = mount(IconPicker, {
      props: {
        icons: ['ant-design:home-outlined'],
        sets: ['ant-design', 'mdi'],
        value: 'mdi:home',
      },
      attachTo: document.body,
    })

    await openPicker(wrapper)

    expect(getTabNames()).toEqual(['All', 'ant-design'])
    // 模型值前缀 `mdi` 已被过滤掉；回落 All 后 ant-design 的图标仍可见（原实现是空列表）
    expect(document.body.querySelector('[title="ant-design:home-outlined"]')).not.toBeNull()

    wrapper.unmount()
  })

  it('宿主传入的 sets 按给定顺序渲染，并从 icons 中过滤掉不存在的分组', async () => {
    const wrapper = mount(IconPicker, {
      props: {
        icons: ['mdi:home', 'ant-design:home-outlined'],
        sets: ['mdi', 'carbon', 'ant-design'],
        value: '',
      },
      attachTo: document.body,
    })

    await openPicker(wrapper)

    expect(getTabNames()).toEqual(['All', 'mdi', 'ant-design'])

    wrapper.unmount()
  })
})

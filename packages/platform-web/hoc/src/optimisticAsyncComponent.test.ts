import type { Component } from 'vue'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, onMounted, ref } from 'vue'
import { createOptimisticAsyncComponent, resetLoaderCaches } from './optimisticAsyncComponent'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const Content = defineComponent({
  name: 'WalnutHocTestContent',
  setup: () => () => h('div', { class: 'hoc-test-content' }, 'content'),
})

const ReadyContent = defineComponent({
  name: 'WalnutHocTestReadyContent',
  emits: ['contentReady'],
  setup(_, { emit }) {
    onMounted(() => emit('contentReady'))
    return () => h('div', { class: 'hoc-test-ready' }, 'ready')
  },
})

const ContentA = defineComponent({
  name: 'WalnutHocTestContentA',
  setup: () => () => h('div', { class: 'hoc-test-content-a' }, 'a'),
})

const ContentB = defineComponent({
  name: 'WalnutHocTestContentB',
  setup: () => () => h('div', { class: 'hoc-test-content-b' }, 'b'),
})

/** 等一轮微任务 + 撤壳时序（最短展示 0 时是 setTimeout 0 + 双 rAF） */
async function flush(delay = 80): Promise<void> {
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, delay))
  await nextTick()
}

describe('createOptimisticAsyncComponent', () => {
  beforeEach(() => {
    // 模块级缓存跨用例残留会让「热路径 / 冷路径」断言假绿或假红
    resetLoaderCaches()
  })

  it('即时模式：先挂默认壳，loader resolve 后撤壳并渲染真实组件', async () => {
    const pending = deferred<Component>()
    const AsyncComp = createOptimisticAsyncComponent(() => pending.promise, {
      minVisibleMs: 0,
      fadeMs: 0,
    })

    const wrapper = mount(AsyncComp)
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(true)

    pending.resolve(Content)
    await flush()

    expect(wrapper.find('.hoc-test-content').exists()).toBe(true)
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('延迟模式：trigger 未为真时不加载、不挂壳', async () => {
    const loader = vi.fn(() => Promise.resolve(Content))
    const AsyncComp = createOptimisticAsyncComponent(loader, { triggerProp: 'visible' })

    const wrapper = mount(AsyncComp)
    await flush(20)

    expect(loader).not.toHaveBeenCalled()
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('延迟模式：触发后壳上屏，内容 contentReady 后撤壳', async () => {
    const AsyncComp = createOptimisticAsyncComponent(() => Promise.resolve(ReadyContent), {
      triggerProp: 'visible',
      minVisibleMs: 0,
      fadeMs: 0,
    })

    const wrapper = mount(AsyncComp, { attrs: { visible: true } })
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(true)

    await flush()

    expect(wrapper.find('.hoc-test-ready').exists()).toBe(true)
    expect(wrapper.find('[data-walnut-hoc-content]').attributes('inert')).toBeUndefined()
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('热路径：第二次挂载命中 resolved 缓存，同步渲染且不出现壳', async () => {
    const AsyncComp = createOptimisticAsyncComponent(() => Promise.resolve(Content), {
      minVisibleMs: 0,
      fadeMs: 0,
    })

    const first = mount(AsyncComp)
    await flush()
    first.unmount()

    const second = mount(AsyncComp)
    await nextTick()

    expect(second.find('[data-walnut-hoc-shell]').exists()).toBe(false)
    expect(second.find('.hoc-test-content').exists()).toBe(true)
    second.unmount()
  })

  it('延迟模式：trigger 转假后按 destroyAfter 销毁，重开命中缓存直接重建', async () => {
    const visible = ref(true)
    const AsyncComp = createOptimisticAsyncComponent(() => Promise.resolve(ReadyContent), {
      triggerProp: 'visible',
      minVisibleMs: 0,
      fadeMs: 0,
      destroyAfter: 20,
    })
    const Host = defineComponent({
      setup: () => () => h(AsyncComp, { visible: visible.value }),
    })

    const wrapper = mount(Host)
    await flush()
    expect(wrapper.find('.hoc-test-ready').exists()).toBe(true)

    visible.value = false
    await nextTick()
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(false)
    // destroyAfter 到点前实例保活
    expect(wrapper.find('.hoc-test-ready').exists()).toBe(true)

    await flush(60)
    expect(wrapper.find('.hoc-test-ready').exists()).toBe(false)

    // 重开：resolved 缓存命中，壳不进入渲染，内容直接重建
    visible.value = true
    await nextTick()
    expect(wrapper.find('.hoc-test-ready').exists()).toBe(true)
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('错误面：loader reject 且非 fetch 错误时展示自绘错误文本', async () => {
    const AsyncComp = createOptimisticAsyncComponent(() => Promise.reject(new Error('boom')), {
      minVisibleMs: 0,
    })

    const wrapper = mount(AsyncComp)
    await flush(20)

    expect(wrapper.text()).toContain('加载失败')
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('loader 身份键：源码文本相同、闭包不同也互不共享缓存槽（P0 回归）', async () => {
    // 同一处源码生成的两个闭包：toString() 完全一致、行为不同（componentMap.register 的形态）
    const make = (component: Component) => () => Promise.resolve(component)
    const loaderA = make(ContentA)
    const loaderB = make(ContentB)
    expect(loaderA.toString()).toBe(loaderB.toString())

    const AsyncA = createOptimisticAsyncComponent(loaderA, { minVisibleMs: 0, fadeMs: 0 })
    const AsyncB = createOptimisticAsyncComponent(loaderB, { minVisibleMs: 0, fadeMs: 0 })

    const wrapperA = mount(AsyncA)
    const wrapperB = mount(AsyncB)
    await flush()

    expect(wrapperA.find('.hoc-test-content-a').exists()).toBe(true)
    expect(wrapperA.find('.hoc-test-content-b').exists()).toBe(false)
    expect(wrapperB.find('.hoc-test-content-b').exists()).toBe(true)
    expect(wrapperB.find('.hoc-test-content-a').exists()).toBe(false)

    wrapperA.unmount()
    wrapperB.unmount()
  })
})

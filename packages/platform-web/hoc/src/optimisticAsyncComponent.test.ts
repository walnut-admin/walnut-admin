import type { Component } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, onMounted, ref } from 'vue'
import { createOptimisticAsyncComponent, resetLoaderCaches } from './optimisticAsyncComponent'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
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

/**
 * 推进假时钟并冲掉 Vue 的微任务队列。
 * 默认 400ms 足够覆盖「最短展示 + 双 rAF + Transition 收尾」。
 */
async function flush(ms = 400): Promise<void> {
  await nextTick()
  await vi.advanceTimersByTimeAsync(ms)
  await nextTick()
}

/** rAF 调用计数（unmount 后不再排帧的守卫）。 */
let rafCalls = 0

describe('createOptimisticAsyncComponent', () => {
  beforeEach(() => {
    // 模块级缓存跨用例残留会让「热路径 / 冷路径」断言假绿或假红
    resetLoaderCaches()
    // 假时钟 + rAF 桥接到 setTimeout：CI 上不受真实帧率 / 机器负载影响
    vi.useFakeTimers()
    rafCalls = 0
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback): number => {
      rafCalls += 1
      return setTimeout(() => cb(Date.now()), 0) as unknown as number
    })
    vi.stubGlobal('cancelAnimationFrame', (handle: number): void => clearTimeout(handle))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('即时模式：壳流内、最短展示后撤壳并渲染真实内容', async () => {
    const pending = deferred<Component>()
    const AsyncComp = createOptimisticAsyncComponent(() => pending.promise, {
      minVisibleMs: 100,
      fadeMs: 0,
    })

    const wrapper = mount(AsyncComp)
    const shell = wrapper.find('[data-walnut-hoc-shell]')
    expect(shell.exists()).toBe(true)
    // P1：即时模式壳不依赖定位祖先（旧实现会在内容挂载后 absolute 到视口中心）
    expect(shell.attributes('style')).not.toMatch(/position:\s*absolute/)

    pending.resolve(Content)
    await nextTick()
    await vi.advanceTimersByTimeAsync(20)
    await nextTick()

    // 最短展示未到：壳还在；内容不与壳同帧占位（流内双份会把宿主撑高）
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(true)
    expect(wrapper.find('.hoc-test-content').exists()).toBe(false)

    await flush()
    expect(wrapper.find('.hoc-test-content').exists()).toBe(true)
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

  it('loader 身份键的正向语义：同一函数引用跨创建点仍命中缓存', async () => {
    const loader = vi.fn(() => Promise.resolve(Content))
    const First = createOptimisticAsyncComponent(loader, { minVisibleMs: 0, fadeMs: 0 })
    const first = mount(First)
    await flush()
    first.unmount()

    // 第二次 create 用同一个 loader 函数引用：setup 即命中 resolved 缓存，壳不进入渲染
    const Second = createOptimisticAsyncComponent(loader, { minVisibleMs: 0, fadeMs: 0 })
    const second = mount(Second)
    await nextTick()

    expect(loader).toHaveBeenCalledTimes(1)
    expect(second.find('.hoc-test-content').exists()).toBe(true)
    expect(second.find('[data-walnut-hoc-shell]').exists()).toBe(false)
    second.unmount()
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

  it('延迟模式：trigger 未为真时不加载、不挂壳、不挂内容', async () => {
    const loader = vi.fn(() => Promise.resolve(Content))
    const AsyncComp = createOptimisticAsyncComponent(loader, { triggerProp: 'visible' })

    const wrapper = mount(AsyncComp)
    await flush(20)

    expect(loader).not.toHaveBeenCalled()
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(false)
    expect(wrapper.find('.hoc-test-content').exists()).toBe(false)
    wrapper.unmount()
  })

  it('延迟模式：setup 不采纳缓存，trigger 为真时才从缓存挂载（P2-1）', async () => {
    const loader = vi.fn(() => Promise.resolve(Content))
    const AsyncComp = createOptimisticAsyncComponent(loader, {
      triggerProp: 'visible',
      minVisibleMs: 0,
      fadeMs: 0,
    })
    // 预热缓存（等价于宿主预取 / 上次打开过）
    await AsyncComp.preload()
    await flush(10)

    const visible = ref(false)
    const Host = defineComponent({
      setup: () => () => h(AsyncComp, { visible: visible.value }),
    })
    const wrapper = mount(Host)
    await flush(10)

    expect(wrapper.find('.hoc-test-content').exists()).toBe(false)
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(false)

    visible.value = true
    await nextTick()
    expect(wrapper.find('.hoc-test-content').exists()).toBe(true)
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('延迟模式：触发后壳上屏，contentReady 后撤壳并摘除 inert/aria-hidden', async () => {
    const AsyncComp = createOptimisticAsyncComponent(() => Promise.resolve(ReadyContent), {
      triggerProp: 'visible',
      minVisibleMs: 0,
      fadeMs: 0,
    })

    const wrapper = mount(AsyncComp, { attrs: { visible: true } })
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(true)

    await flush()

    expect(wrapper.find('.hoc-test-ready').exists()).toBe(true)
    const contentEl = wrapper.find('[data-walnut-hoc-content]')
    expect(contentEl.attributes('inert')).toBeUndefined()
    expect(contentEl.attributes('aria-hidden')).toBeUndefined()
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('延迟模式：壳持有期内容 inert/aria-hidden + 壳 absolute 绑 stage，probe 命中后撤壳', async () => {
    const AsyncComp = createOptimisticAsyncComponent(() => Promise.resolve(Content), {
      triggerProp: 'visible',
      probeSelector: '.hoc-test-content',
      probeInterval: 10,
      minVisibleMs: 0,
      fadeMs: 0,
    })

    const wrapper = mount(AsyncComp, { attrs: { visible: true } })
    await flush(0)

    // 内容已挂载、但内容不发 ready 事件：壳持有期
    const contentEl = wrapper.find('[data-walnut-hoc-content]')
    expect(wrapper.find('[data-walnut-hoc-stage]').exists()).toBe(true)
    expect(contentEl.exists()).toBe(true)
    expect(contentEl.attributes('inert')).toBe('')
    expect(contentEl.attributes('aria-hidden')).toBe('true')
    const holdingShell = wrapper.find('[data-walnut-hoc-shell]')
    expect(holdingShell.exists()).toBe(true)
    expect(holdingShell.attributes('style')).toMatch(/position:\s*absolute/)

    // probeSelector 命中内容根 → 撤壳
    await flush(30)
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(false)
    const revealedContent = wrapper.find('[data-walnut-hoc-content]')
    expect(revealedContent.attributes('inert')).toBeUndefined()
    expect(revealedContent.attributes('aria-hidden')).toBeUndefined()
    wrapper.unmount()
  })

  it('延迟模式：内容不 ready 且无 selector 时 maxHoldMs 硬上限撤壳', async () => {
    const AsyncComp = createOptimisticAsyncComponent(() => Promise.resolve(Content), {
      triggerProp: 'visible',
      maxHoldMs: 30,
      minVisibleMs: 0,
      fadeMs: 0,
    })

    const wrapper = mount(AsyncComp, { attrs: { visible: true } })
    await flush(10)

    expect(wrapper.find('.hoc-test-content').exists()).toBe(true)
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(true)

    await flush(40)
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('延迟模式：加载中 trigger 转假，壳立即消失（不打淡出）', async () => {
    const pending = deferred<Component>()
    const AsyncComp = createOptimisticAsyncComponent(() => pending.promise, {
      triggerProp: 'visible',
      minVisibleMs: 0,
      fadeMs: 200,
    })

    const visible = ref(true)
    const Host = defineComponent({
      setup: () => () => h(AsyncComp, { visible: visible.value }),
    })
    const wrapper = mount(Host)
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(true)

    visible.value = false
    await nextTick()
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(false)
    // 壳已撤、内容未加载：不留下任何壳的过渡残影
    expect(wrapper.find('.walnut-hoc-fade-leave-active').exists()).toBe(false)
    wrapper.unmount()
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

  it('宿主 onContentReady 监听不被覆盖（P2-2）', async () => {
    const hostReady = vi.fn()
    const AsyncComp = createOptimisticAsyncComponent(() => Promise.resolve(ReadyContent), {
      triggerProp: 'visible',
      minVisibleMs: 0,
      fadeMs: 0,
    })

    const wrapper = mount(AsyncComp, {
      attrs: { visible: true, onContentReady: hostReady },
    })
    await flush()

    expect(hostReady).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('超时后 retry 会重新发起 loader（P2-3①）', async () => {
    let calls = 0
    const loader = vi.fn(() => {
      calls += 1
      return calls === 1 ? new Promise<Component>(() => {}) : Promise.resolve(Content)
    })
    const AsyncComp = createOptimisticAsyncComponent(loader, {
      minVisibleMs: 0,
      fadeMs: 0,
      timeoutMs: 50,
      onError: (_error, retry) => retry(),
    })

    const wrapper = mount(AsyncComp)
    await flush(60)

    expect(loader).toHaveBeenCalledTimes(2)
    await flush()
    expect(wrapper.find('.hoc-test-content').exists()).toBe(true)
    wrapper.unmount()
  })

  it('延迟模式：maxHold 撤壳后 loader reject，重试重新上屏壳并重新布防硬上限（P2-3②）', async () => {
    const first = deferred<Component>()
    let calls = 0
    const loader = vi.fn(() => {
      calls += 1
      return calls === 1 ? first.promise : Promise.resolve(Content)
    })
    const AsyncComp = createOptimisticAsyncComponent(loader, {
      triggerProp: 'visible',
      minVisibleMs: 0,
      fadeMs: 0,
      timeoutMs: 0,
      maxHoldMs: 50,
    })

    const wrapper = mount(AsyncComp, { attrs: { visible: true } })
    // 硬上限到点：内容尚未 resolve，壳先撤
    await flush(60)
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(false)
    expect(wrapper.find('.hoc-test-content').exists()).toBe(false)

    // 此时 loader 才失败（fetch 类 → 默认策略重试）
    first.reject(new Error('fetch failed'))
    await flush(10)
    expect(loader).toHaveBeenCalledTimes(2)
    // 重试后壳必须重新上屏
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(true)

    // 且硬上限被重新布防：内容不 ready 时到点仍能撤壳，不会永久停留
    await flush(120)
    expect(wrapper.find('[data-walnut-hoc-shell]').exists()).toBe(false)
    expect(wrapper.find('.hoc-test-content').exists()).toBe(true)
    wrapper.unmount()
  })

  it('preload() 与真实 import 共用同一 promise，loader 只调用一次', async () => {
    const pending = deferred<Component>()
    const loader = vi.fn(() => pending.promise)
    const AsyncComp = createOptimisticAsyncComponent(loader, { minVisibleMs: 0, fadeMs: 0 })

    const preloadOne = AsyncComp.preload()
    const preloadTwo = AsyncComp.preload()
    expect(preloadTwo).toBe(preloadOne)
    expect(loader).toHaveBeenCalledTimes(1)

    const wrapper = mount(AsyncComp)
    expect(loader).toHaveBeenCalledTimes(1)

    pending.resolve(Content)
    await flush()
    expect(wrapper.find('.hoc-test-content').exists()).toBe(true)
    wrapper.unmount()
  })

  it('unmount 后 loader resolve 不再排帧 / 不报错', async () => {
    const pending = deferred<Component>()
    const AsyncComp = createOptimisticAsyncComponent(() => pending.promise, {
      minVisibleMs: 0,
      fadeMs: 0,
    })

    const wrapper = mount(AsyncComp)
    wrapper.unmount()
    await flush(20)
    const framesBefore = rafCalls

    pending.resolve(Content)
    await flush(50)

    // requestId 已在 unmount 时自增：resolve 后不得再走撤壳时序（不排新帧）
    expect(rafCalls).toBe(framesBefore)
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
})

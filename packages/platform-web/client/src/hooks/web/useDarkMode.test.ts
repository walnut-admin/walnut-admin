import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { createDarkMode } from './useDarkMode'

let sequence = 0
/** 每个用例唯一 key：`isolate: false` 下 watcher 会跨用例存活，key 复用会互相污染 */
function nextKey() {
  sequence += 1
  return `__walnut_use_dark_mode_test_${sequence}`
}

function stubMatchMedia(dark: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: dark && query.includes('prefers-color-scheme: dark'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  )
}

function stubViewTransition() {
  const startViewTransition = vi.fn((callback: () => void | Promise<void>) => {
    void callback()
    return { ready: Promise.resolve() }
  })
  Object.defineProperty(document, 'startViewTransition', {
    configurable: true,
    value: startViewTransition,
  })
  return startViewTransition
}

function stubAnimate() {
  const animate = vi.fn()
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    writable: true,
    value: animate,
  })
  return animate
}

describe('createDarkMode', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.className = ''
  })

  afterEach(() => {
    localStorage.clear()
    document.documentElement.className = ''
    Reflect.deleteProperty(document, 'startViewTransition')
    Reflect.deleteProperty(Element.prototype, 'animate')
  })

  it('初始态：读取已持久化的 dark 并同步应用到 html class', () => {
    const storageKey = nextKey()
    localStorage.setItem(storageKey, 'dark')

    const controller = createDarkMode({ storageKey, reducedMotion: ref(false) })

    expect(controller.isDark.value).toBe(true)
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  it('翻转并持久化：isDark、html class 与 localStorage 三处同步', async () => {
    const storageKey = nextKey()
    const controller = createDarkMode({ storageKey, reducedMotion: ref(false) })
    expect(controller.isDark.value).toBe(false)

    controller.toggleDark()
    await nextTick()
    expect(controller.isDark.value).toBe(true)
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(localStorage.getItem(storageKey)).toBe('dark')

    controller.toggleDark()
    await nextTick()
    expect(controller.isDark.value).toBe(false)
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    // 回到与系统偏好一致的值时，vueuse 写入 auto 而非 light
    expect(localStorage.getItem(storageKey)).toBe('auto')
  })

  it('无 View Transition 时直接翻转（不调用 animate）', () => {
    const animate = stubAnimate()
    const controller = createDarkMode({ storageKey: nextKey(), reducedMotion: ref(false) })

    controller.toggleDark(new MouseEvent('click'))

    expect(controller.isDark.value).toBe(true)
    expect(animate).not.toHaveBeenCalled()
  })

  it('有 View Transition 时按 clipPath 形状与 pseudoElement 播放扩散动画', async () => {
    const startViewTransition = stubViewTransition()
    const animate = stubAnimate()
    const controller = createDarkMode({
      storageKey: nextKey(),
      reducedMotion: ref(false),
      transitionDuration: 320,
    })

    const target = document.createElement('button')
    const rect = { left: 10, top: 20, width: 30, height: 40 }
    target.getBoundingClientRect = () => rect as unknown as DOMRect

    controller.toggleDark({ target } as unknown as MouseEvent)
    expect(startViewTransition).toHaveBeenCalledTimes(1)
    expect(controller.isDark.value).toBe(true)

    await Promise.resolve()
    await Promise.resolve()

    expect(animate).toHaveBeenCalledTimes(1)
    const [keyframes, options] = animate.mock.calls[0] as [
      { clipPath: string[] },
      { duration: number; pseudoElement: string },
    ]
    expect(keyframes.clipPath).toHaveLength(2)
    for (const clipPath of keyframes.clipPath) {
      expect(clipPath).toMatch(/^circle\(\d+(?:\.\d+)?% at \d+(?:\.\d+)?% \d+(?:\.\d+)?%\)$/)
    }
    expect(options.pseudoElement).toBe('::view-transition-old(root)')
    expect(options.duration).toBe(320)
  })

  it('reduce-motion 下回退为直接翻转（即使存在 View Transition）', () => {
    const startViewTransition = stubViewTransition()
    const animate = stubAnimate()
    const controller = createDarkMode({ storageKey: nextKey(), reducedMotion: ref(true) })

    controller.toggleDark(new MouseEvent('click'))

    expect(startViewTransition).not.toHaveBeenCalled()
    expect(animate).not.toHaveBeenCalled()
    expect(controller.isDark.value).toBe(true)
  })

  it('onChanged 在默认 DOM 更新之后回调真实 isDark', async () => {
    const storageKey = nextKey()
    localStorage.setItem(storageKey, 'dark')
    const onChanged = vi.fn()

    const controller = createDarkMode({ storageKey, reducedMotion: ref(false), onChanged })

    // 组件外调用时 vueuse 的 watch(immediate) 与 tryOnMounted 兜底各回调一次
    expect(onChanged).toHaveBeenCalledTimes(2)
    expect(onChanged).toHaveBeenLastCalledWith(true)
    expect(document.documentElement.classList.contains('dark')).toBe(true)

    controller.toggleDark()
    await nextTick()

    expect(onChanged).toHaveBeenCalledTimes(3)
    expect(onChanged).toHaveBeenLastCalledWith(false)
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })

  it('自定义 storageKey：只读写注入的 key', async () => {
    const storageKey = nextKey()
    const otherKey = nextKey()
    const controller = createDarkMode({ storageKey, reducedMotion: ref(false) })

    controller.toggleDark()
    await nextTick()

    expect(localStorage.getItem(storageKey)).toBe('dark')
    expect(localStorage.getItem(otherKey)).toBeNull()
  })

  it('auto 语义：写回与系统偏好相同的值时存 auto', async () => {
    stubMatchMedia(true)
    const storageKey = nextKey()
    const controller = createDarkMode({ storageKey, reducedMotion: ref(false) })

    await nextTick()
    expect(controller.isDark.value).toBe(true)
    expect(localStorage.getItem(storageKey)).toBe('auto')

    controller.isDark.value = false
    await nextTick()
    expect(controller.isDark.value).toBe(false)
    expect(localStorage.getItem(storageKey)).toBe('light')

    controller.isDark.value = true
    await nextTick()
    expect(controller.isDark.value).toBe(true)
    expect(localStorage.getItem(storageKey)).toBe('auto')
  })
})

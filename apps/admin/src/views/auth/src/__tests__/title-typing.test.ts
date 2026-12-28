import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTitleTyping } from '../title-typing'

describe('createTitleTyping', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('按 speed 逐字输出，startDelay 之后开始，最终停在完整文案', () => {
    vi.useFakeTimers()
    const typing = createTitleTyping(() => '代码 & 兴趣', {
      speed: 40,
      startDelay: 100,
    })

    typing.play()
    expect(typing.text.value).toBe('')

    vi.advanceTimersByTime(99)
    expect(typing.text.value).toBe('')

    vi.advanceTimersByTime(1)
    expect(typing.text.value).toBe('代')

    vi.advanceTimersByTime(40)
    expect(typing.text.value).toBe('代码')

    vi.advanceTimersByTime(40 * 10)
    expect(typing.text.value).toBe('代码 & 兴趣')
  })

  it('两行标题同时 play 时都在 startDelay 后开始，不会被旧的 delay 错开', () => {
    vi.useFakeTimers()
    const title1 = createTitleTyping(() => '代码', { speed: 40, startDelay: 100 })
    const title2 = createTitleTyping(() => '兴趣', { speed: 40, startDelay: 100 })

    title1.play()
    title2.play()
    vi.advanceTimersByTime(100)
    expect(title1.text.value).toBe('代')
    expect(title2.text.value).toBe('兴')
  })

  it('减少动画偏好下立即展示完整文案，不排定时器', () => {
    vi.useFakeTimers()
    const typing = createTitleTyping(() => '完整标题', {
      speed: 40,
      prefersReducedMotion: () => true,
    })

    typing.play()
    expect(typing.text.value).toBe('完整标题')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancel 停止后续输出，不再改动文本', () => {
    vi.useFakeTimers()
    const typing = createTitleTyping(() => 'abcdef', { speed: 40, startDelay: 100 })

    typing.play()
    vi.advanceTimersByTime(100)
    expect(typing.text.value).toBe('a')
    vi.advanceTimersByTime(40)
    expect(typing.text.value).toBe('ab')

    typing.cancel()
    vi.advanceTimersByTime(1000)
    expect(typing.text.value).toBe('ab')
  })

  it('locale 切换重新播放：旧一轮被作废，按新文案重新输出', () => {
    vi.useFakeTimers()
    let current = 'abc'
    const typing = createTitleTyping(() => current, { speed: 40, startDelay: 100 })

    typing.play()
    vi.advanceTimersByTime(140)
    expect(typing.text.value).toBe('ab')

    current = 'xyz'
    typing.play()
    expect(typing.text.value).toBe('')
    vi.advanceTimersByTime(100)
    expect(typing.text.value).toBe('x')
    vi.advanceTimersByTime(1000)
    expect(typing.text.value).toBe('xyz')
  })
})

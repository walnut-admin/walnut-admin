import type { Ref } from 'vue'
import { ref } from 'vue'

export interface TitleTypingOptions {
  /** 每个字符的间隔（毫秒） */
  speed?: number
  /** 第一次出字前的等待（毫秒） */
  startDelay?: number
  /** 可注入的减少动画判定（默认真实 matchMedia） */
  prefersReducedMotion?: () => boolean
}

export interface TitleTypingController {
  text: Ref<string>
  play: () => void
  cancel: () => void
}

export function defaultPrefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/**
 * 登录页左侧标题的打字机（替代 untyper）：逐字更新响应式文本，无 DOM/HTML 解析依赖。
 * 减少动画偏好下直接展示完整文案；`play` 重入或 `cancel` 会让旧一轮定时器失效。
 */
export function createTitleTyping(
  getText: () => string,
  options: TitleTypingOptions = {},
): TitleTypingController {
  const { speed = 40, startDelay = 0, prefersReducedMotion = defaultPrefersReducedMotion } = options
  const text = ref('')
  let timer: ReturnType<typeof setTimeout> | undefined
  let run = 0

  const cancel = (): void => {
    run += 1
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const play = (): void => {
    cancel()
    const currentRun = run
    const fullText = getText()
    if (fullText.length === 0 || prefersReducedMotion()) {
      text.value = fullText
      return
    }

    text.value = ''
    let index = 0
    const step = (): void => {
      if (currentRun !== run) return
      index += 1
      text.value = fullText.slice(0, index)
      if (index < fullText.length) timer = setTimeout(step, speed)
    }
    timer = setTimeout(step, startDelay)
  }

  return { text, play, cancel }
}

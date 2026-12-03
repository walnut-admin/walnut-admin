import type { MaybeRefOrGetter, WritableComputedRef } from 'vue'
import { createSharedComposable, useDark } from '@vueuse/core'
import { nextTick, toValue } from 'vue'
import { useSharedPreferredReducedMotion } from '../vueuse/usePreferredReducedMotion'

export interface UseDarkModeOptions {
  /** 持久化 key，由 app 注入（admin 传 `AppConstPersistKey.DARK_MODE`） */
  storageKey: string
  /** 暗色时写到目标元素（默认 html）上的 class，默认 `dark` */
  valueDark?: string
  /** 亮色时写到目标元素上的 class，默认空串（与 vueuse `useDark` 一致） */
  valueLight?: string
  /** reduce-motion 判定，默认共享的 `useSharedPreferredReducedMotion()` */
  reducedMotion?: MaybeRefOrGetter<boolean>
  /**
   * 切换主题时禁用 CSS 过渡，默认取**创建时**的 reduce-motion 快照
   * （与迁入前 admin 的 `useDark` 行为逐字一致）
   */
  disableTransition?: boolean
  /** View Transition 扩散动画时长（ms），默认 500 */
  transitionDuration?: number
  /** 主题 class 应用后的回调（默认 DOM 更新总会先执行，不会被覆盖） */
  onChanged?: (isDark: boolean) => void
}

export interface DarkModeController {
  /** 原样透传 vueuse 的可写 computed：宿主 watcher 会写它，不可再包一层 ref/watch */
  isDark: WritableComputedRef<boolean>
  toggleDark: (e?: MouseEvent) => void
}

export function createDarkMode(options: UseDarkModeOptions): DarkModeController {
  const {
    storageKey,
    valueDark = 'dark',
    valueLight = '',
    reducedMotion = useSharedPreferredReducedMotion(),
    disableTransition,
    transitionDuration = 500,
    onChanged,
  } = options

  const prefersReducedMotion = () => toValue(reducedMotion)

  const isDark = useDark({
    attribute: 'class',
    valueDark,
    valueLight,
    storageKey,
    disableTransition: disableTransition ?? prefersReducedMotion(),
    onChanged: (value, defaultHandler, mode) => {
      defaultHandler(mode)
      onChanged?.(value)
    },
  })

  // https://github.com/unocss/unocss/blob/ac1253b910fb0f0f09ace3733c972c09659ddf0f/playground/src/composables/dark.ts
  const toggleDark = (e?: MouseEvent) => {
    const isAppearanceTransition = Boolean(document.startViewTransition) && !prefersReducedMotion()

    if (!isAppearanceTransition || !e) {
      isDark.value = !isDark.value
      return
    }

    const transition = document.startViewTransition(async () => {
      isDark.value = !isDark.value
      await nextTick()
    })

    const target = e.target as HTMLElement
    const { left, top, width, height } = target.getBoundingClientRect()
    const x = left + width / 2
    const y = top + height / 2
    const endRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y),
    )
    const ratioX = (100 * x) / window.innerWidth
    const ratioY = (100 * y) / window.innerHeight
    const referR = Math.hypot(window.innerWidth, window.innerHeight) / Math.SQRT2
    const ratioR = (100 * endRadius) / referR

    transition.ready.then(() => {
      const clipPath = [
        `circle(0% at ${ratioX}% ${ratioY}%)`,
        `circle(${ratioR}% at ${ratioX}% ${ratioY}%)`,
      ]
      document.documentElement.animate(
        {
          clipPath: isDark.value ? [...clipPath].reverse() : clipPath,
        },
        {
          duration: transitionDuration,
          fill: 'both',
          easing: 'ease-in-out',
          pseudoElement: isDark.value
            ? '::view-transition-old(root)'
            : '::view-transition-new(root)',
        },
      )
    })
  }

  return { isDark, toggleDark }
}

/**
 * 共享单例：同一 app 内所有调用方拿到同一控制器（admin 在模块顶层调用，
 * 因此不随任何组件卸载而释放）。
 */
export const useDarkMode = createSharedComposable(createDarkMode)

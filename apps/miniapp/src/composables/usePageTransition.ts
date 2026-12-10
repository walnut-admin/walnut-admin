import { resolvePageTransitionName } from '@/transitions/page-transition'

/**
 * 页面进场过渡（PageShell 内部使用，页面不用手写过渡名）。
 *
 * 页面实例常驻的 tab 页只在**首次挂载**播放；再次 onShow 不会重建 PageShell，
 * 因此这里不需要响应式——配置应在导航发生前注入（`configurePageTransition`）。
 */
export function usePageTransition() {
  const transitionName = resolvePageTransitionName(readCurrentRoute())

  return {
    transitionName,
    transitionClass: transitionName ? `page-shell--${transitionName}` : '',
  }
}

function readCurrentRoute(): string | undefined {
  try {
    return getCurrentPages().at(-1)?.route
  } catch {
    // 极早期 / headless 环境没有页面栈：走默认过渡，不影响渲染。
    return undefined
  }
}

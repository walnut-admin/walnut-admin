/**
 * 事件处理器错误边界。
 *
 * ## 为什么需要它
 * Vue 对模板事件处理器有一层 `callWithAsyncErrorHandling`（runtime-core）：原生元素事件
 */
export function withErrorBoundary<A extends unknown[], R>(
  name: string,
  handler: (...args: A) => Promise<R>,
): (...args: A) => Promise<R | undefined> {
  return (...args: A) =>
    handler(...args).catch((error: unknown) => {
      console.error(`[event-handler] ${name}`, error)

      return undefined
    })
}

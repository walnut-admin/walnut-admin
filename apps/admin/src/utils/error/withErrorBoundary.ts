/**
 * 事件处理器错误边界。
 *
 * ## 为什么需要它
 * Vue 对模板事件处理器有一层 `callWithAsyncErrorHandling`（runtime-core）：原生元素事件
 * （runtime-dom 的 `patchEvent`）与子组件 `emit()` 都会给处理器返回的 promise 挂 `.catch`，
 * rejection 进 `app.config.errorHandler`。
 *
 * **naive-ui 不走这条路径**：它把 `onUpdate:value` / `onSelect` / `onChange` 这些回调声明成
 * props，在自己的实现里直接调用（如 `call(onUpdateShow, show)`、`props.onXxx(...)`），
 * 返回的 promise 被丢弃 ⇒ rejection 冒到 `window.unhandledrejection`（`main.ts` 里只打日志）。
 * 本仓库以 naive-ui 为主力组件库，`@update:show`（n-drawer / n-modal）、`@select`（n-dropdown）、
 * `@update:value`（n-menu / n-tree-select / n-select）、`@change` / `@remove`（n-upload）、
 * `@reach-bottom`（n-log）、`@update-page`（n-pagination）、`@click`（n-button / NButton /
 * n-input）都属于这一类 —— 这些绑定上的 async 处理器必须自己接住 rejection。
 *
 * ## 为什么只打日志、不再弹提示
 * 业务错误已经由 axios 响应拦截器统一 toast（`useAppMsgError`），处理器里再弹一次就是重复
 * 提示；非业务错误（剪贴板 / 路由 / canvas 导出等）与 `reportRuntimeFatal` 的口径一致 ——
 * 进控制台，排障看日志。这里额外带上处理器名，把「哪一段逻辑失败」定位到具体位置。
 *
 * 这套口径与 `views/error/MfaRequired/totpModal.vue` 里 2026-11-27 加的 `catch {}`
 *（注释：「拦截器是唯一的 toast 责任方」）一致 —— 本模块只是把那种局部写法收敛成一个
 * 可复用的边界，避免几十个处理器各写一遍 try/catch。
 *
 * ## 返回值
 * 保留 promise 形态与成功时的返回值：naive-ui 的 `n-upload` 会 await `onRemove` 的返回值
 * （`false` 表示取消移除）；失败时返回 `undefined`，调用方按「无结果」继续。
 *
 * @param name 处理器名（用于日志定位，通常与函数名一致）
 * @param handler 原始 async 处理器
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

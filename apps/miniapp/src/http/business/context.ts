/**
 * 正在被业务层解释的请求上下文（per-call 栈，非共享业务状态）。
 *
 * 用途只有两处，都是 `@walnut/request` 端口签名里拿不到请求配置时的端侧补齐：
 *   · CAP 端口 `getToken()`：返回「这次请求实际发出的 X-Cap-Token」而不是当前内存 token
 *     （runtime 在 `interpret` 开头同步求值，因此 tab 顶一定是当前请求）；
 *   · 撤会话守卫：signout 自身触发 40109/40121 时不再递归发一次 signout。
 *
 * 只读、只活在单次 `runtime.interpret` 的调用栈里；不保存凭据 / 不打印 / 不跨请求缓存 token。
 */
export interface MiniAppRequestContext {
  url: string
  /** 本次请求实际发出的 CAP token（无则 null）。 */
  sentCapToken: string | null
}

const requestStack: MiniAppRequestContext[] = []

export function currentRequestContext(): MiniAppRequestContext | undefined {
  return requestStack[requestStack.length - 1]
}

export function runWithRequestContext<T>(
  context: MiniAppRequestContext,
  task: () => Promise<T>,
): Promise<T> {
  requestStack.push(context)
  const pop = () => {
    const index = requestStack.lastIndexOf(context)
    if (index >= 0) requestStack.splice(index, 1)
  }

  let pending: Promise<T>
  try {
    pending = task()
  } catch (error) {
    pop()
    return Promise.reject(error)
  }

  return pending.finally(pop)
}

import type { Axios } from '@walnut/http/instance'

/**
 * `AppAxios` 单例的**注册处**（叶子模块：除类型外不 import 任何应用模块）。
 *
 * 为什么需要它（2026-11 循环依赖治理）：`api/**` 里的每个函数都要用 `AppAxios`，但
 * `@/utils/axios` 的模块求值要**先**求值整张拦截器表，拦截器又要读 store，store 又调用 api ——
 * 于是一批 api 文件把「实例」当模块级值导入时，`api → axios → 拦截器 → store → api` 就成了环。
 * 请求只在函数被调用时才需要实例，所以 api 侧改为**调用时**向这里取；`@/utils/axios` 在自身
 * 求值时调用 `bindAppAxios()` 把实例注册进来。
 *
 * 取不到实例是**接线错误**（没人走过 `@/utils/axios` 的模块求值），必须响亮地失败而不是
 * 返回 undefined —— 后者会把错误推迟到某个请求的 `undefined.get is not a function`。
 */
let appAxios: Axios | null = null

/** 由 `@/utils/axios` 在模块求值时调用（幂等：后注册的覆盖先注册的） */
export function bindAppAxios(instance: Axios) {
  appAxios = instance
}

export function getAppAxios(): Axios {
  if (appAxios === null) {
    throw new Error(
      '[axios] AppAxios 实例尚未注册：确认 bootstrap 的 `axios` 步骤已执行（它 import 了 @/utils/axios）',
    )
  }

  return appAxios
}

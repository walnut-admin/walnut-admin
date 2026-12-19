import { Axios } from '@walnut/http/instance'
import { createBusinessAxiosClient } from '@walnut/request/axios'
import { createAdminBusinessOptions } from './business/runtime'
import { originalConfig } from './core/config'
import { bindAppAxios } from './instance'
import { AxiosTransform } from './interceptors'

/**
 * 回滚开关（一行切回旧拦截器）：`true` = 旧 `interceptors/response/*`（保留到真实 Web 28/28 复跑通过）；
 * 默认 `false` = 新业务层 `@walnut/request` 管线（统一管线 + admin override）。
 *
 * 回滚是**编译期常量**（需重新构建/热更）；旧拦截器文件全部保留、不改接口，切回只需改这一行。
 * 旧路径的 40011 自愈也已在本次一并修复（见 `interceptors/response/rsaDecrypt.ts`），回滚不重新引入死循环。
 */
const USE_LEGACY_INTERCEPTORS = false

// app axios instance
export const AppAxios = USE_LEGACY_INTERCEPTORS
  ? new Axios({
      originalConfig,

      transformers: AxiosTransform,
    })
  : createBusinessAxiosClient({
      originalConfig,
      ...createAdminBusinessOptions(),
    })

// 注册到叶子 getter：`api/**` 与拦截器在**调用时**才取实例，不在模块求值时把本模块拖进循环
bindAppAxios(AppAxios)

/**
 * 启动期显式保证「实例已构造 + 已注册」（`bootstrap.ts` 的 `axios` 步骤）。
 *
 * 为什么需要一个步骤而不是靠 import 副作用：改造后 `api/**` 只依赖 `./instance` 的 getter，
 * 应用图里再没有别处**必须**求值本模块 —— 没有这一步，`new Axios(...)`（即拦截器表的求值时机）
 */
export function setupAppAxios() {
  return AppAxios
}

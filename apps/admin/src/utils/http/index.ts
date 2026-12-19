import { createBusinessAxiosClient } from '@walnut/request/axios'
import { createAdminBusinessOptions } from './business/runtime'
import { originalConfig } from './core/config'
import { bindAppAxios } from './instance'

/**
 * app axios instance —— 唯一管线是 `@walnut/request` 业务层（统一管线 + admin override）。
 * 旧 `interceptors/request|response/interceptor` 回滚管线与 `USE_LEGACY_INTERCEPTORS` 开关已删除。
 */
export const AppAxios = createBusinessAxiosClient({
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

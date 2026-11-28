import { Axios } from '@walnut/http/instance'
import { originalConfig } from './core/config'
import { bindAppAxios } from './instance'
import { AxiosTransform } from './interceptors'

// app axios instance
export const AppAxios = new Axios({
  originalConfig,

  transformers: AxiosTransform,
})

// 注册到叶子 getter：`api/**` 与拦截器在**调用时**才取实例，不在模块求值时把本模块拖进循环
bindAppAxios(AppAxios)

/**
 * 启动期显式保证「实例已构造 + 已注册」（`bootstrap.ts` 的 `axios` 步骤）。
 *
 * 为什么需要一个步骤而不是靠 import 副作用：改造后 `api/**` 只依赖 `./instance` 的 getter，
 * 应用图里再没有别处**必须**求值本模块 —— 没有这一步，`new Axios(...)`（即拦截器表的求值时机）
 * 就悬在「谁先 import 谁负责」上。构造本身不依赖 pinia / router，放在启动最早执行即可。
 */
export function setupAppAxios() {
  return AppAxios
}

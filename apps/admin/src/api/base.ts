import type { BaseAPIOptions } from '@walnut/client/api/base'
import { BaseAPI as PlatformBaseAPI } from '@walnut/client/api/base'
import { getAppAxios } from '@/utils/http/instance'

export type { BaseAPIType } from '@walnut/client/api/base'

/**
 * admin 侧的 `BaseAPI` 绑定层。
 *
 * CRUD 通用件本体已下沉 `@walnut/client/api/base`（ADR 0037 的 BaseAPIType 解绑前置）：
 * 平台类不 import 宿主实例，客户端经 `client: () => BaseAPIHttpClient` 注入。这里只把
 * admin 的 `getAppAxios` 接上 —— **注入的是函数不是实例**：api 模块在 `AppAxios` 注册前
 * 就会求值，构造期取实例会触发「实例尚未注册」的抛错。
 */
export class BaseAPI<T extends object> extends PlatformBaseAPI<T> {
  constructor(options: Omit<BaseAPIOptions<T>, 'client'>) {
    super({ ...options, client: () => getAppAxios() })
  }
}

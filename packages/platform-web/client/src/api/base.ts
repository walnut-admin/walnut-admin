import type { ApiPathPrefix } from '@walnut/api-types'
import type { BaseListParams, BaseListResponse } from '@walnut/contract'
import type { StringOrNumber } from 'easy-fns-ts'
import { omit } from 'lodash-es'
import { appendRoute } from './path'

/**
 * `BaseAPI` 用到的 HTTP 客户端最小结构面。
 *
 * 刻意不 import `@walnut/http` 的 `Axios` 类型：宿主实例（admin 的 `AppAxios`）在**运行时**
 * 才注册，`BaseAPI` 只要求一个「请求时能取到」的客户端。`Axios` 的结构满足本接口，
 * 第二个消费方也可以注入自己的实现。
 */
export interface BaseAPIHttpClient {
  get: <T = any>(config: { url: string }) => Promise<T>
  post: <T = any>(config: { url: string; data?: unknown }) => Promise<T>
  put: <T = any>(config: { url: string; data?: unknown }) => Promise<T>
  delete: <T = any>(config: { url: string }) => Promise<T>
}

/** `BaseAPI` 构造参数：客户端通过 **getter** 注入，请求时才求值（宿主实例可能晚于模块求值注册） */
export interface BaseAPIOptions<T extends object> {
  /** 取 HTTP 客户端（每次请求调用一次） */
  client: () => BaseAPIHttpClient
  /**
   * contract 路由前缀常量（绝对路径，如 `SystemRoutes.USER` / `AppRoutes.LOGGER`）。
   * 约束到 `ApiPathPrefix`（paths 里动态路径的静态前缀）——拼错 / 改名的前缀编译红；
   * CRUD 后缀三件套是模块内部协议，端点存在性由 route parity 与真实调用面兜底。
   */
  baseAPI: ApiPathPrefix
  /** update 路径参数的取值字段（默认主键 `id`；无主键行按真实标识指定） */
  pathKeyField?: keyof T & string
}

export type BaseAPIType<T extends object> = InstanceType<typeof BaseAPI<T>>

/**
 * CRUD 通用方法后缀（BaseAPI 内部协议，**不进 contract**）。
 *
 * 它们不是跨端命名端点：admin 与 server 的 CRUD 工厂（`WalnutCrudDecorators`）各自
 * 约定 `list` / `deleteMany` / `clear` 三件套，值只在本文件出现一次。URL 统一由
 * `appendRoute` 拼出（前缀受 `ApiPathPrefix` 约束）。
 */
const BaseAPISuffix = {
  LIST: 'list',
  DELETE_MANY: 'deleteMany',
  CLEAR: 'clear',
} as const

function omitUnnecessaryFields<T extends object>(data: T) {
  // PG 化后主键是 id（uuid）：create 不带 id（服务端生成），update 的 id 只走 URL 参数，
  // body 一律剔除（服务端 Safe DTO 的 RealPickType 也不收 id）
  return omit(data, ['id', 'createdAt', 'updatedAt'])
}

/**
 * 泛型约束是 `object`（不再要求 `{ id: string }`）：locale 的 list 行没有主键 ——
 * 分组键是 `groupKey`、单行 read 只有 `key`。别名的 wire 事实不能被 `BaseAPI` 的约束
 * 逼出虚构 id（DESIGN-ISSUES 的约束性虚构就是这么来的）。
 *
 * 有主键的模块照旧：update 的路径参数默认取 `data.id`；无主键行（locale）由调用方用
 * `pathKeyField` 指定真实标识字段。
 *
 * `baseAPI` 直接接 contract 的路由前缀常量（绝对路径，如 `SystemRoutes.USER`），
 * 不再由 `model` / `section` 两段字符串拼出来 —— 前缀的唯一真源在 `@walnut/contract`。
 *
 * HTTP 客户端由构造参数注入（`client: () => BaseAPIHttpClient`），本类不 import 任何
 * 宿主模块 —— 这是 ADR 0037「BaseAPIType 解绑」的落点。
 */
export class BaseAPI<T extends object> {
  private readonly client: () => BaseAPIHttpClient
  private readonly baseAPI: ApiPathPrefix
  private readonly pathKeyField: keyof T & string

  constructor({ client, baseAPI, pathKeyField = 'id' as keyof T & string }: BaseAPIOptions<T>) {
    this.client = client
    this.baseAPI = baseAPI
    this.pathKeyField = pathKeyField
  }

  list(data?: BaseListParams<T>) {
    return this.client().post<BaseListResponse<T>>({
      url: appendRoute(this.baseAPI, BaseAPISuffix.LIST),
      data,
    })
  }

  create(data: T) {
    return this.client().post({
      url: appendRoute(this.baseAPI),
      data: omitUnnecessaryFields<T>(data),
    })
  }

  read(id: StringOrNumber) {
    return this.client().get<T>({
      url: appendRoute(this.baseAPI, String(id)),
    })
  }

  // fix src/components/Advanced/CRUD/index.vue onYes
  detail() {}

  update(data: T) {
    const pathKey = (data as Record<string, unknown>)[this.pathKeyField]

    return this.client().put<T>({
      url: appendRoute(this.baseAPI, String(pathKey)),
      data: omitUnnecessaryFields<T>(data),
    })
  }

  delete(id: StringOrNumber) {
    return this.client().delete<T>({
      url: appendRoute(this.baseAPI, String(id)),
    })
  }

  deleteMany(id: string) {
    return this.client().delete<T[]>({
      url: appendRoute(this.baseAPI, BaseAPISuffix.DELETE_MANY, id),
    })
  }

  clear() {
    return this.client().delete<T>({
      url: appendRoute(this.baseAPI, BaseAPISuffix.CLEAR),
    })
  }
}

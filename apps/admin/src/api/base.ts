import type { ApiPathPrefix } from '@walnut/api-types'
import type { BaseListParams, BaseListResponse } from '@walnut/contract'
import type { StringOrNumber } from 'easy-fns-ts'
import { omit } from 'lodash-es'
import { getAppAxios } from '@/utils/http/instance'
import { appendRoute } from './path'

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
 */
export class BaseAPI<T extends object> {
  private readonly baseAPI: ApiPathPrefix
  private readonly pathKeyField: keyof T & string

  constructor({
    baseAPI,
    pathKeyField = 'id' as keyof T & string,
  }: {
    /**
     * contract 路由前缀常量（绝对路径，如 `SystemRoutes.USER` / `AppRoutes.LOGGER`）。
     * 约束到 `ApiPathPrefix`（paths 里动态路径的静态前缀）——拼错 / 改名的前缀编译红；
     * CRUD 后缀三件套是模块内部协议，端点存在性由 route parity 与真实调用面兜底。
     */
    baseAPI: ApiPathPrefix
    /** update 路径参数的取值字段（默认主键 `id`；无主键行按真实标识指定） */
    pathKeyField?: keyof T & string
  }) {
    this.baseAPI = baseAPI
    this.pathKeyField = pathKeyField
  }

  list(data?: BaseListParams<T>) {
    return getAppAxios().post<BaseListResponse<T>>({
      url: appendRoute(this.baseAPI, BaseAPISuffix.LIST),
      data,
    })
  }

  create(data: T) {
    return getAppAxios().post({
      url: appendRoute(this.baseAPI),
      data: omitUnnecessaryFields<T>(data),
    })
  }

  read(id: StringOrNumber) {
    return getAppAxios().get<T>({
      url: appendRoute(this.baseAPI, String(id)),
    })
  }

  // fix src/components/Advanced/CRUD/index.vue onYes
  detail() {}

  update(data: T) {
    const pathKey = (data as Record<string, unknown>)[this.pathKeyField]

    return getAppAxios().put<T>({
      url: appendRoute(this.baseAPI, String(pathKey)),
      data: omitUnnecessaryFields<T>(data),
    })
  }

  delete(id: StringOrNumber) {
    return getAppAxios().delete<T>({
      url: appendRoute(this.baseAPI, String(id)),
    })
  }

  deleteMany(id: string) {
    return getAppAxios().delete<T[]>({
      url: appendRoute(this.baseAPI, BaseAPISuffix.DELETE_MANY, id),
    })
  }

  clear() {
    return getAppAxios().delete<T>({
      url: appendRoute(this.baseAPI, BaseAPISuffix.CLEAR),
    })
  }
}

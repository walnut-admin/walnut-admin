import type { BaseListParams, BaseListResponse } from '@walnut/contract'
import type { StringOrNumber } from 'easy-fns-ts'
import { omit } from 'lodash-es'
import { getAppAxios } from '@/utils/http/instance'

export type BaseAPIType<T extends object> = InstanceType<typeof BaseAPI<T>>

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
 */
export class BaseAPI<T extends object> {
  private readonly baseAPI: string
  private readonly pathKeyField: keyof T & string

  constructor({
    model,
    section,
    pathKeyField = 'id' as keyof T & string,
  }: {
    model: string
    section: string
    /** update 路径参数的取值字段（默认主键 `id`；无主键行按真实标识指定） */
    pathKeyField?: keyof T & string
  }) {
    this.baseAPI = `/${model}/${section}`
    this.pathKeyField = pathKeyField
  }

  list(data?: BaseListParams<T>) {
    return getAppAxios().post<BaseListResponse<T>>({
      url: `${this.baseAPI}/list`,
      data,
    })
  }

  create(data: T) {
    return getAppAxios().post({
      url: `${this.baseAPI}`,
      data: omitUnnecessaryFields<T>(data),
    })
  }

  read(id: StringOrNumber) {
    return getAppAxios().get<T>({
      url: `${this.baseAPI}/${id}`,
    })
  }

  // fix src/components/Advanced/CRUD/index.vue onYes
  detail() {}

  update(data: T) {
    const pathKey = (data as Record<string, unknown>)[this.pathKeyField]

    return getAppAxios().put<T>({
      url: `${this.baseAPI}/${pathKey}`,
      data: omitUnnecessaryFields<T>(data),
    })
  }

  delete(id: StringOrNumber) {
    return getAppAxios().delete<T>({
      url: `${this.baseAPI}/${id}`,
    })
  }

  deleteMany(id: string) {
    return getAppAxios().delete<T[]>({
      url: `${this.baseAPI}/deleteMany/${id}`,
    })
  }

  clear() {
    return getAppAxios().delete<T>({
      url: `${this.baseAPI}/clear`,
    })
  }
}

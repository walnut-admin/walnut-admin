import type { EndpointQuery, SystemLocale } from '@walnut/api-types'
import type { Recordable } from 'easy-fns-ts'
import type { ValueOfAppConstLocale } from '@/const/app'
import { SystemEndpointRoutes, SystemRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { BaseAPI } from '../base'
import { appendRoute } from '../path'

/**
 * locale 的 CRUD 与其余模块不同形：list 行是按 key 分组的聚合行（`groupKey`，**没有 id**），
 * read 返回语言映射（`{ [langId]: value, key }`），update 的 body 按 `oldKey` 定位。
 * update 的路径参数在 server 端不参与定位（服务端按 body 的 key/oldKey 操作），但 URL 需要
 * 一个真实标识 —— 用 read 回包的 `key`（`groupKey` 只存在于 list 行，不能拿来做 form 的 id）。
 */
export const localeAPI = new BaseAPI<SystemLocale>({
  baseAPI: SystemRoutes.LOCALE,
  pathKeyField: 'key',
})

/**
 * @description get locale messages from back end by language
 * Called 1: app i18n init
 * Called 2: change language, need to request for new messages by new language
 */
export function getI18nMsgAPI(lang: ValueOfAppConstLocale, cache = 1) {
  return getAppAxios().get<Recordable>({
    url: appendRoute(SystemEndpointRoutes.LOCALE_MESSAGE, lang),
    // query 真源 = paths['/system/locale/message/{locale}']['get']（cache 可选，缺省 1）
    params: { cache } satisfies EndpointQuery<'/system/locale/message/{locale}', 'GET'>,
  })
}

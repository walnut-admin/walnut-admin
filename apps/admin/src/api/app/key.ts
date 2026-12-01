import type { AppKeyCurrent } from '@walnut/api-types'
import { AppKeyTypeConst, AppRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { appendRoute } from '../path'

/**
 * @description get backend url key, used for request data encryption
 * 该调用点固定为 AES_KEY_URL 视图（响应只有 keyB64）
 *
 * 真实路径是 `/app/key/current/{type}`（动态段）—— URL 由 contract 前缀 + 契约值
 * （`AppKeyTypeConst`）拼出，走显式动态形态。曾经的静态实例常量 `KEY_AES_URL` 不在
 * openapi paths 键集里（当 `ApiPath` 用会编译红），C9 review 后已从 contract 删除。
 */
export async function urlKeyAPI() {
  return await getAppAxios().get<AppKeyCurrent>({
    url: appendRoute(AppRoutes.KEY_CURRENT, AppKeyTypeConst.AES_KEY_URL),
  })
}

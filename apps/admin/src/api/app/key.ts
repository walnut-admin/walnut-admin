import type { AppKeyCurrent } from '@walnut/api-types'
import { AppRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/axios/instance'

/**
 * @description get backend url key, used for request data encryption
 * 该调用点固定为 AES_KEY_URL 视图（响应只有 keyB64）
 */
export async function urlKeyAPI() {
  return await getAppAxios().get<AppKeyCurrent>({
    url: AppRoutes.KEY_AES_URL,
  })
}

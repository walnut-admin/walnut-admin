import type { ApiPath, AuthTokenPayload } from '@walnut/api-types'
import type { IRequestPayload } from '../request'
import { AuthRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * @description auth with google fed cm
 *
 * body 由 passport strategy 消费（`AuthGoogleStrategy` 的 `usernameField`），server 的
 * controller 没有 `@Body()`、也不做 body 校验 —— 请求形状没有生成物可依，保留手写
 * `IRequestPayload.Auth.Google`（理由见 `request.d.ts`）。
 */
export function authWithGoogleAPI(data: IRequestPayload.Auth.Google) {
  return getAppAxios().post<AuthTokenPayload>({
    url: AuthRoutes.GOOGLE satisfies ApiPath,
    data,
  })
}

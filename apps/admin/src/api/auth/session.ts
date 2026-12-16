import type { ApiPath, components, EndpointQuery } from '@walnut/api-types'
import { AuthRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { appendRoute } from '../path'

/**
 * 当前用户自助会话管理（`GET /auth/sessions`、`DELETE /auth/sessions/:sid`、
 * `POST /auth/sessions/revoke-all`）的 wire 类型。响应 DTO 由 server
 * `AuthSessionItemDTO` 生成；`sid` 为 null 的是滚动升级窗口的 legacy 行（不可按 sid 撤销）。
 */
export type AuthSessionItem = components['schemas']['AuthSessionItemDTO']
export type AuthSessionList = components['schemas']['AuthSessionListDTO']
export type AuthSessionRevokeAllResult = components['schemas']['AuthSessionRevokeAllDTO']

export type AuthSessionListQuery = EndpointQuery<typeof AuthRoutes.SESSIONS, 'GET'>

/**
 * @description list current user's active sessions
 */
export function listSessionsAPI(params?: AuthSessionListQuery) {
  return getAppAxios().get<AuthSessionList>({
    url: AuthRoutes.SESSIONS satisfies ApiPath,
    params,
  })
}

/**
 * @description revoke one of current user's sessions by sid
 */
export function revokeSessionAPI(sid: string) {
  return getAppAxios().delete<boolean>({
    url: appendRoute(AuthRoutes.SESSIONS, sid),
  })
}

/**
 * @description revoke all current user's sessions
 * @param keepCurrent keep the session of the current access token (default true)
 */
export function revokeAllSessionsAPI(keepCurrent = true) {
  return getAppAxios().post<AuthSessionRevokeAllResult>({
    url: AuthRoutes.SESSIONS_REVOKE_ALL satisfies ApiPath,
    data: {
      keepCurrent,
    },
  })
}

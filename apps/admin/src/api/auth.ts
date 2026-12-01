import type { ApiPath, AuthSecretKeys, AuthTokenPayload } from '@walnut/api-types'
import type { AuthPermissions } from './types/frontend-shapes'
import { AuthRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * @description Sign out
 */
export function signoutAPI() {
  return getAppAxios().post({
    url: AuthRoutes.SIGNOUT satisfies ApiPath,
  })
}

/**
 * @description Refresh accessToken use refreshToken
 */
export function refreshTokenAPI() {
  return getAppAxios().post<AuthTokenPayload>({
    url: AuthRoutes.REFRESH satisfies ApiPath,
  })
}

/**
 * @description Signin user permissions api
 */
export function getPermissionsAPI() {
  return getAppAxios().get<AuthPermissions>({
    url: AuthRoutes.PERMISSIONS satisfies ApiPath,
  })
}

/**
 * @description get baidu ak from backend
 */
export function getBaiduKeyAPI() {
  return getAppAxios().get<AuthSecretKeys>({
    url: AuthRoutes.KEYS satisfies ApiPath,
    _autoDecryptResponseData: ['B'],
    _cache: true,
  })
}

import type { ApiPath, AuthSecretKeys, AuthTokenRotation } from '@walnut/api-types'
import type { AxiosRequestConfig } from 'axios'
import type { AuthPermissions } from './types/frontend-shapes'
import { AuthRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * @description Sign out
 * @param config 允许调用方带自愈标记（40109 的 signout 必须跳过 40109 分支，防递归）
 */
export function signoutAPI(config: AxiosRequestConfig = {}) {
  return getAppAxios().post({
    url: AuthRoutes.SIGNOUT satisfies ApiPath,
    ...config,
  })
}

/**
 * @description Refresh accessToken use refreshToken
 */
export function refreshTokenAPI(config: AxiosRequestConfig = {}) {
  return getAppAxios().post<AuthTokenRotation>({
    url: AuthRoutes.REFRESH satisfies ApiPath,
    ...config,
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

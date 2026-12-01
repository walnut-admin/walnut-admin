import type { ApiPath, AppSettings } from '@walnut/api-types'
import type { AppSettingPrivate, AppSettingPublic } from '../types/frontend-shapes'
import { AppRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { BaseAPI } from '../base'

export const appSettingAPI = new BaseAPI<AppSettings>({
  baseAPI: AppRoutes.SETTING,
})

/**
 * @description get public settings
 */
export function getPublicSettingsAPI() {
  return getAppAxios().get<AppSettingPublic>({
    url: AppRoutes.SETTING_PUBLIC satisfies ApiPath,
    _cancelOnRouteChange: false,
  })
}

/**
 * @description get private settings
 */
export function getPrivateSettingsAPI() {
  return getAppAxios().get<AppSettingPrivate>({
    url: AppRoutes.SETTING_PRIVATE satisfies ApiPath,
  })
}

/**
 * @description refresh app settings cache
 */
export function refreshAppSettingsCacheAPI() {
  return getAppAxios().post<boolean>({
    url: AppRoutes.SETTING_CACHE_REFRESH satisfies ApiPath,
  })
}

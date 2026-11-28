import type { AppSettings } from '@walnut/api-types'
import type { AppSettingPrivate, AppSettingPublic } from '../types/frontend-shapes'
import { AppRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/axios/instance'
import { BaseAPI } from '../base'

export const appSettingAPI = new BaseAPI<AppSettings>({
  model: 'app',
  section: 'setting',
})

/**
 * @description get public settings
 */
export function getPublicSettingsAPI() {
  return getAppAxios().get<AppSettingPublic>({
    url: AppRoutes.SETTING_PUBLIC,
    _cancelOnRouteChange: false,
  })
}

/**
 * @description get private settings
 */
export function getPrivateSettingsAPI() {
  return getAppAxios().get<AppSettingPrivate>({
    url: AppRoutes.SETTING_PRIVATE,
  })
}

/**
 * @description refresh app settings cache
 */
export function refreshAppSettingsCacheAPI() {
  return getAppAxios().post<boolean>({
    url: AppRoutes.SETTING_CACHE_REFRESH,
  })
}

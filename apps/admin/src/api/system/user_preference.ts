import type { ApiPath } from '@walnut/api-types'
import type { SystemUserPreference } from '../types/frontend-shapes'
import type { IStoreUser } from '@/store/types'
import { SystemEndpointRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

// get user preference
export function getPreferenceAPI() {
  return getAppAxios().get<SystemUserPreference>({
    url: SystemEndpointRoutes.USER_PREFERENCE_READ satisfies ApiPath,
  })
}

// update basic
export function updatePreferenceBasicAPI(payload: IStoreUser.Preference.Basic) {
  return getAppAxios().patch<boolean>({
    url: SystemEndpointRoutes.USER_PREFERENCE_BASIC satisfies ApiPath,
    data: payload,
  })
}

// update accessibility
export function updateAccessibilityPreferenceAPI(payload: IStoreUser.Preference.Accessibility) {
  return getAppAxios().patch<boolean>({
    url: SystemEndpointRoutes.USER_PREFERENCE_ACCESSIBILITY satisfies ApiPath,
    data: payload,
  })
}

// update theme
export function updateThemePreferenceAPI(payload: IStoreUser.Preference.Theme) {
  return getAppAxios().patch<boolean>({
    url: SystemEndpointRoutes.USER_PREFERENCE_THEME satisfies ApiPath,
    data: payload,
  })
}

// update layout
export function updateLayoutPreferenceAPI(payload: IStoreUser.Preference.Layout) {
  return getAppAxios().patch<boolean>({
    url: SystemEndpointRoutes.USER_PREFERENCE_LAYOUT satisfies ApiPath,
    data: payload,
  })
}

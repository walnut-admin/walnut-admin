import type { SystemUserPreference } from '../types/frontend-shapes'
import type { IStoreUser } from '@/store/types'
import { SystemEndpointRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/axios/instance'

// get user preference
export function getPreferenceAPI() {
  return getAppAxios().get<SystemUserPreference>({
    url: SystemEndpointRoutes.USER_PREFERENCE_READ,
  })
}

// update basic
export function updatePreferenceBasicAPI(payload: IStoreUser.Preference.Basic) {
  return getAppAxios().patch<boolean>({
    url: SystemEndpointRoutes.USER_PREFERENCE_BASIC,
    data: payload,
  })
}

// update accessibility
export function updateAccessibilityPreferenceAPI(payload: IStoreUser.Preference.Accessibility) {
  return getAppAxios().patch<boolean>({
    url: SystemEndpointRoutes.USER_PREFERENCE_ACCESSIBILITY,
    data: payload,
  })
}

// update theme
export function updateThemePreferenceAPI(payload: IStoreUser.Preference.Theme) {
  return getAppAxios().patch<boolean>({
    url: SystemEndpointRoutes.USER_PREFERENCE_THEME,
    data: payload,
  })
}

// update layout
export function updateLayoutPreferenceAPI(payload: IStoreUser.Preference.Layout) {
  return getAppAxios().patch<boolean>({
    url: SystemEndpointRoutes.USER_PREFERENCE_LAYOUT,
    data: payload,
  })
}

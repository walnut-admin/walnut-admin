import type { AuthTokenPayload } from '@walnut/api-types'
import type { IRequestPayload } from '../request'
import { AuthRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/axios/instance'

/**
 * @description auth with google fed cm
 */
export function authWithGoogleAPI(data: IRequestPayload.Auth.Google) {
  return getAppAxios().post<AuthTokenPayload>({
    url: AuthRoutes.GOOGLE,
    data,
  })
}

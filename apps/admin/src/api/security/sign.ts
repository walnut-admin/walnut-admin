import type { SecuritySignAesKey } from '@walnut/api-types'
import { SecurityRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/axios/instance'

/**
 * @description sign initial
 */
export async function signInitialAPI(rsaPubKey: string, force = false) {
  return await getAppAxios().post({
    url: SecurityRoutes.SIGN_INITIAL,
    data: {
      rsaPubKey,
      force,
    },
  })
}

/**
 * @description sign aes key
 */
export async function signAesKeyAPI() {
  return await getAppAxios().post<SecuritySignAesKey>({
    url: SecurityRoutes.SIGN_AES_KEY,
    _autoDecryptResponseData: ['aesKey'],
  })
}

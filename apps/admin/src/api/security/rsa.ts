import type { ApiPath } from '@walnut/api-types'
import { SecurityRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * @description get backend rsa public key, used for request data encryption
 */
export async function rsaPublicKeyAPI() {
  return await getAppAxios().get<string>({
    url: SecurityRoutes.RSA_PUBLIC_KEY satisfies ApiPath,
  })
}

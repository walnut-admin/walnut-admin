import { SecurityRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/axios/instance'

/**
 * @description get backend rsa public key, used for request data encryption
 */
export async function rsaPublicKeyAPI() {
  return await getAppAxios().get<string>({
    url: SecurityRoutes.RSA_PUBLIC_KEY,
  })
}

import type { SharedAliStsToken } from '@walnut/api-types'
import { SharedRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/axios/instance'

/**
 * @description get ali oss sts token from backend
 */
export function getAliSTSTokenAPI() {
  return getAppAxios().get<SharedAliStsToken>({
    url: SharedRoutes.ALI_STS,
    _autoDecryptResponseData: ['accessKeyId', 'accessKeySecret', 'stsToken'],
  })
}

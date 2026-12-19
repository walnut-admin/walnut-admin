import type { ApiPath, SecuritySignAesKey, SecuritySignChallenge } from '@walnut/api-types'
import { SecurityRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * R2 PoP 第一步：申请一次性持有证明挑战（RSA-OAEP-SHA256 密文）。
 * 无副作用（不写公钥缓存）；`force` 只用于把挑战绑定到后续 initial 的 force 取值。
 */
export async function signChallengeAPI(rsaPubKey: string, force = false) {
  return await getAppAxios().post<SecuritySignChallenge>({
    url: SecurityRoutes.SIGN_CHALLENGE satisfies ApiPath,
    data: {
      rsaPubKey,
      force,
    },
  })
}

export interface SignInitialAPIInput {
  rsaPubKey: string
  force: boolean
  challengeId: string
  nonce: string
}

/**
 * R2 PoP 第二步：登记 / 覆盖客户端 RSA 公钥。
 * 写路径（首次登记 / force 覆盖）必须带 `challengeId` + 解出的 `nonce`（新公钥持有证明）。
 * 编排（申请挑战 → 解密 → 提交）在 `store/modules/app/sign-initial-pop.ts`。
 */
export async function signInitialAPI(input: SignInitialAPIInput) {
  return await getAppAxios().post({
    url: SecurityRoutes.SIGN_INITIAL satisfies ApiPath,
    data: {
      rsaPubKey: input.rsaPubKey,
      force: input.force,
      challengeId: input.challengeId,
      nonce: input.nonce,
    },
  })
}

/**
 * @description sign aes key
 */
export async function signAesKeyAPI() {
  return await getAppAxios().post<SecuritySignAesKey>({
    url: SecurityRoutes.SIGN_AES_KEY satisfies ApiPath,
    _autoDecryptResponseData: ['aesKey'],
  })
}

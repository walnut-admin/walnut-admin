import type { ApiPath, SecuritySignAesKey, SecuritySignChallenge } from '@walnut/api-types'
import type { IWalnutAdminConstVerifyMethod } from '@walnut/contract/security'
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
  /** R2-B：旧公钥 `previousChallenge` 解出的明文 nonce（仅换钥时出现） */
  previousNonce?: string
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
      ...(input.previousNonce === undefined ? {} : { previousNonce: input.previousNonce }),
    },
  })
}

export interface SignResetAPIInput {
  /** 内联高敏验证方式（mfa / sms / email）；已有 sensitive 授权或刚重新登录时可省略 */
  method?: IWalnutAdminConstVerifyMethod
  /** 验证凭据（TOTP / 备用码 / OTP）；只走请求体，不落日志 */
  credential?: string
}

/**
 * R2-B 丢钥安全重置：清服务端设备 RSA 公钥 / aesKey / sign ticket。
 * 服务端强制「有效 AT + 设备绑定 + 高敏验证」，缺证明 → 40119。
 * 客户端流程见 `app-security.resetSignKey`（重置 → 首次登记 → 重取 aesKey）。
 */
export async function signResetAPI(input: SignResetAPIInput = {}) {
  return await getAppAxios().post<boolean>({
    url: SecurityRoutes.SIGN_RESET satisfies ApiPath,
    data: {
      ...(input.method === undefined ? {} : { method: input.method }),
      ...(input.credential === undefined || input.credential === ''
        ? {}
        : { credential: input.credential }),
    },
    // 40119 由调用方（`sign-recovery` / `app-security.resetSignKey`）显式处理：弹窗式 VerifyAuth 会
    // 调 `/security/sensitive/verify`（sign-required），而 reset 场景（旧钥丢失）签名通道可能正坏着。
    // 跳过全局弹窗，把 `{code:40119, meta}` 原样交给 recovery UI 提示 TOTP。
    _sensitiveVerifyRetried: true,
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

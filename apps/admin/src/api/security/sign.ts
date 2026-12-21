import type {
  ApiPath,
  components,
  SecuritySignAesKey,
  SecuritySignChallenge,
} from '@walnut/api-types'
import type { IWalnutAdminConstVerifyMethod } from '@walnut/contract/security'
import { SecurityRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/** 设备级 pre-auth P-256 登记载荷（challenge 只带 kid/alg/publicKey；initial 另带 signature）。 */
export type SecuritySignPreAuthKey = components['schemas']['SecuritySignPreAuthKeyDTO']
export type SecuritySignPreAuthKeyPublic = Pick<SecuritySignPreAuthKey, 'kid' | 'alg' | 'publicKey'>

/**
 * R2 PoP 第一步：申请一次性持有证明挑战（RSA-OAEP-SHA256 密文）。
 * 无副作用（不写公钥缓存）；`force` 只用于把挑战绑定到后续 initial 的 force 取值。
 * pre-auth B2：可选 `preAuthKey` 把设备级 P-256 公钥指纹绑定进本次 challenge（响应含 `issuedAt`）。
 */
export async function signChallengeAPI(
  rsaPubKey: string,
  force = false,
  preAuthKey?: SecuritySignPreAuthKeyPublic,
) {
  return await getAppAxios().post<SecuritySignChallenge>({
    url: SecurityRoutes.SIGN_CHALLENGE satisfies ApiPath,
    data: {
      rsaPubKey,
      force,
      ...(preAuthKey === undefined ? {} : { preAuthKey }),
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
  /** pre-auth B2：与本次 challenge 绑定一致的设备级 P-256 公钥 + PoP 签名 */
  preAuthKey?: SecuritySignPreAuthKey
}

/**
 * R2 PoP 第二步：登记 / 覆盖客户端 RSA 公钥。
 * 写路径（首次登记 / force 覆盖）必须带 `challengeId` + 解出的 `nonce`（新公钥持有证明）。
 * 编排（申请挑战 → 解密 → 提交）由 `@walnut/device-identity-sdk` 的 `runSignInitialPop` 执行
 * （admin adapter 见 `store/modules/app/device-identity.ts` / `device-pop-adapter.ts`）。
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
      ...(input.preAuthKey === undefined ? {} : { preAuthKey: input.preAuthKey }),
    },
  })
}

export interface SignResetAPIInput {
  /** 内联高敏验证方式（mfa / sms / email）；刚重新登录（窗口内）时可省略 */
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
    // reset 的 40119 没有 challengeId（不走一次性 ticket 弹窗）；调用方
    // `sign-recovery` / `app-security.resetSignKey` 将 `{code:40119, meta}` 交给 recovery UI。
  })
}

/**
 * sign aes key（v1 响应信封由 device-identity-sdk 用设备私钥解包 + 校验明文）。
 * F6：关闭请求层 40012 自愈（`heal.crypto:false`）——通用恢复的 sendRsaPubKeyToServer → registerKey
 * 会排在当前 ensureSigningMaterial 任务之后（`/aes-key` 在该任务内发出）→ 自等待 20s 超时；
 * 40012 改由 `app-security.getSignAesKey()` 在 SDK 队列外做一次「重登记当前公钥 → 重取」。
 */
export async function signAesKeyAPI() {
  return await getAppAxios().post<SecuritySignAesKey>({
    url: SecurityRoutes.SIGN_AES_KEY satisfies ApiPath,
    _walnut: { policy: { heal: { crypto: false } } },
  })
}

import type {
  ISignV2Config,
  IWalnutSignV2RequestContext,
} from '@walnut-server/security/sign/sign-v2'
import type { IWalnutAdminClientType } from '@walnut/contract'
import type { Buffer } from 'node:buffer'
import type { ISignRequestProfile } from './sign-device-source'
import type { IWalnutSignV3PreAuthContext } from './sign-v3-preauth.verifier'
import type { IWalnutSignV3RequestSignContext } from './sign-v3.verifier'

/**
 * SignGuard 家族共享的请求 / 验签输入类型（纯类型，无运行时代码）。
 * 挂载字段沿用既有命名：`walnutSignV2`（v2 与 v3 共用，响应签唯一读取字段）、
 * `walnutSignV3Pre`（未登录 pre-auth 只读上下文）。
 */
export type WalnutAdminSignV2ExpressRequest = IWalnutAdminExpressRequest & {
  rawBody?: Buffer
  walnutSignV2?: IWalnutSignV2RequestContext | IWalnutSignV3RequestSignContext
  walnutSignV3Pre?: IWalnutSignV3PreAuthContext
}

/** v2 / v3 / v3-pre 验签器共同输入：req + 端画像 + 业务路径（已剥前缀、无 query）。 */
export interface ISignVerifyInput {
  req: IWalnutAdminExpressRequest
  clientType: IWalnutAdminClientType
  profile: ISignRequestProfile
  /** 业务路径（已剥 `/{prefix}/v{version}`、无 query；与 canonical 同口径） */
  path: string
}

/** v1 额外需要当次请求的 `SIGN_V2_MODE` 配置（仅用于影子采样率 / 开关口径）。 */
export interface ISignV1VerifyInput extends ISignVerifyInput {
  config: ISignV2Config
}

/** v1 已登录双因子签名派生输入（HMAC-SHA256(raw, HKDF(sessionKeyHash, aesKey, info))）。 */
export interface IDualFactorSignatureInput {
  raw: string
  userId: string
  deviceId: string
  sessionId: string
  aesKey: string
}

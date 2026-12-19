import { AuthSessionError } from '@walnut/auth-sdk'
import { ClientType } from '@walnut/contract'
import { getMiniAppAuthClient } from '@/http/business/auth-client'
import { getSessionExportKey, setSessionExportKey } from '@/utils/session-export-key'
import { decodeAccessTokenPayload, getAuthSession, setSignCredentials } from './auth-token'

/**
 * 登录成功后的端侧会话落盘（OTP / 基础 openid 共用）。
 *
 * 协议真源：服务端 `AuthSuccessDTO` / `AuthWechatLoginResponseDTO`；非浏览器端响应体另带
 * `refreshToken`（jti）。小程序没有 cookie jar，必须把 AT / RT / sessionKey 分键存储，
 * 之后由 axios 拦截器补 `x-client-type` / `x-device-id` / `X-Refresh-Token`。
 *
 * 本模块**不含任何登录方式**：OTP 在 `api/otp.ts`，基础 openid 在 `api/wechat.ts`。
 * OPAQUE 登录已移除（小程序运行期没有标准 WebAssembly，服务端入口也不允许 miniapp）。
 */

/** 登录 / 刷新 / 微信登录响应里本端会消费的字段子集。 */
export interface AuthTokenPayloadLike {
  accessToken?: string
  sessionKey?: string
  /** 所有登录方式（含 OPAQUE）统一由服务端登录响应下发的 per-session 加密 key。 */
  sessionExportKey?: string
  refreshToken?: string
  clientType?: string
  signKey?: string
  signKeyId?: string
  signKeyExpiresAt?: number
}

/** 登录成功后交给页面的会话摘要。 */
export interface AppLoginResult {
  accessToken: string
  sessionKey: string
  userName: string
  /** 当前会话的加密 key（base64url）；无（旧服务端 / 非登录轮换且尚无）时省略。 */
  sessionExportKey?: string
}

export type AppSessionErrorCode = 'CLIENT_MISMATCH' | 'INVALID_TOKEN_PAYLOAD' | 'UNKNOWN'

/** 页面可分支的会话错误（传输层 `MiniAppHttpError` 之外的本地判定）。 */
export class MiniAppAuthError extends Error {
  readonly code: AppSessionErrorCode
  readonly httpCode?: number

  constructor(code: AppSessionErrorCode, message: string, httpCode?: number) {
    super(message)
    this.name = 'MiniAppAuthError'
    this.code = code
    this.httpCode = httpCode
  }
}

export interface ApplyAuthTokenPayloadOptions {
  /**
   * `login`（OTP / 密码 / 微信登录 / 换绑手机号）：换会话 —— 先清旧 RT / signKey，
   * 响应缺 RT 时绝不继承上一个会话的 jti（旧账号 / 已撤销会话不能复活）。
   * `rotate`（默认，MFA 第二因子等）：同一会话内轮换 AT / RT，响应缺 RT 时保留现有值。
   */
  mode?: 'login' | 'rotate'
  /**
   * 本次响应是否必须回新 RT（`requireRefreshToken`；缺省 false → rotate 缺 RT 回落旧值）。
   * MFA 轮换会换锁旧 RT，必须传 true：响应缺 RT 时 fail-closed，不能保留已撤销的旧 RT。
   */
  requireRefreshToken?: boolean
}

function toMiniAppAuthError(error: unknown): unknown {
  if (!(error instanceof AuthSessionError)) return error
  return new MiniAppAuthError(
    error.code === 'CLIENT_MISMATCH' ? 'CLIENT_MISMATCH' : 'INVALID_TOKEN_PAYLOAD',
    error.message,
  )
}

/**
 * 登录 / 刷新 / MFA 轮换响应交给 `@walnut/auth-sdk` 的 `commitAuthResponse`：`clientType` / AT `ct`
 * 校验、记录合并（`login` 不继承旧 RT / sessionKey；`rotate` 缺值回落）、`login` 清旧会话 + signKey、
 * 写 wx 加密存储 + `version++` 全在 SDK；signKey 三件套（微信登录响应）在提交后写入签名凭据槽。
 * `clientType` 存在时必须 miniapp；校验失败不清旧会话。
 */
export async function applyAuthTokenPayload(
  payload: AuthTokenPayloadLike,
  userName: string,
  fallbackSessionKey = '',
  options: ApplyAuthTokenPayloadOptions = {},
): Promise<AppLoginResult> {
  const client = getMiniAppAuthClient()
  // 旧口径：默认（不传 mode）= 同会话轮换（缺 RT / sessionKey 保留旧值），事件仍是 `login`。
  const mode = options.mode === 'login' ? 'login' : 'rotate'
  try {
    await client.commitAuthResponse(payload, {
      mode,
      clientType: ClientType.MINIAPP,
      fallbackSessionKey,
      userName,
      ...(options.requireRefreshToken === undefined
        ? {}
        : { requireRefreshToken: options.requireRefreshToken }),
    })
  } catch (error) {
    throw toMiniAppAuthError(error)
  }

  if (
    payload.signKey &&
    payload.signKeyId &&
    typeof payload.signKeyExpiresAt === 'number' &&
    Number.isFinite(payload.signKeyExpiresAt)
  ) {
    setSignCredentials({
      signKey: payload.signKey,
      signKeyId: payload.signKeyId,
      expiresAt: payload.signKeyExpiresAt,
    })
  }

  const stored = getAuthSession()
  const credentials = client.getCredentials()

  // 会话加密 key（与签名 sessionKey 用途分离）：只存内存模块态，不写 storage / 日志。
  // - 登录：所有登录方式（含 OPAQUE）统一取服务端登录响应的 `sessionExportKey` → 写入 / 覆盖；
  // - MFA / 刷新等 rotate：不传 / 响应无该字段 → 保留同会话已有值（refresh / rotate 不重发）。
  const issuedExportKey = payload.sessionExportKey
  if (typeof issuedExportKey === 'string' && issuedExportKey !== '') {
    setSessionExportKey(issuedExportKey)
  }

  const sessionExportKey = getSessionExportKey()
  return {
    accessToken: credentials.accessToken,
    sessionKey: stored?.sessionKey ?? credentials.sessionKey,
    userName: stored?.userName ?? userName,
    ...(sessionExportKey === '' ? {} : { sessionExportKey }),
  }
}

/**
 * 从 AT 解出展示用用户名；解不出时回落到当前会话（登录前为空）。
 * OTP 登录没有手填用户名，微信登录也没有昵称，二者都以 JWT payload 为准。
 */
export function resolveUserNameFromAccessToken(accessToken: string): string {
  const decoded = decodeAccessTokenPayload(accessToken)
  if (decoded && typeof decoded.userName === 'string' && decoded.userName !== '') {
    return decoded.userName
  }

  return getAuthSession()?.userName ?? ''
}

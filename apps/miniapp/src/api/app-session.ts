import { ClientType } from '@walnut/contract'
import {
  clearRefreshToken,
  clearSignCredentials,
  decodeAccessTokenPayload,
  getAuthSession,
  setAuthSession,
  setRefreshToken,
  setSignCredentials,
} from './auth-token'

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
}

/**
 * 把登录 / 刷新的 token 响应写进端侧凭证存储（纯函数，单测直接消费）。
 * `rotate` 模式响应没有 refreshToken 时保留已有 RT；`login` 模式先清旧 RT / signKey。
 * sessionKey 为空时用调用方兜底值；微信登录的 signKey 三件套齐全才写入；
 * `clientType` 存在时必须是 miniapp（防通道串端）。
 */
export function applyAuthTokenPayload(
  payload: AuthTokenPayloadLike,
  userName: string,
  fallbackSessionKey = '',
  options: ApplyAuthTokenPayloadOptions = {},
): AppLoginResult {
  if (!payload.accessToken) {
    throw new MiniAppAuthError('INVALID_TOKEN_PAYLOAD', 'login response is missing accessToken')
  }

  if (payload.clientType !== undefined && payload.clientType !== ClientType.MINIAPP) {
    throw new MiniAppAuthError(
      'CLIENT_MISMATCH',
      `miniapp received a ${payload.clientType} token payload`,
    )
  }

  const session: AppLoginResult = {
    accessToken: payload.accessToken,
    // 服务端 refresh 响应可能省略 sessionKey；空串按缺失处理，回落到登录握手值。
    sessionKey: payload.sessionKey || fallbackSessionKey,
    userName,
  }

  if (options.mode === 'login') {
    // 新会话不继承旧 RT / signKey：避免换号或重新登录后把上一会话的凭据留在端上。
    clearRefreshToken()
    clearSignCredentials()
  }

  // login 模式先显式清掉旧持久化 AT：即便新值加密写入失败退化为内存态，重启后也读不到旧会话。
  setAuthSession(session, { replacePersisted: options.mode === 'login' })
  if (payload.refreshToken) setRefreshToken(payload.refreshToken)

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

  return session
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

import type { components } from '@walnut/api-types'
import type { AppLoginResult } from './app-session'
import type { AuthSession } from './auth-token'
import { AuthRoutes, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { httpClient } from '@/http/axios-client'
import { MiniAppHttpError } from '@/http/http-client'
import { prepareStorageVault } from '@/utils/storage-crypto'
import { applyAuthTokenPayload, resolveUserNameFromAccessToken } from './app-session'
import { clearAuthSession, clearPersistedAuthCredentials } from './auth-token'
import { ensureDeviceRegistered } from './device'

/**
 * 小程序微信登录 / 绑定（app realm）。协议真源：服务端 `WechatController` 与
 * `@walnut/api-types`。**基础 openid 登录保留**（默认由服务端开关关闭；登录页仅在
 * capabilities `wechat.enabled=true` + 本端开关允许时渲染）。手机号快速验证 / bind /
 * unbind / phone 换绑属高级生态，legacy、不在 UI 暴露。登录链 SignFree；绑定类走
 * JWT + Device + Sign(miniapp)，不提供绕过签名的兜底。
 */

type AuthWechatLoginResponse = components['schemas']['AuthWechatLoginResponseDTO']
type AuthWechatStatusResponse = components['schemas']['AuthWechatStatusResponseDTO']
type AuthWechatPhoneRequest = components['schemas']['AuthWechatPhoneDTO']
type AuthWechatBindRequest = components['schemas']['AuthWechatBindDTO']
type AuthWechatUnbindRequest = components['schemas']['AuthWechatUnbindDTO']
type AuthWechatPhoneChangeRequest = components['schemas']['AuthWechatPhoneChangeDTO']

export type WechatLoginResponse = AuthWechatLoginResponse
export type WechatStatusResponse = AuthWechatStatusResponse

// ============ 错误模型 ============

export type WechatAuthErrorCode =
  | 'WECHAT_CODE_INVALID'
  | 'WECHAT_UPSTREAM_REJECTED'
  | 'WECHAT_BINDING_CONFLICT'
  | 'WECHAT_PHONE_REQUIRED'
  | 'WECHAT_BIND_TICKET_INVALID'
  | 'WECHAT_REALM_CONFLICT'
  | 'WECHAT_SIGNUP_BANNED'
  | 'WECHAT_ACCOUNT_BANNED'
  | 'WECHAT_RATE_LIMITED'
  | 'DUPLICATE_SIGN_IN'
  | 'WX_LOGIN_FAILED'
  | 'WX_PHONE_DENIED'
  | 'WX_PHONE_QUOTA_EXHAUSTED'
  | 'WX_PHONE_FAILED'
  | 'UNKNOWN'

/** 页面可分支的微信登录错误（与传输层 `MiniAppHttpError` 解耦）。 */
export class MiniAppWechatError extends Error {
  readonly code: WechatAuthErrorCode
  /** 后端业务码（本地错误如 wx.login 失败时为空） */
  readonly httpCode?: number

  constructor(code: WechatAuthErrorCode, message: string, httpCode?: number) {
    super(message)
    this.name = 'MiniAppWechatError'
    this.code = code
    this.httpCode = httpCode
  }
}

/** 业务码 → 本端错误码（40131-40136 是计划 §3.7 的权威映射）。 */
const WECHAT_HTTP_ERROR_MAP: Readonly<Record<number, WechatAuthErrorCode>> = {
  [WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_CODE_INVALID]: 'WECHAT_CODE_INVALID',
  [WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_UPSTREAM_REJECTED]:
    'WECHAT_UPSTREAM_REJECTED',
  [WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_BINDING_CONFLICT]: 'WECHAT_BINDING_CONFLICT',
  [WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_PHONE_REQUIRED]: 'WECHAT_PHONE_REQUIRED',
  [WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_BIND_TICKET_INVALID]:
    'WECHAT_BIND_TICKET_INVALID',
  [WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_REALM_CONFLICT]: 'WECHAT_REALM_CONFLICT',
  [WalnutAdminConstAppResponseCode.UNAUTHORIZED_SIGNUP_BANNED]: 'WECHAT_SIGNUP_BANNED',
  [WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_BANNED]: 'WECHAT_ACCOUNT_BANNED',
  [WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED]: 'WECHAT_RATE_LIMITED',
  // 传输层已 best-effort 撤掉旧 RT；页面提示「已结束本设备旧会话，请重新登录」。
  [WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH]: 'DUPLICATE_SIGN_IN',
}

/** 业务码 → 本端错误码（40131-40136 是计划 §3.7 的权威映射）。 */
export function toMiniAppWechatError(error: unknown): MiniAppWechatError {
  if (error instanceof MiniAppWechatError) return error

  if (error instanceof MiniAppHttpError) {
    const mapped = WECHAT_HTTP_ERROR_MAP[error.code]
    if (mapped !== undefined) return new MiniAppWechatError(mapped, error.message, error.code)
    return new MiniAppWechatError('UNKNOWN', error.message, error.code)
  }

  return new MiniAppWechatError('UNKNOWN', error instanceof Error ? error.message : String(error))
}

// ============ wx.login 端口 ============

export interface WxLoginResult {
  code?: string
  errMsg?: string
}

/** `wx.login` 的可注入端口（单测替身；运行期由 `createWxLoginPort` 提供）。 */
export interface WxLoginPort {
  login: () => Promise<WxLoginResult>
}

export function createWxLoginPort(): WxLoginPort {
  return {
    login: () =>
      new Promise<WxLoginResult>((resolve, reject) => {
        try {
          wx.login({
            success: (result) => resolve({ code: result.code, errMsg: result.errMsg }),
            fail: (result) => {
              reject(
                new MiniAppWechatError(
                  'WX_LOGIN_FAILED',
                  typeof result?.errMsg === 'string' ? result.errMsg : 'wx.login failed',
                ),
              )
            },
          })
        } catch (error) {
          reject(
            new MiniAppWechatError(
              'WX_LOGIN_FAILED',
              error instanceof Error ? error.message : String(error),
            ),
          )
        }
      }),
  }
}

/** 取一次性的微信登录 code；失败 / 空 code 一律 `WX_LOGIN_FAILED`（页面可重试）。 */
export async function requestLoginCode(port?: WxLoginPort): Promise<string> {
  const result = await (port ?? createWxLoginPort()).login()
  const code = typeof result?.code === 'string' ? result.code : ''
  if (!code) {
    throw new MiniAppWechatError('WX_LOGIN_FAILED', result?.errMsg || 'wx.login returned no code')
  }

  return code
}

// ============ 手机号快速验证事件（legacy：登录页不再提供入口） ============

export type PhoneNumberEventResult =
  | { kind: 'code'; code: string }
  | { kind: 'denied' }
  | { kind: 'quota_exhausted' }
  | { kind: 'failed'; reason: string }

/**
 * 解析 `<button open-type="getPhoneNumber">` 的 `event.detail`：
 * 成功是 `detail.code`（5 分钟、一次性）；拒绝看 `errMsg` 含 deny；
 * 额度不足是官方组件错误码 `errno === 1400001`；其他失败保留 errMsg 摘要供页面重试。
 */
export function parsePhoneNumberEvent(detail: unknown): PhoneNumberEventResult {
  const payload = detail as { code?: unknown; errMsg?: unknown; errno?: unknown } | null | undefined

  if (typeof payload?.code === 'string' && payload.code !== '') {
    return { kind: 'code', code: payload.code }
  }

  if (payload?.errno === 1400001) {
    return { kind: 'quota_exhausted' }
  }

  const errMsg = typeof payload?.errMsg === 'string' ? payload.errMsg : ''
  if (/deny|denied|cancel/i.test(errMsg)) {
    return { kind: 'denied' }
  }

  return { kind: 'failed', reason: errMsg || 'getPhoneNumber failed' }
}

// ============ API 端点 ============

export function wechatLoginAPI(data: { code: string }) {
  return httpClient.post<AuthWechatLoginResponse>({ url: AuthRoutes.WECHAT_LOGIN, data })
}

export function wechatPhoneAPI(data: AuthWechatPhoneRequest) {
  return httpClient.post<AuthWechatLoginResponse>({ url: AuthRoutes.WECHAT_PHONE, data })
}

export function wechatBindAPI(data: AuthWechatBindRequest) {
  return httpClient.post<AuthWechatStatusResponse>({ url: AuthRoutes.WECHAT_BIND, data })
}

export function wechatUnbindAPI(data: AuthWechatUnbindRequest) {
  return httpClient.post<boolean>({ url: AuthRoutes.WECHAT_UNBIND, data })
}

export function wechatPhoneChangeAPI(data: AuthWechatPhoneChangeRequest) {
  return httpClient.post<AuthWechatLoginResponse>({ url: AuthRoutes.WECHAT_PHONE_CHANGE, data })
}

export function wechatStatusAPI() {
  return httpClient.get<AuthWechatStatusResponse>({ url: AuthRoutes.WECHAT_STATUS })
}

// ============ 登录 / 绑定流程 ============

async function applyWechatLoginResponse(
  response: AuthWechatLoginResponse,
): Promise<AppLoginResult> {
  // `status=bound` 的响应才有 token；缺 accessToken 说明服务端/网关异常，不伪造登录。
  // 微信登录 / 换绑手机号都是换会话：清旧 RT 与 signKey，不继承上一会话凭据。
  return await applyAuthTokenPayload(
    response,
    resolveUserNameFromAccessToken(response.accessToken ?? ''),
    '',
    { mode: 'login' },
  )
}

export type WechatLoginOutcome =
  | { status: 'bound'; session: AuthSession }
  | { status: 'phone_required'; bindTicket: string; expiresIn: number }

export interface WechatLoginOptions {
  /** 单测注入；运行期省略 = `wx.login` */
  port?: WxLoginPort
  /** 复用调用方已取得的 `wx.login` code（避免 5 分钟内重复取码） */
  loginCode?: string
}

/**
 * 微信一键登录：`wx.login` → `POST /auth/wechat/login`。
 * 已绑定：落 AT/RT/sessionKey 返回 `bound`；未绑定：只返回 `phone_required` + 一次性
 * bindTicket（不建号、不发 token），ticket 必须留在页面状态、不落 storage。
 */
export async function loginWithWechat(
  options: WechatLoginOptions = {},
): Promise<WechatLoginOutcome> {
  try {
    await ensureDeviceRegistered()
    const code = options.loginCode ?? (await requestLoginCode(options.port))
    const response = await wechatLoginAPI({ code })

    if (response.status === 'phone_required') {
      const bindTicket = typeof response.bindTicket === 'string' ? response.bindTicket : ''
      if (!bindTicket) {
        throw new MiniAppWechatError(
          'WECHAT_BIND_TICKET_INVALID',
          'server returned phone_required without bindTicket',
        )
      }

      return {
        status: 'phone_required',
        bindTicket,
        expiresIn: response.bindTicketExpiresIn ?? 0,
      }
    }

    const vaultReady = await prepareStorageVault()
    if (!vaultReady) clearPersistedAuthCredentials()
    return { status: 'bound', session: await applyWechatLoginResponse(response) }
  } catch (error) {
    throw toMiniAppWechatError(error)
  }
}

export interface WechatPhoneLoginInput {
  /** `getPhoneNumber` 的 `detail.code` */
  phoneCode: string
  /** `/login` 返回的一次性 bindTicket（页面状态，不落 storage） */
  bindTicket?: string
  /** 与 bindTicket 二选一；都没有时自动取一次 `wx.login` code */
  loginCode?: string
  port?: WxLoginPort
}

/**
 * 手机号快速验证登录 / 首绑：`POST /auth/wechat/phone`。**legacy**：依赖微信手机号组件，
 * 个人主体不可用，登录页不再提供入口（B3）；保留实现供历史行为回归。
 * 成功后 AT / RT / sessionKey 一起落盘；bindTicket 由调用方在成功后丢弃（一次性）。
 */
export async function loginWithWechatPhone(input: WechatPhoneLoginInput): Promise<AuthSession> {
  try {
    await ensureDeviceRegistered()

    let loginCode = input.loginCode
    if (!input.bindTicket && !loginCode) {
      loginCode = await requestLoginCode(input.port)
    }

    const response = await wechatPhoneAPI({
      phoneCode: input.phoneCode,
      ...(input.bindTicket ? { bindTicket: input.bindTicket } : {}),
      ...(loginCode ? { loginCode } : {}),
    })

    if (response.status !== 'bound') {
      throw new MiniAppWechatError(
        'WECHAT_PHONE_REQUIRED',
        'server did not issue tokens after phone verification',
      )
    }

    const vaultReady = await prepareStorageVault()
    if (!vaultReady) clearPersistedAuthCredentials()
    return await applyWechatLoginResponse(response)
  } catch (error) {
    throw toMiniAppWechatError(error)
  }
}

export interface WechatBindInput {
  phoneCode: string
  loginCode?: string
  port?: WxLoginPort
}

/** 已登录用户绑定当前微信（step-up：当前手机号 quick-verify + 要绑的微信 loginCode）。 */
export async function bindWechat(input: WechatBindInput): Promise<WechatStatusResponse> {
  try {
    const loginCode = input.loginCode ?? (await requestLoginCode(input.port))
    return await wechatBindAPI({ loginCode, phoneCode: input.phoneCode })
  } catch (error) {
    throw toMiniAppWechatError(error)
  }
}

/**
 * 解绑当前用户全部微信绑定（step-up：当前手机号 quick-verify）。
 * 服务端会撤销该用户全部会话 —— 本地 AT/RT/sessionKey 必须一起清，
 * 否则下一笔请求会拿已撤销的 signKey 打出 40112。
 */
export async function unbindWechat(phoneCode: string): Promise<boolean> {
  try {
    const result = await wechatUnbindAPI({ phoneCode })
    if (result) clearAuthSession()
    return result
  } catch (error) {
    throw toMiniAppWechatError(error)
  }
}

export interface WechatPhoneChangeInput {
  newPhoneCode: string
  loginCode?: string
  oldPhoneCode?: string
  port?: WxLoginPort
}

/**
 * 换绑手机号（step-up：新手机号 quick-verify + 已绑定 openid 的 loginCode 或旧手机号 code）。
 * 服务端全端下线并为当前设备签发新 AT/RT/sessionKey —— 响应按登录响应落盘。
 */
export async function changeWechatPhone(input: WechatPhoneChangeInput): Promise<AuthSession> {
  try {
    const loginCode =
      input.loginCode ?? (input.oldPhoneCode ? undefined : await requestLoginCode(input.port))

    const response = await wechatPhoneChangeAPI({
      newPhoneCode: input.newPhoneCode,
      ...(loginCode ? { loginCode } : {}),
      ...(input.oldPhoneCode ? { oldPhoneCode: input.oldPhoneCode } : {}),
    })

    if (response.status !== 'bound') {
      throw new MiniAppWechatError(
        'WECHAT_PHONE_REQUIRED',
        'server did not issue tokens after phone change',
      )
    }

    // 换绑会撤销该用户全部会话（含旧 AT/RT/sessionKey）；按 login 模式落新三件套。
    const vaultReady = await prepareStorageVault()
    if (!vaultReady) clearPersistedAuthCredentials()
    return await applyWechatLoginResponse(response)
  } catch (error) {
    throw toMiniAppWechatError(error)
  }
}

export function getWechatStatus() {
  return wechatStatusAPI()
}

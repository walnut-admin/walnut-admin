import type { components } from '@walnut/api-types'
import type { HttpClient } from '@/http/http-client'
import { AuthRoutes, WalnutAdminConstAppResponseCode as ResponseCode } from '@walnut/contract'
import { httpClient } from '@/http/axios-client'
import { MiniAppHttpError } from '@/http/http-client'

/**
 * 扫码确认 API（扫码端）。
 *
 * 只做两件事：把确认端 ticket 发给 `/auth/qr/scan` 换确认页事实，再把显式
 * approve / deny 发给 `/auth/qr/confirm`。两个响应都**不含** token：确认端不持有
 * 发起端（admin-web）的 AT / RT / sessionKey，兑换只在 Web 侧发生。
 * 鉴权 / 设备头 / 签名由 `axios-client` 统一附加。
 *
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

export type QrScanResponse = components['schemas']['QrScanResponseDTO']
export type QrScanAccount = components['schemas']['QrScanAccountDTO']
export type QrConfirmResponse = components['schemas']['QrConfirmResponseDTO']
export type QrConfirmDecision = components['schemas']['QrConfirmRequestDTO']['decision']

/** 错误分类（UI 只按分类出文案；原始业务码保留在 `httpCode` 便于排查 / 埋点）。 */
export type MiniAppQrErrorCode =
  | 'INVALID'
  | 'EXPIRED'
  | 'STATE_CONFLICT'
  | 'ALREADY_SCANNED'
  | 'SCANNER_MISMATCH'
  | 'EXCHANGE_INVALID'
  | 'EXCHANGE_DEVICE_MISMATCH'
  | 'RATE_LIMITED'
  | 'DUPLICATE_AUTH'
  | 'MFA_REQUIRED'
  | 'MFA_VERIFY_FAILED'
  | 'CLIENT_MISMATCH'
  | 'CLIENT_NOT_ALLOWED'
  | 'SESSION_ENDED'
  | 'UNAVAILABLE'
  | 'UNKNOWN'

export class MiniAppQrError extends Error {
  readonly code: MiniAppQrErrorCode
  /** 服务端业务码；网络 / 本地错误为空。 */
  readonly httpCode?: number

  constructor(code: MiniAppQrErrorCode, message: string, httpCode?: number) {
    super(message)
    this.name = 'MiniAppQrError'
    this.code = code
    this.httpCode = httpCode
  }
}

/**
 * 服务端业务码 → UI 分类。
 *
 * 40054（确认端账号 / 设备不匹配）与 40122（端不被允许）是 K7c 前最常见的拒绝：
 * 两者都必须有明确文案，绝不能显示「已确认」。
 */
const QR_HTTP_ERROR_MAP: Readonly<Record<number, MiniAppQrErrorCode>> = {
  [ResponseCode.QR_TICKET_INVALID]: 'INVALID',
  [ResponseCode.QR_TICKET_EXPIRED]: 'EXPIRED',
  [ResponseCode.QR_TICKET_STATE_CONFLICT]: 'STATE_CONFLICT',
  [ResponseCode.QR_TICKET_ALREADY_SCANNED]: 'ALREADY_SCANNED',
  [ResponseCode.QR_TICKET_SCANNER_MISMATCH]: 'SCANNER_MISMATCH',
  [ResponseCode.QR_EXCHANGE_INVALID]: 'EXCHANGE_INVALID',
  [ResponseCode.QR_EXCHANGE_DEVICE_MISMATCH]: 'EXCHANGE_DEVICE_MISMATCH',
  [ResponseCode.QR_TICKET_LIMIT]: 'RATE_LIMITED',
  [ResponseCode.TOO_MANY_REQUESTS]: 'RATE_LIMITED',
  [ResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED]: 'RATE_LIMITED',
  [ResponseCode.UNAUTHORIZED_DUPLICATE_AUTH]: 'DUPLICATE_AUTH',
  [ResponseCode.UNAUTHORIZED_MFA_REQUIRED]: 'MFA_REQUIRED',
  [ResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED]: 'MFA_VERIFY_FAILED',
  [ResponseCode.UNAUTHORIZED_CLIENT_MISMATCH]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED]: 'CLIENT_NOT_ALLOWED',
  [ResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED]: 'SESSION_ENDED',
  [ResponseCode.SERVICE_UNAVAILABLE]: 'UNAVAILABLE',
  [ResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN]: 'UNAVAILABLE',
  [ResponseCode.SERVICE_UNAVAILABLE_DEPENDENCY_DOWN]: 'UNAVAILABLE',
  [ResponseCode.SERVICE_UNAVAILABLE_MAINTENANCE]: 'UNAVAILABLE',
}

const QR_ERROR_MESSAGES: Readonly<Record<MiniAppQrErrorCode, string>> = {
  INVALID: '二维码无效或已失效，请让网页刷新后重新扫码',
  EXPIRED: '二维码已过期，请让网页刷新后重新扫码',
  STATE_CONFLICT: '该登录请求状态已变化，请让网页重新发起',
  ALREADY_SCANNED: '该二维码已被其他设备扫描，请让网页重新发起',
  SCANNER_MISMATCH:
    '当前账号或设备与这次登录请求不匹配，暂不能确认。请使用发起请求的账号重新扫码。',
  EXCHANGE_INVALID: '登录兑换凭据无效或已使用，请重新扫码',
  EXCHANGE_DEVICE_MISMATCH: '兑换设备与发起登录的设备不一致，请回到发起登录的设备上完成',
  RATE_LIMITED: '操作过于频繁，请稍后重试',
  DUPLICATE_AUTH: '该账号已在其他设备登录，请重新登录后再确认',
  MFA_REQUIRED: '当前登录会话还未完成二次验证，请先完成 MFA 再扫码确认',
  MFA_VERIFY_FAILED: 'MFA 验证未通过，请重新完成二次验证后再试',
  CLIENT_MISMATCH: '登录端类型不匹配，请重新登录后再确认',
  CLIENT_NOT_ALLOWED:
    '当前端暂不能确认这次登录：服务端尚未开放小程序扫码确认，请使用管理员 App 或等待服务端放开（K7c）后重试。',
  SESSION_ENDED: '当前登录会话已结束，请重新登录后再扫码',
  UNAVAILABLE: '扫码登录暂不可用，请稍后再试',
  UNKNOWN: '扫码确认失败，请稍后再试',
}

export function toMiniAppQrError(error: unknown): MiniAppQrError {
  if (error instanceof MiniAppQrError) return error

  if (error instanceof MiniAppHttpError) {
    const code = QR_HTTP_ERROR_MAP[error.code] ?? 'UNKNOWN'
    return new MiniAppQrError(code, error.message, error.code)
  }

  return new MiniAppQrError('UNKNOWN', error instanceof Error ? error.message : String(error))
}

/** UI 文案：未登记的本地错误保留原始 message（便于定位扫码 / 网络问题）。 */
export function describeMiniAppQrError(error: unknown): string {
  const qrError = toMiniAppQrError(error)
  if (qrError.code === 'UNKNOWN' && qrError.message !== '') {
    return qrError.message
  }
  return QR_ERROR_MESSAGES[qrError.code]
}

export interface QrConfirmInput {
  ticket: string
  decision: QrConfirmDecision
}

export interface QrApi {
  /** 绑定确认端（首次 scan）：返回站点 / 浏览器 / 地点 / 时间 / 短码 / 掩码账号，无 token */
  scan: (ticket: string) => Promise<QrScanResponse>
  /** 显式 approve / deny：响应只有 state + version，无 token */
  confirm: (input: QrConfirmInput) => Promise<QrConfirmResponse>
}

export function createQrApi(client: Pick<HttpClient, 'post'>): QrApi {
  return {
    async scan(ticket: string): Promise<QrScanResponse> {
      try {
        return await client.post<QrScanResponse>({
          url: AuthRoutes.QR_SCAN,
          data: { ticket },
        })
      } catch (error) {
        throw toMiniAppQrError(error)
      }
    },

    async confirm(input: QrConfirmInput): Promise<QrConfirmResponse> {
      try {
        return await client.post<QrConfirmResponse>({
          url: AuthRoutes.QR_CONFIRM,
          data: { ticket: input.ticket, decision: input.decision },
        })
      } catch (error) {
        throw toMiniAppQrError(error)
      }
    },
  }
}

/** 运行期单例：传输层复用 `axios-client`（AT / 设备 / 签名头统一附加）。 */
export const qrApi: QrApi = createQrApi(httpClient)

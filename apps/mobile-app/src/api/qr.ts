import type { ApiPath, components } from '@walnut/api-types'
import type { MobileHttpClient } from '@/http/fetch-client'
import { AuthRoutes, WalnutAdminConstAppResponseCode as ResponseCode } from '@walnut/contract'
import { FetchHttpError } from '@/http/fetch-client'

/**
 * 扫码确认 API（M2；计划 §3.1 / §3.4 / §7.5 M2）。
 * 只做两件事：把确认端 ticket 发给 `/auth/qr/scan` 换确认页事实，再把显式
 * approve / deny 发给 `/auth/qr/confirm`。两个响应都**不含** token：确认端不持有
 * 发起端（admin-web）的 AT / RT / sessionKey，兑换只在 Web 侧发生。
 * 鉴权 / 设备头 / native 签名由 `fetch-client` 统一附加；扫码确认是登录后双域能力，
 * admin / app 会话都放行 `/auth/qr`，同域确认矩阵由服务端按票校验（40122 仍映射为 UI 文案）。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

export type QrScanResponse = components['schemas']['QrScanResponseDTO']
export type QrScanAccount = components['schemas']['QrScanAccountDTO']
export type QrConfirmResponse = components['schemas']['QrConfirmResponseDTO']
export type QrConfirmDecision = components['schemas']['QrConfirmRequestDTO']['decision']

/** 错误分类（UI 只按分类出文案；原始业务码保留在 `httpCode` 便于排查 / 埋点）。 */
export type MobileQrErrorCode =
  | 'INVALID'
  | 'EXPIRED'
  | 'STATE_CONFLICT'
  | 'ALREADY_SCANNED'
  | 'SCANNER_MISMATCH'
  | 'EXCHANGE_INVALID'
  | 'EXCHANGE_DEVICE_MISMATCH'
  | 'RATE_LIMITED'
  | 'DUPLICATE_AUTH'
  | 'CLIENT_NOT_ALLOWED'
  | 'CLIENT_MISMATCH'
  | 'SESSION_ENDED'
  | 'UNAVAILABLE'
  | 'UNKNOWN'

export class MobileQrError extends Error {
  readonly code: MobileQrErrorCode
  /** 服务端业务码；网络 / 本地错误为空 */
  readonly httpCode?: number

  constructor(code: MobileQrErrorCode, message: string, httpCode?: number) {
    super(message)
    this.name = 'MobileQrError'
    this.code = code
    this.httpCode = httpCode
  }
}

/**
 * 服务端业务码 → UI 分类（计划 §2.10 / §3.1）。
 *
 * 确认端最常看到的是 40050–40057（票据失效 / 已被扫 / 确认端不匹配）、40109（重复认证）、
 * 40122（端不允许）与 50301（开关关闭）。40121 / 40123 / 40124 说明本端会话已不可用，
 * 统一收敛到 `SESSION_ENDED`（fetch-client 已按端策略清态）。
 */
const QR_HTTP_ERROR_MAP: Readonly<Record<number, MobileQrErrorCode>> = {
  [ResponseCode.QR_TICKET_INVALID]: 'INVALID',
  [ResponseCode.QR_TICKET_EXPIRED]: 'EXPIRED',
  [ResponseCode.QR_TICKET_STATE_CONFLICT]: 'STATE_CONFLICT',
  [ResponseCode.QR_TICKET_ALREADY_SCANNED]: 'ALREADY_SCANNED',
  [ResponseCode.QR_TICKET_SCANNER_MISMATCH]: 'SCANNER_MISMATCH',
  [ResponseCode.QR_EXCHANGE_INVALID]: 'EXCHANGE_INVALID',
  [ResponseCode.QR_EXCHANGE_DEVICE_MISMATCH]: 'EXCHANGE_DEVICE_MISMATCH',
  [ResponseCode.QR_TICKET_LIMIT]: 'RATE_LIMITED',
  [ResponseCode.UNAUTHORIZED_DUPLICATE_AUTH]: 'DUPLICATE_AUTH',
  [ResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED]: 'CLIENT_NOT_ALLOWED',
  [ResponseCode.UNAUTHORIZED_CLIENT_MISMATCH]: 'CLIENT_MISMATCH',
  [ResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED]: 'SESSION_ENDED',
  [ResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN]: 'UNAVAILABLE',
}

/** 确认端文案（中文基线；登录页同样把文案放页面层，不引入 i18n 框架）。 */
const QR_ERROR_MESSAGES: Readonly<Record<MobileQrErrorCode, string>> = {
  INVALID: '二维码无效或已失效，请让网页刷新后重新扫码',
  EXPIRED: '二维码已过期，请让网页刷新后重新扫码',
  STATE_CONFLICT: '该登录请求状态已变化，请让网页重新发起',
  ALREADY_SCANNED: '该二维码已被其他设备扫描，请让网页重新发起',
  SCANNER_MISMATCH: '扫码的账号或设备与当前会话不一致，请重新扫码',
  EXCHANGE_INVALID: '登录兑换凭据无效或已使用，请重新扫码',
  EXCHANGE_DEVICE_MISMATCH: '兑换设备与发起登录的设备不一致，请回到发起登录的设备上完成',
  RATE_LIMITED: '操作过于频繁，请稍后重试',
  DUPLICATE_AUTH: '该账号已在其他设备登录，请重新登录后再确认',
  CLIENT_NOT_ALLOWED: '服务端尚未开放当前账号的扫码确认能力，请稍后再试或更新版本',
  CLIENT_MISMATCH: '登录会话与当前客户端不匹配，请重新登录',
  SESSION_ENDED: '当前登录会话已结束，请重新登录后再扫码',
  UNAVAILABLE: '扫码登录暂不可用，请稍后再试',
  UNKNOWN: '扫码确认失败，请稍后再试',
}

export function toMobileQrError(error: unknown): MobileQrError {
  if (error instanceof MobileQrError) return error

  if (error instanceof FetchHttpError) {
    const code = QR_HTTP_ERROR_MAP[error.code] ?? 'UNKNOWN'
    return new MobileQrError(code, error.message, error.code)
  }

  return new MobileQrError('UNKNOWN', error instanceof Error ? error.message : String(error))
}

/** UI 文案：未登记的本地错误保留原始 message（便于定位解码 / 相机问题）。 */
export function describeMobileQrError(error: unknown): string {
  const qrError = toMobileQrError(error)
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

export function createQrApi(deps: { client: Pick<MobileHttpClient, 'post'> }): QrApi {
  return {
    async scan(ticket: string): Promise<QrScanResponse> {
      try {
        return await deps.client.post<QrScanResponse>({
          url: AuthRoutes.QR_SCAN satisfies ApiPath,
          data: { ticket },
        })
      } catch (error) {
        throw toMobileQrError(error)
      }
    },

    async confirm(input: QrConfirmInput): Promise<QrConfirmResponse> {
      try {
        return await deps.client.post<QrConfirmResponse>({
          url: AuthRoutes.QR_CONFIRM satisfies ApiPath,
          data: { ticket: input.ticket, decision: input.decision },
        })
      } catch (error) {
        throw toMobileQrError(error)
      }
    },
  }
}

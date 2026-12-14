import type { ApiPath, AuthTokenPayload, components } from '@walnut/api-types'
import { AuthRoutes, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * 自建扫码登录 · Web 侧 API（计划 §3.3 / §7.3 Q2）。
 *
 * 类型直接取 `@walnut/api-types` 的生成物（服务端 Q1 DTO 的 wire 形状），不手抄；
 * 路径来自 contract `AuthRoutes.QR_*` 并用 `satisfies ApiPath` 钉住。
 * ticket 只由调用方保存在组件内存里：本模块不写 localStorage / URL / 埋点。
 *
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

export type QrTicketRequest = components['schemas']['QrTicketRequestDTO']
export type QrTicketResponse = components['schemas']['QrTicketResponseDTO']
export type QrStatusResponse = components['schemas']['QrStatusResponseDTO']
export type QrStatusApproved = components['schemas']['QrStatusApprovedDTO']
export type QrScanResponse = components['schemas']['QrScanResponseDTO']
export type QrScanAccount = components['schemas']['QrScanAccountDTO']
export type QrConfirmRequest = components['schemas']['QrConfirmRequestDTO']
export type QrConfirmResponse = components['schemas']['QrConfirmResponseDTO']

/** 二维码 payload 的固定前缀（与服务端 `QR_LOGIN_PAYLOAD_PREFIX` 同形；ticket 只在 fragment） */
export const QR_LOGIN_PAYLOAD_PREFIX = 'walnut-admin://auth/qr#t='

/**
 * 错误码 → i18n key 映射（计划 §3.3 / §3.8；Q2 只做展示，不做 40109 服务端预检 / 限流）。
 *
 * `40109`（同设备已有会话）不在 QR 模块里静默自愈：exchange 请求带
 * `_duplicateAuthRetried` 跳过全局 40109 自愈，由本页明确展示出口。
 */
export const QR_ERROR_MESSAGE_KEYS: Readonly<Record<number, string>> = {
  [WalnutAdminConstAppResponseCode.QR_TICKET_INVALID]: 'qr.login.invalid',
  [WalnutAdminConstAppResponseCode.QR_TICKET_EXPIRED]: 'qr.login.expired',
  [WalnutAdminConstAppResponseCode.QR_TICKET_STATE_CONFLICT]: 'qr.login.stateConflict',
  [WalnutAdminConstAppResponseCode.QR_TICKET_ALREADY_SCANNED]: 'qr.login.alreadyScanned',
  [WalnutAdminConstAppResponseCode.QR_TICKET_SCANNER_MISMATCH]: 'qr.login.scannerMismatch',
  [WalnutAdminConstAppResponseCode.QR_EXCHANGE_INVALID]: 'qr.login.exchangeInvalid',
  [WalnutAdminConstAppResponseCode.QR_EXCHANGE_DEVICE_MISMATCH]: 'qr.login.deviceMismatch',
  [WalnutAdminConstAppResponseCode.QR_TICKET_LIMIT]: 'qr.login.rateLimited',
  [WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH]: 'qr.login.duplicateAuth',
  [WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN]: 'qr.login.unavailable',
}

/** 未登记错误码的统一文案 */
export const QR_GENERIC_ERROR_MESSAGE_KEY = 'qr.login.genericError'

/** 任意错误对象（响应拦截器抛出的 `IAppResponseError`）里的业务码 */
export function getQrErrorCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined

  const code = (error as { code?: unknown }).code
  return typeof code === 'number' ? code : undefined
}

export function getQrErrorMessageKey(errorOrCode: unknown): string {
  const code = typeof errorOrCode === 'number' ? errorOrCode : getQrErrorCode(errorOrCode)
  return code === undefined
    ? QR_GENERIC_ERROR_MESSAGE_KEY
    : (QR_ERROR_MESSAGE_KEYS[code] ?? QR_GENERIC_ERROR_MESSAGE_KEY)
}

/**
 * 创建 Web 票。`replace: true` 由本页固定传入：同 Web 设备有活跃票时先取消旧票再建新票，
 * 保证二维码内容可直接渲染（`reused=true` 时服务端不返回 ticket 原文）。
 */
export function createQrTicketAPI(data: QrTicketRequest = { replace: true }) {
  return getAppAxios().post<QrTicketResponse>({
    url: AuthRoutes.QR_TICKET satisfies ApiPath,
    data,
  })
}

/** 轮询票状态：只回 state / version / 掩码账号；不返回 ticket / token */
export function getQrStatusAPI(ticket: string) {
  return getAppAxios().post<QrStatusResponse>({
    url: AuthRoutes.QR_STATUS satisfies ApiPath,
    data: { ticket },
  })
}

/** 确认端扫码（Q2 的 admin-web 确认页 / M2 App）；响应不含任何会话材料 */
export function scanQrTicketAPI(ticket: string) {
  return getAppAxios().post<QrScanResponse>({
    url: AuthRoutes.QR_SCAN satisfies ApiPath,
    data: { ticket },
  })
}

/** 确认端显式 approve / deny；响应不含任何会话材料 */
export function confirmQrTicketAPI(data: QrConfirmRequest) {
  return getAppAxios().post<QrConfirmResponse>({
    url: AuthRoutes.QR_CONFIRM satisfies ApiPath,
    data,
  })
}

/** 发起端取消自己的票（终态幂等） */
export function cancelQrTicketAPI(ticket: string) {
  return getAppAxios().post<QrConfirmResponse>({
    url: AuthRoutes.QR_CANCEL satisfies ApiPath,
    data: { ticket },
  })
}

/**
 * 兑换已 APPROVED 的票。`_duplicateAuthRetried: true` 是复用拦截器的
 * 「本请求跳过 40109 自愈」开关：计划 §3.8 要求 40109 不自动重试 / 不静默登出，
 * 由 QR 页面展示「先在其它端退出或换账号」+ 退出入口。
 */
export function exchangeQrTicketAPI(ticket: string) {
  return getAppAxios().post<AuthTokenPayload>({
    url: AuthRoutes.QR_EXCHANGE satisfies ApiPath,
    data: { ticket },
    _duplicateAuthRetried: true,
  })
}

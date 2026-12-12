/**
 * QR 登录 payload 解析（M2；计划 §3.1 / §3.3）。
 *
 * 固定形状 `walnut-admin://auth/qr#t=<ticket>`：协议 / host / path 必须逐字匹配，
 * ticket 只允许出现在 fragment 的 `t` 上，且只接受 base64url 字符集。
 * 任何多余参数、query 形式、其它协议一律判为非法（提示重新扫描，不把原文发出去）。
 *
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

/** 与服务端 `QR_LOGIN_PAYLOAD_PREFIX` 同形（跨端常量宜进 contract；M2 不改 packages）。 */
export const QR_LOGIN_PAYLOAD_PREFIX = 'walnut-admin://auth/qr#t='

/** 服务端 ticket = base64url(randomBytes(32))；这里按字符集 + DTO 上限宽松校验。 */
const TICKET_PATTERN = /^[\w-]{1,512}$/

export type QrPayloadParseFailure = 'empty' | 'unsupported' | 'missing-ticket' | 'malformed'

export type QrPayloadParseResult =
  | { ok: true; ticket: string }
  | { ok: false; reason: QrPayloadParseFailure }

/**
 * 解析扫码文本。只 trim 首尾空白（部分扫码器会带换行），不 trim ticket 内部；
 * ticket 为空、含 `#` / `&` / `=` 等额外字符时都判非法。
 */
export function parseQrLoginPayload(raw: string | null | undefined): QrPayloadParseResult {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'empty' }
  }

  const value = raw.trim()
  if (value === '') {
    return { ok: false, reason: 'empty' }
  }

  if (!value.startsWith(QR_LOGIN_PAYLOAD_PREFIX)) {
    // 形状对但缺 fragment（例如 ticket 被放进 query / path）给更具体的失败原因。
    if (value === 'walnut-admin://auth/qr' || value.startsWith('walnut-admin://auth/qr?')) {
      return { ok: false, reason: 'missing-ticket' }
    }

    return { ok: false, reason: 'unsupported' }
  }

  const ticket = value.slice(QR_LOGIN_PAYLOAD_PREFIX.length)
  if (ticket === '') {
    return { ok: false, reason: 'missing-ticket' }
  }

  if (!TICKET_PATTERN.test(ticket)) {
    return { ok: false, reason: 'malformed' }
  }

  return { ok: true, ticket }
}

/** 面向用户的失败文案；`unsupported` 明确提示「不是本系统的二维码」。 */
export function describeQrPayloadFailure(reason: QrPayloadParseFailure): string {
  switch (reason) {
    case 'empty':
      return '没有识别到二维码内容，请重新扫描'
    case 'missing-ticket':
      return '二维码缺少登录票据，请让网页刷新后重新扫码'
    case 'malformed':
      return '二维码内容不完整或已损坏，请让网页刷新后重新扫码'
    case 'unsupported':
    default:
      return '这不是管理后台的登录二维码，请重新扫描'
  }
}

import type { DesktopDeepLink } from './desktop-api'

/**
 * 深链参数与 IPC 事件形状校验的共享真源（主进程解析器 / preload 接收器同口径）。
 *
 * 两端都做一次校验：主进程确保入站 URL 只有白名单形状；preload 再对 IPC 载荷做
 * 防御性重建，绝不把未知字段 / 非法 ticket 透传给站点监听器。
 */

export const DEEP_LINK_MAX_INTENT_LENGTH = 128
export const DEEP_LINK_MAX_CHALLENGE_LENGTH = 128
export const DEEP_LINK_MAX_TICKET_LENGTH = 256

/** 服务端 `randomBytes(32).toString('base64url')` 的字符集（不带 padding）。 */
const PARAMETER_PATTERN = /^[\w-]+$/
/** 日志 / 关联用摘要：sha256 前 8 字节（16 个 hex 字符）。 */
const REF_PATTERN = /^[0-9a-f]{16}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 非空 base64url 文本且不超过长度上限。 */
export function isValidDeepLinkParameter(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    PARAMETER_PATTERN.test(value)
  )
}

function isValidRef(value: unknown): value is string {
  return typeof value === 'string' && REF_PATTERN.test(value)
}

/**
 * 校验并重建主进程 → renderer 的深链事件。
 *
 * 只认三条白名单路径与合法参数形状；未知字段一律丢弃（返回新对象），非法载荷返回 null。
 * 调用方只允许记录 reason，禁止记录 ticket / 原始载荷。
 */
export function sanitizeDesktopDeepLinkEvent(value: unknown): DesktopDeepLink | null {
  if (!isRecord(value)) return null

  const { route, ref } = value
  if (!isValidRef(ref)) return null

  if (route === 'auth/device') {
    const { intent, challenge } = value
    if (!isValidDeepLinkParameter(intent, DEEP_LINK_MAX_INTENT_LENGTH)) return null
    if (!isValidDeepLinkParameter(challenge, DEEP_LINK_MAX_CHALLENGE_LENGTH)) return null
    return { route, intent, challenge, ref }
  }

  if (route === 'auth/qr' || route === 'qr/confirm') {
    const { ticket } = value
    if (!isValidDeepLinkParameter(ticket, DEEP_LINK_MAX_TICKET_LENGTH)) return null
    return { route, ticket, ref }
  }

  return null
}

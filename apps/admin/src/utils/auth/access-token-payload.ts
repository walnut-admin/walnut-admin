import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'

/**
 * 从 AT payload 读取会话声明（只解 base64url，不验签）。
 *
 * 解析失败或结构不合法返回 `null`；调用方不得把未验签内容当作授权依据。
 */
export function decodeAccessTokenPayload(
  token: string | null | undefined,
): IWalnutAdminAccessTokenPayload | null {
  if (typeof token !== 'string' || token === '') return null

  const payloadSegment = token.split('.')[1]
  if (!payloadSegment) return null

  try {
    const base64 = payloadSegment.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
    const binary = globalThis.atob(padded)
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
    const json = new TextDecoder().decode(bytes)
    const parsed: unknown = JSON.parse(json)

    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null

    return parsed as IWalnutAdminAccessTokenPayload
  } catch {
    return null
  }
}

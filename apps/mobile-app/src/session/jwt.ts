import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'

/**
 * 解出 JWT payload（只做 base64url 解码，不验签 —— 验签在服务端）。
 *
 * 用途仅限本地展示 / 端一致性校验：`ct` / `realm` 是服务端签发值，客户端拿它
 * 交叉验证「登录响应对不对端」，解析失败返回 null（绝不抛）。
 */
export function decodeAccessTokenPayload(token: string): IWalnutAdminAccessTokenPayload | null {
  const segments = token.split('.')
  if (segments.length < 2) {
    return null
  }

  const payloadSegment = segments[1]
  if (!payloadSegment) {
    return null
  }

  const base64 = payloadSegment.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')

  try {
    const runtime = globalThis as {
      atob?: (data: string) => string
      TextDecoder?: new () => { decode: (input: Uint8Array) => string }
    }
    if (!runtime.atob || !runtime.TextDecoder) {
      return null
    }

    const binary = runtime.atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }

    const json = new runtime.TextDecoder().decode(bytes)
    const parsed: unknown = JSON.parse(json)
    if (parsed === null || typeof parsed !== 'object') {
      return null
    }

    return parsed as IWalnutAdminAccessTokenPayload
  } catch {
    return null
  }
}

/** AT 是否仍在本地可用窗口内（默认预留 60s，避免请求在途跨过 exp）。 */
export function isAccessTokenUsable(token: string, skewMs = 60_000, now = Date.now()): boolean {
  const payload = decodeAccessTokenPayload(token)
  if (payload === null || typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
    // 解不出 exp 时交给服务端判断（40101 会触发刷新），本地不擅自清态。
    return true
  }

  return payload.exp * 1000 > now + skewMs
}

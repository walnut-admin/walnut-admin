import { createHmac } from 'node:crypto'

/**
 * Cookie 头的值 = 's:' + val + '.' + HMAC-SHA256(val, secret).base64 去掉尾部 '='；`secret` 取 `app.cookie.secret`（`CookieParserMiddleware` 里 `cookieParser(secret)` 的入参，见 `apps/server/apps/api/src/middleware/src/cookieParser.middleware.ts:13`）。
 * 也就是说：想构造「**签名合法、内容非法**」的 cookie（B5 旧形态 64hex DEVICE_ID、非 cap.js 形态的 CAPJS_TOKEN），只有把签名算对一条路；差一个字符就退回「缺失」路径，测的就不是原对象了（这正是本 helper 存在的理由）。旧 `SIGN_TICKET` cookie 已随 server legacy 删除，本 helper 不再为它签发。
 */
export function signCookieValue(secret: string, value: string): string {
  // cookie-signature 用标准 base64（含 +/），并去掉尾部填充 '='；分隔符是 '.'
  const mac = createHmac('sha256', secret).update(value, 'utf8').digest('base64').replace(/=+$/, '')

  return `s:${value}.${mac}`
}

/**
 * `sign` 的逆：把 Cookie 头里的值还原成**服务端 guard 看到的那份字符串**。
 * 用途是断言侧比对：jar 里存的是 `Set-Cookie` 原样，而 express 的 `res.cookie` 会整条 `encodeURIComponent`（`s:` 落线变成 `s%3A`、cap.js token 的 `:` 变成 `%3A`），服务端 `cookie.parse` 再 `decodeURIComponent` 回来。所以要跟 Redis 缓存值逐字节比，必须先解 URI 再解签名 —— 顺序与服务端一致，且**两种形态都收**（`s:` 与 `s%3A`）。
 * 返回 `undefined` 的两种情况与服务端语义对齐：没有 `s:` 前缀（会被 cookie-parser 整条丢弃）与形态不完整（没有 `.` 分段）。
 */
export function unsignCookieValue(raw: string): string | undefined {
  let decoded = raw

  try {
    decoded = decodeURIComponent(raw)
  } catch {
    // 值里有非法百分号转义：保持原样，让下面的形态判定给出 undefined 而不是让断言侧抛
  }

  if (!decoded.startsWith('s:')) {
    return undefined
  }

  const payload = decoded.slice(2)
  const dot = payload.lastIndexOf('.')

  if (dot <= 0) {
    return undefined
  }

  return payload.slice(0, dot)
}

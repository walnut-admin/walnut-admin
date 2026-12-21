import type { ResponseSignCredentials } from '@walnut/request/response-sign'
import type { ResponseSignPort } from '@walnut/request/types'
import { createResponseSignVerifier } from '@walnut/request/response-sign'
import { getAuthSession } from '@/api/auth-token'
import { getCachedSigningCredentials } from '@/api/sign-handshake'

/**
 * 小程序高价值响应签名校验端口（`X-Response-Sign`，**v3-only**）。
 *
 * 凭据来自同一份握手材料：`getCachedSigningCredentials().aesKey`（内存）+ 当前会话 `sessionKey`
 * （加密落盘的 auth session）；白名单 / resp-v3 canonical / kResp 在 `@walnut/request/response-sign`。
 * 永远按 v3 校验（runtime 恒发 `X-Response-Sign-Version: 3`）：共享白名单 + v3 会话请求缺头 / 验签失败
 * → fail-closed（40099，kind `response-signature`，不 refresh / 不重签 / 不清态 / 不重试）。
 * 没有 `enforce/off`、`off/prefer/required` 模式常量：响应签不可关闭、不可降级（v2 验签已删除）。
 */
export interface MiniAppResponseSignOptions {
  /** 单测注入；运行期缺省读握手缓存 aesKey + 当前 auth session 的 sessionKey。 */
  getCredentials?: () => ResponseSignCredentials | null
  /** R4：设备响应签 aesKey（kRespDevice）；缺省读握手缓存 aesKey。 */
  getDeviceKey?: () => string | null
  /** 单测注入时钟（epoch 窗口校验）；运行期缺省 `Date.now`。 */
  now?: () => number
}

export function createMiniAppResponseSign(
  options: MiniAppResponseSignOptions = {},
): ResponseSignPort {
  return createResponseSignVerifier({
    getCredentials:
      options.getCredentials ??
      (() => {
        const credentials = getCachedSigningCredentials()
        const sessionKey = getAuthSession()?.sessionKey ?? ''
        if (credentials === null || credentials.aesKey === '' || sessionKey === '') return null
        return { aesKey: credentials.aesKey, sessionKey }
      }),
    getDeviceKey:
      options.getDeviceKey ??
      (() => {
        const aesKey = getCachedSigningCredentials()?.aesKey ?? ''
        return aesKey === '' ? null : aesKey
      }),
    ...(options.now === undefined ? {} : { now: options.now }),
  })
}

import type { ResponseSignCredentials } from '@walnut/request/response-sign'
import type { ResponseSignPort } from '@walnut/request/types'
import { createResponseSignVerifier } from '@walnut/request/response-sign'
import { getAuthSession } from '@/api/auth-token'
import { getCachedSigningCredentials } from '@/api/sign-handshake'

/**
 * 小程序高价值响应签名校验端口（`X-Response-Sign`，Round7 task-54）。
 *
 * 凭据来自同一份握手材料：`getCachedSigningCredentials().aesKey`（内存）+ 当前会话 `sessionKey`
 * （加密落盘的 auth session）；白名单 / canonical / kResp 在 `@walnut/request/response-sign`。
 * 默认 `enforce`：白名单 + v2 dual-factor 请求缺头 / 验签失败 → fail-closed（40099，
 * kind `response-signature`）。回滚：`MINIAPP_RESPONSE_SIGN_MODE = 'off'` + 服务端
 * `RESPONSE_SIGN_ENABLED` 同步关闭。
 */
export const MINIAPP_RESPONSE_SIGN_MODE: 'enforce' | 'off' = 'enforce'

export interface MiniAppResponseSignOptions {
  /** 单测注入；运行期缺省读握手缓存 aesKey + 当前 auth session 的 sessionKey。 */
  getCredentials?: () => ResponseSignCredentials | null
  /** 单测注入时钟（epoch 窗口校验）；运行期缺省 `Date.now`。 */
  now?: () => number
}

export function createMiniAppResponseSign(
  options: MiniAppResponseSignOptions = {},
): ResponseSignPort {
  return createResponseSignVerifier({
    mode: MINIAPP_RESPONSE_SIGN_MODE,
    getCredentials:
      options.getCredentials ??
      (() => {
        const credentials = getCachedSigningCredentials()
        const sessionKey = getAuthSession()?.sessionKey ?? ''
        if (credentials === null || credentials.aesKey === '' || sessionKey === '') return null
        return { aesKey: credentials.aesKey, sessionKey }
      }),
    ...(options.now === undefined ? {} : { now: options.now }),
  })
}

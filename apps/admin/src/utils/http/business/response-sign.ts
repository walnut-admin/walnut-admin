import type { ResponseSignCredentials } from '@walnut/request/response-sign'
import type { ResponseSignPort } from '@walnut/request/types'
import { createResponseSignVerifier } from '@walnut/request/response-sign'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'

/**
 * admin / desktop 的高价值响应签名校验端口（`X-Response-Sign`，Round7 task-54）。
 *
 * - 凭据 = 当前内存 `aesKey` + sessionStorage `sessionKey`（与请求签名同一份材料，不落日志）；
 * - 白名单 / canonical / kResp 派生在 `@walnut/request/response-sign`（与服务端共用 contract 表）；
 * - 默认 `enforce`：白名单 + 本次为 v2 dual-factor 请求时缺头 / 验签失败 → fail-closed（40099，
 *   kind `response-signature`，不 refresh / 不重签 / 不清态 / 不自动重试）。
 * - 回滚：把 `ADMIN_RESPONSE_SIGN_MODE` 改 `'off'`，并同步关闭服务端 `RESPONSE_SIGN_ENABLED`。
 *   不允许只关服务端而客户端仍 enforce（会全量 fail-closed）；反之会静默不校验。
 */
export const ADMIN_RESPONSE_SIGN_MODE: 'enforce' | 'off' = 'enforce'

export interface AdminResponseSignOptions {
  /** 单测注入；运行期缺省读 `useAppStoreSecurity()` 的当前 aesKey + sessionKey。 */
  getCredentials?: () => ResponseSignCredentials | null
  /** 单测注入时钟（epoch 窗口校验）；运行期缺省 `Date.now`。 */
  now?: () => number
}

export function createAdminResponseSign(options: AdminResponseSignOptions = {}): ResponseSignPort {
  return createResponseSignVerifier({
    mode: ADMIN_RESPONSE_SIGN_MODE,
    getCredentials:
      options.getCredentials ??
      (() => {
        const security = useAppStoreSecurity()
        const aesKey = security.getSignAesSecretKey ?? ''
        const sessionKey = security.getSessionKey ?? ''
        if (aesKey === '' || sessionKey === '') return null
        return { aesKey, sessionKey }
      }),
    ...(options.now === undefined ? {} : { now: options.now }),
  })
}

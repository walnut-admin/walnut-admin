/**
 * SSE (Server-Sent Events) contract — OAuth login token delivery.
 */

import type { ValueOf } from 'easy-fns-ts'

/** SSE event names on the OAuth login token channel */
export const WalnutAdminSseEvents = {
  OAUTH_GITEE: 'token:gitee',
  OAUTH_GITHUB: 'token:github',
} as const

/** Type for SSE event values: 'token:gitee' | 'token:github' */
export type IWalnutAdminSseEvents = ValueOf<typeof WalnutAdminSseEvents>

/**
 * SSE client data envelope — server `IWalnutAdminSseClientData`.
 * `data` carries the event-specific payload (e.g. `IWalnutAdminSseOAuthPayload`).
 */
export interface IWalnutAdminSseClientData<T = any> {
  success: boolean
  message: string
  data: T
}

/**
 * OAuth login token payload — the `data` of a successful SSE message.
 * `event` names the provider channel (`WalnutAdminSseEvents`).
 */
export interface IWalnutAdminSseOAuthPayload {
  event: IWalnutAdminSseEvents
  accessToken: string
  sessionKey: string
  /**
   * OAuth 登录的 per-session 加密 key（与 `sessionKey` 用途分离，见 `AuthSuccessDTO`）。
   * 所有登录方式统一由服务端签发（OPAQUE 同样返回）；服务端可见，不是对服务端的 E2E 密钥；
   * 不参与签名，刷新 / MFA 不重发。
   */
  sessionExportKey?: string
}

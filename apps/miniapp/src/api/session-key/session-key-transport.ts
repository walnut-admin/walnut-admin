import type {
  SessionKeyChallengeRequest,
  SessionKeyChallengeResponse,
  SessionKeyRegisterRequest,
  SessionKeyRegisterResponse,
  SessionKeyRotateRequest,
  SessionKeyRotateResponse,
  SessionKeyStatus,
  SessionKeyTransportPort,
} from '@walnut/session-key-sdk'
import { AuthRoutes } from '@walnut/contract'

/**
 * 会话 P-256 公钥生命周期的 HTTP 传输适配（`SessionKeyTransportPort`）。
 *
 * 由组合根（`http/business/layer.ts`）注入同一 axios 实例的 `request`：
 * - `challenge` / `register` / `status` = SignFree（路由已进 `SIGN_FREE_URLS`，端点 `sign: 'none'`）；
 * - `rotate` / `revoke`（`DELETE /auth/session-key`）= 正常签名请求（adapter 用当前 active key 签，
 *   端点 `signRetry: 'none'` 防在 `/auth/session-key/*` 上递归自愈）；
 * - 返回值直接是 HTTP 解包后的 data（校验归 manager）；`revoke` 必须严格 `true`。
 */

export interface MiniAppSessionKeyHttpRequest {
  method: 'GET' | 'POST' | 'DELETE'
  url: string
  data?: unknown
}

export type MiniAppSessionKeyHttp = (config: MiniAppSessionKeyHttpRequest) => Promise<unknown>

export function createMiniAppSessionKeyTransport(
  request: MiniAppSessionKeyHttp,
): SessionKeyTransportPort {
  return {
    async challenge(input: SessionKeyChallengeRequest): Promise<SessionKeyChallengeResponse> {
      return (await request({
        method: 'POST',
        url: AuthRoutes.SESSION_KEY_CHALLENGE,
        data: {
          purpose: input.purpose,
          ...(input.previousKid === undefined || input.previousKid === ''
            ? {}
            : { previousKid: input.previousKid }),
        },
      })) as SessionKeyChallengeResponse
    },

    async register(input: SessionKeyRegisterRequest): Promise<SessionKeyRegisterResponse> {
      return (await request({
        method: 'POST',
        url: AuthRoutes.SESSION_KEY_REGISTER,
        data: {
          challengeId: input.challengeId,
          kid: input.kid,
          alg: input.alg,
          publicKey: input.publicKey,
          signature: input.signature,
        },
      })) as SessionKeyRegisterResponse
    },

    async rotate(input: SessionKeyRotateRequest): Promise<SessionKeyRotateResponse> {
      return (await request({
        method: 'POST',
        url: AuthRoutes.SESSION_KEY_ROTATE,
        data: {
          challengeId: input.challengeId,
          kid: input.kid,
          alg: input.alg,
          publicKey: input.publicKey,
          signature: input.signature,
          previousKid: input.previousKid,
          previousSignature: input.previousSignature,
        },
      })) as SessionKeyRotateResponse
    },

    async revoke(): Promise<boolean> {
      const response = await request({ method: 'DELETE', url: AuthRoutes.SESSION_KEY })
      return response === true
    },

    async status(): Promise<SessionKeyStatus> {
      return (await request({
        method: 'GET',
        url: AuthRoutes.SESSION_KEY_STATUS,
      })) as SessionKeyStatus
    },
  }
}

import type { RequestPolicy } from '@walnut/request/types'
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
 * 会话 P-256 公钥生命周期 HTTP 传输适配（`SessionKeyTransportPort`）：
 * challenge / register / status SignFree；rotate / revoke 用**基准 active key 预签** + `sign:'none'`
 * 发出（不经 manager signer → 不重入 rotate 的 sid 锁，V3R-02 死锁）；未预签 → 回退一般签名路径。
 * revoke 收窄 `endSession/retry/heal`（40127 交 manager 幂等）；端点级 signRetry none 归 overrides。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */

export interface MiniAppSessionKeyHttpRequest {
  method: 'GET' | 'POST' | 'DELETE'
  url: string
  data?: unknown
  headers?: Record<string, string>
  policy?: RequestPolicy
}

export type MiniAppSessionKeyHttp = (config: MiniAppSessionKeyHttpRequest) => Promise<unknown>

export interface MiniAppSessionKeyLifecycleInput {
  readonly method: 'POST' | 'DELETE'
  readonly path: string
  readonly payload?: Record<string, unknown>
}

export interface MiniAppSessionKeyLifecycleSigner {
  signLifecycle: (input: MiniAppSessionKeyLifecycleInput) => Promise<Record<string, string> | null>
}

export interface MiniAppSessionKeyTransportDeps {
  /** 生命周期预签（rotate / revoke）；缺省 → 旧的一般签名路径。 */
  readonly lifecycle?: MiniAppSessionKeyLifecycleSigner
}

/** SignFree 端点（challenge / register / status）：显式 sign none + 不 notify；auth 仍可刷新。 */
const SIGN_FREE_POLICY: RequestPolicy = { auth: 'auto', sign: 'none', notify: 'none' }
const ROTATE_POLICY: RequestPolicy = { auth: 'auto', notify: 'none' }
const ROTATE_PRESIGNED_POLICY: RequestPolicy = { ...ROTATE_POLICY, sign: 'none' }
/** 登出 / 清理链里的 revoke：禁止自动 refresh / 重放 / 终态（40127 交 manager 按幂等处理）。 */
const REVOKE_POLICY_BASE: RequestPolicy = {
  auth: 'auto',
  notify: 'none',
  endSession: 'none',
  retry: { refresh: 0, sessionKey: 0, resign: 0, signVersionFallback: 0 },
  heal: { refresh: false, sessionKey: false, resign: false, signVersionFallback: false },
}
const REVOKE_POLICY: RequestPolicy = { ...REVOKE_POLICY_BASE }
const REVOKE_PRESIGNED_POLICY: RequestPolicy = { ...REVOKE_POLICY_BASE, sign: 'none' }

export function createMiniAppSessionKeyTransport(
  request: MiniAppSessionKeyHttp,
  deps: MiniAppSessionKeyTransportDeps = {},
): SessionKeyTransportPort {
  const lifecycle = deps.lifecycle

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
        policy: { ...SIGN_FREE_POLICY },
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
        policy: { ...SIGN_FREE_POLICY },
      })) as SessionKeyRegisterResponse
    },

    async rotate(input: SessionKeyRotateRequest): Promise<SessionKeyRotateResponse> {
      const payload = {
        challengeId: input.challengeId,
        kid: input.kid,
        alg: input.alg,
        publicKey: input.publicKey,
        signature: input.signature,
        previousKid: input.previousKid,
        previousSignature: input.previousSignature,
      }
      const signed =
        lifecycle === undefined
          ? null
          : await lifecycle.signLifecycle({
              method: 'POST',
              path: AuthRoutes.SESSION_KEY_ROTATE,
              payload,
            })
      return (await request({
        method: 'POST',
        url: AuthRoutes.SESSION_KEY_ROTATE,
        data: payload,
        ...(signed === null ? {} : { headers: signed }),
        policy: signed === null ? { ...ROTATE_POLICY } : { ...ROTATE_PRESIGNED_POLICY },
      })) as SessionKeyRotateResponse
    },

    async revoke(): Promise<boolean> {
      const signed =
        lifecycle === undefined
          ? null
          : await lifecycle.signLifecycle({ method: 'DELETE', path: AuthRoutes.SESSION_KEY })
      const response = await request({
        method: 'DELETE',
        url: AuthRoutes.SESSION_KEY,
        ...(signed === null ? {} : { headers: signed }),
        policy: signed === null ? { ...REVOKE_POLICY } : { ...REVOKE_PRESIGNED_POLICY },
      })
      return response === true
    },

    async status(): Promise<SessionKeyStatus> {
      return (await request({
        method: 'GET',
        url: AuthRoutes.SESSION_KEY_STATUS,
        policy: { ...SIGN_FREE_POLICY },
      })) as SessionKeyStatus
    },
  }
}

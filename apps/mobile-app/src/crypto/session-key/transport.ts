import type { BusinessFetchRequestConfig } from '@walnut/request/fetch'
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
 * `@walnut/session-key-sdk` 的 mobile transport 适配（全部 HTTP 经 App 唯一请求入口）：
 * - challenge / register / status：SignFree（`sign:'none'`）+ `auth:'auto'`，避免登记↔签名循环；
 * - rotate / revoke：**基准 active key 预签**（`lifecycle.signLifecycle`）+ `sign:'none'` 发出 →
 *   不调用 manager signer，避免 `manager.rotate` 持 sid 锁时 signer 的 reconcile 重入同锁死锁；
 *   未注入 lifecycle / 无 active 记录时回退既有一般签名路径；
 * - revoke 额外收窄 `endSession/retry/heal`（登出链 best-effort；40127 由 manager 幂等处理）；
 * - 端点级 `signRetry:'none'`（`http/business/policy.ts`）防 session-key 端点递归自愈。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */

type MobileRequest = <T = unknown>(config: BusinessFetchRequestConfig) => Promise<T>

export interface MobileSessionKeyLifecycleInput {
  method: 'POST' | 'DELETE'
  path: string
  payload?: Record<string, unknown>
}

/** 生命周期请求预签（rotate / revoke）：读 store 基准 active 记录（忽略 rotation 候选）签 v3 头。 */
export interface MobileSessionKeyLifecycleSigner {
  signLifecycle: (input: MobileSessionKeyLifecycleInput) => Promise<Record<string, string> | null>
}

export interface MobileSessionKeyTransportDeps {
  request: MobileRequest
  /** 生命周期预签；缺省 → 旧的一般 signer 路径（单测 / 未接组合根）。 */
  lifecycle?: MobileSessionKeyLifecycleSigner
}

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

export function createMobileSessionKeyTransport(
  deps: MobileSessionKeyTransportDeps,
): SessionKeyTransportPort {
  const { request, lifecycle } = deps

  return {
    challenge: (input: SessionKeyChallengeRequest) =>
      request<SessionKeyChallengeResponse>({
        url: AuthRoutes.SESSION_KEY_CHALLENGE,
        method: 'POST',
        data: {
          purpose: input.purpose,
          ...(input.previousKid === undefined ? {} : { previousKid: input.previousKid }),
        },
        _walnut: { policy: { ...SIGN_FREE_POLICY } },
      }),

    register: (input: SessionKeyRegisterRequest) =>
      request<SessionKeyRegisterResponse>({
        url: AuthRoutes.SESSION_KEY_REGISTER,
        method: 'POST',
        data: {
          challengeId: input.challengeId,
          kid: input.kid,
          alg: input.alg,
          publicKey: input.publicKey,
          signature: input.signature,
        },
        _walnut: { policy: { ...SIGN_FREE_POLICY } },
      }),

    async rotate(input: SessionKeyRotateRequest) {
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
      return await request<SessionKeyRotateResponse>({
        url: AuthRoutes.SESSION_KEY_ROTATE,
        method: 'POST',
        data: payload,
        ...(signed === null ? {} : { headers: signed }),
        _walnut: {
          policy: signed === null ? { ...ROTATE_POLICY } : { ...ROTATE_PRESIGNED_POLICY },
        },
      })
    },

    async revoke() {
      const signed =
        lifecycle === undefined
          ? null
          : await lifecycle.signLifecycle({ method: 'DELETE', path: AuthRoutes.SESSION_KEY })
      const result = await request<unknown>({
        url: AuthRoutes.SESSION_KEY,
        method: 'DELETE',
        ...(signed === null ? {} : { headers: signed }),
        _walnut: {
          policy: signed === null ? { ...REVOKE_POLICY } : { ...REVOKE_PRESIGNED_POLICY },
        },
      })
      return result === true
    },

    status: () =>
      request<SessionKeyStatus>({
        url: AuthRoutes.SESSION_KEY_STATUS,
        method: 'GET',
        _walnut: { policy: { ...SIGN_FREE_POLICY } },
      }),
  }
}

import type { ApiPath } from '@walnut/api-types'
import type {
  SessionKeyChallengeRequest,
  SessionKeyChallengeResponse,
  SessionKeyRegisterRequest,
  SessionKeyRegisterResponse,
  SessionKeyRotateRequest,
  SessionKeyRotateResponse,
  SessionKeyStatus,
} from '@walnut/session-key-sdk'
import { AuthRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * Sign v3 会话 P-256 密钥生命周期 API（ADR 0055 / server `AuthSessionKeyController`）。
 *
 * challenge / register / status 为 SignFree（仍需 AT + 设备绑定）；rotate / revoke 是正常签名请求
 *（端点 signRetry:'none' 防递归）。40125–40129 原样抛给 SDK / code-policy；本层不做重试 / 降级。
 */

/**
 * 预签名生命周期请求（rotate / challenge(rotate) / revoke）：headers 已由组合根用**基准 active
 * key** 签好 v3；`sign:'none'` 让请求层不再调用 manager signer（避免 rotate 持锁期间 signer 的
 * reconcile 重入同一把 sid 锁 → 死锁）。40125/40126/40129 仍按端点 `signRetry:'none'` 落入错误，
 * 由 SDK manager 回滚 / 抛错；不在这里重放。
 */
export function sessionKeyChallengeAPI(
  input: SessionKeyChallengeRequest,
  signedHeaders?: Record<string, string>,
) {
  return getAppAxios().post<SessionKeyChallengeResponse>({
    url: AuthRoutes.SESSION_KEY_CHALLENGE satisfies ApiPath,
    data: input,
    ...(signedHeaders === undefined
      ? {}
      : { headers: signedHeaders, _walnut: { policy: { sign: 'none' as const } } }),
  })
}

export function sessionKeyRegisterAPI(input: SessionKeyRegisterRequest) {
  return getAppAxios().post<SessionKeyRegisterResponse>({
    url: AuthRoutes.SESSION_KEY_REGISTER satisfies ApiPath,
    data: input,
  })
}

export function sessionKeyRotateAPI(
  input: SessionKeyRotateRequest,
  signedHeaders?: Record<string, string>,
) {
  return getAppAxios().post<SessionKeyRotateResponse>({
    url: AuthRoutes.SESSION_KEY_ROTATE satisfies ApiPath,
    data: input,
    ...(signedHeaders === undefined
      ? {}
      : { headers: signedHeaders, _walnut: { policy: { sign: 'none' as const } } }),
  })
}

export function sessionKeyRevokeAPI(signedHeaders?: Record<string, string>) {
  // 登出 / 清理链里也会调用：禁止任何自动 refresh / 重放 / 终态（40127 由调用方按幂等 / 忽略处理），
  // 避免嵌套的 `endSession → clearSession → Signout(false)` 与正在进行的 Signout 单飞互等。
  return getAppAxios().delete<boolean>({
    url: AuthRoutes.SESSION_KEY satisfies ApiPath,
    ...(signedHeaders === undefined ? {} : { headers: signedHeaders }),
    _walnut: {
      policy: {
        ...(signedHeaders === undefined ? {} : { sign: 'none' as const }),
        retry: { refresh: 0, sessionKey: 0, resign: 0, signVersionFallback: 0 },
        heal: { refresh: false, sessionKey: false, resign: false, signVersionFallback: false },
        endSession: 'none',
        notify: 'none',
      },
    },
  })
}

export function sessionKeyStatusAPI(options: { quiet?: boolean } = {}) {
  return getAppAxios().get<SessionKeyStatus>({
    url: AuthRoutes.SESSION_KEY_STATUS satisfies ApiPath,
    // V3R-06：40112 回退前的 status 探针（旧服务端没有该路由 → 404）不应弹全局错误 toast。
    ...(options.quiet === true ? { _walnut: { policy: { notify: 'none' as const } } } : {}),
  })
}

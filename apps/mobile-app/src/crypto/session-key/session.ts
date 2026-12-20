import type { BusinessFetchRequestConfig } from '@walnut/request/fetch'
import type { SignerInput } from '@walnut/request/types'
import type {
  SessionKeyManager,
  SessionKeyRotateResult,
  SessionKeySigner,
  StoredSessionKey,
} from '@walnut/session-key-sdk'
import type {
  MobileSessionKeyBackend,
  MobileSessionKeyBackendOptions,
  MobileSessionKeyCryptoMode,
  MobileSessionKeyStoreKind,
} from './backend'
import type { SessionStore } from '@/session/session'
import { WalnutAdminConstAppResponseCode as Code, SIGN_V3_SID_PATTERN } from '@walnut/contract'
import { isSessionKeyError } from '@walnut/session-key-sdk/errors'
import { MOBILE_APP_SIGN_UA } from '@/http/clientType'
import { decodeAccessTokenPayload } from '@/session/jwt'
import { createMobileSessionKeyBackend, mobileSecureRandomBytes } from './backend'
import { createMobileSessionKeyTransport } from './transport'

/**
 * mobile-app Sign v3 会话 P-256 编排（ADR 0055）：`ensureAfterLogin`（fresh 登记；失败 / 非 fresh 重登）、
 * `heal`（40125）、`fallbackToV2`（40129 / v3 40112 旧服务端）、`sign`（有 active key 产 v3 头，否则
 * null → 既有 v2 / sign-free）、`revokeForLogout`（登出 best-effort revoke + 清本地）、`rotate`。
 * 生命周期（rotate / revoke）用**基准 active key 预签 + `sign:'none'`**，不调 manager signer →
 * 避免 rotate 持 sid 锁时 reconcile 重入死锁。`store.subscribe` 按旧 sid 清理（不误清新登录 key）。
 * 真实 P-256 后端（WebCrypto+IDB / pure-js+Keystore）由 `backend.ts` 选择，本文件不触碰私钥材料。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */

export type MobileSignVersionPreference = 'auto' | 2 | 3

export interface MobileSessionKeySessionOptions {
  store: SessionStore
  /** 已归一的请求函数（与业务共用同一 fetch 客户端 / 策略 / 头）。 */
  request: <T = unknown>(config: BusinessFetchRequestConfig) => Promise<T>
  now?: () => number
  /** 测试注入 v3 nonce（32 hex）；缺省 CSPRNG 16B。 */
  nonce?: () => string
  /** 默认 auto；2 = 强制 v2（不登记 / 不签 v3）；3 = 强制 v3（不自动回退）。 */
  preference?: MobileSignVersionPreference
  /** 单测注入已创建的后端（含真实 P-256 provider + store）。 */
  backend?: MobileSessionKeyBackend
  backendOptions?: MobileSessionKeyBackendOptions
  /** 终态失败（key-lost / revoked / register-rejected / 登录时任何登记失败）→ 清会话回登录。 */
  onTerminalFailure?: () => Promise<void> | void
}

export interface MobileSessionKeyDiagnose {
  preference: MobileSignVersionPreference
  mode: MobileSessionKeyCryptoMode | null
  storeKind: MobileSessionKeyStoreKind | null
  sid: string | null
  activeKid: string | null
  v2Fallback: boolean
  error: string | null
}

export interface MobileSessionKeySession {
  /** 登录 / MFA 完成后调用（fresh-login 登记；失败清会话并抛出）。幂等 / 单飞。 */
  ensureAfterLogin: () => Promise<void>
  /** 请求层 40125 `sessionKeyHeal.ensure()`。 */
  heal: () => Promise<void>
  /** 请求层 40129 / v3 40112 `signVersionFallback.fallbackToV2(context)`。 */
  fallbackToV2: (context?: { code?: number; meta?: Record<string, unknown> }) => Promise<boolean>
  /** 已登录签名请求：v3 头；无 active key / auto 回退 / 未登录 → null（走既有 v2 signer）。 */
  sign: (input: SignerInput) => Promise<Record<string, string> | null>
  /** 登出：best-effort 服务端 revoke 当前 key + 本地清空（永不抛出）。 */
  revokeForLogout: () => Promise<void>
  /** 手动轮换当前会话 key（manager.rotate；暂未接 UI）。失败原样抛出（SDK 已分类）。 */
  rotate: () => Promise<SessionKeyRotateResult>
  /** 本地清理当前会话 key（不发 HTTP）；一般由会话清空订阅 / 登出链路调用。 */
  clearCurrent: () => Promise<void>
  /** 无秘密诊断（模式 / sid / kid / 回退态）；装配根日志 / 单测用。 */
  diagnose: () => Promise<MobileSessionKeyDiagnose>
  /** 取消会话订阅（单测 / client 释放）。 */
  dispose: () => void
}

function readSid(store: SessionStore): string | null {
  const session = store.getSession()
  if (session === null || session.accessToken === '') return null
  const payload = decodeAccessTokenPayload(session.accessToken)
  const sid = payload?.sid
  return typeof sid === 'string' && SIGN_V3_SID_PATTERN.test(sid) ? sid : null
}

/** 只有这些 SDK 失败是「丢钥 / 被撤销 / 登记被拒」→ 必须重登。 */
function isTerminalKeyFailure(error: unknown): boolean {
  if (!isSessionKeyError(error)) return false
  return (
    error.code === 'register-rejected' ||
    error.code === 'key-lost' ||
    error.code === 'session-revoked' ||
    error.code === 'session-invalid'
  )
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}

/** 16B CSPRNG → 32 位小写 hex（生命周期预签 nonce；fail-closed）。 */
function randomNonceHex(): string {
  let out = ''
  for (const byte of mobileSecureRandomBytes(16)) out += byte.toString(16).padStart(2, '0')
  return out
}

export function createMobileSessionKeySession(
  options: MobileSessionKeySessionOptions,
): MobileSessionKeySession {
  const { store, request } = options
  const preference = options.preference ?? 'auto'
  const now = options.now

  let backendPromise: Promise<MobileSessionKeyBackend> | null = null
  let managerPromise: Promise<SessionKeyManager> | null = null
  let signer: SessionKeySigner | null = null
  let loginEnsureInFlight: Promise<void> | null = null
  let v2FallbackSid: string | null = null
  let disposed = false
  let observedSid: string | null = readSid(store)

  function getBackend(): Promise<MobileSessionKeyBackend> {
    if (backendPromise === null) {
      const created =
        options.backend === undefined
          ? createMobileSessionKeyBackend(options.backendOptions ?? {})
          : Promise.resolve(options.backend)
      backendPromise = created.catch((error: unknown) => {
        backendPromise = null
        throw error
      })
    }
    return backendPromise
  }

  /**
   * 生命周期请求（rotate / revoke）预签：读 store 里**基准 active 记录**（外层 kid/material，忽略
   * rotation 候选）→ `prepareSignV3Request` + crypto 签 → v3 头，请求层以 `sign:'none'` 发出。
   * 不能经 manager signer：`manager.rotate` 持 sid 串行锁时，`signRequest` 见到 rotation 候选会
   * `withSidLock(reconcile)` 重入同一把非可重入锁 → 死锁（V3R-02）。失败 / 无 active → null。
   */
  async function signLifecycleRequest(input: {
    method: 'POST' | 'DELETE'
    path: string
    payload?: Record<string, unknown>
  }): Promise<Record<string, string> | null> {
    const sid = readSid(store)
    if (sid === null) return null
    let backend: MobileSessionKeyBackend
    try {
      backend = await getBackend()
    } catch {
      return null
    }
    let record: StoredSessionKey | null
    try {
      record = await backend.store.load(sid)
    } catch {
      return null
    }
    if (record === null || (record.state ?? 'active') !== 'active') return null
    if (typeof record.kid !== 'string' || record.kid === '') return null
    if (record.material === null || record.material === undefined) return null
    try {
      const { prepareSignV3Request, buildSignV3RequestHeaders } =
        await import('@walnut/sign-sdk/protocol')
      const headers: Record<string, string> =
        input.payload === undefined ? {} : { 'Content-Type': 'application/json' }
      const prepared = prepareSignV3Request(
        {
          method: input.method,
          path: input.path,
          wireBody: input.payload === undefined ? null : JSON.stringify(input.payload),
          headers,
        },
        {
          timestamp: now === undefined ? Date.now() : now(),
          nonce: randomNonceHex(),
          kid: record.kid,
          sid,
        },
        MOBILE_APP_SIGN_UA,
      )
      const signature = await backend.crypto.sign(record.material, prepared.raw)
      if (typeof signature !== 'string') return null
      return { ...buildSignV3RequestHeaders(prepared, signature) }
    } catch {
      return null
    }
  }

  function getManager(): Promise<SessionKeyManager> {
    if (managerPromise === null) {
      // 动态 import：SDK 主入口（manager / protocol / record）只进懒加载 chunk，不膨胀首屏 main。
      const created = getBackend().then(async (backend) => {
        const { createSessionKeyManager } = await import('@walnut/session-key-sdk')
        return createSessionKeyManager({
          crypto: backend.crypto,
          store: backend.store,
          transport: createMobileSessionKeyTransport({
            request,
            lifecycle: { signLifecycle: signLifecycleRequest },
          }),
          ...(now === undefined ? {} : { now }),
          ...(options.nonce === undefined ? {} : { nonce: options.nonce }),
          randomBytes: mobileSecureRandomBytes,
        })
      })
      managerPromise = created.catch((error: unknown) => {
        managerPromise = null
        throw error
      })
    }
    return managerPromise
  }

  function getSigner(manager: SessionKeyManager): SessionKeySigner {
    if (signer === null) {
      signer = manager.createSigner({
        getSid: () => readSid(store),
        ua: MOBILE_APP_SIGN_UA,
        ...(now === undefined ? {} : { now }),
        ...(options.nonce === undefined ? {} : { nonce: options.nonce }),
      })
    }
    return signer
  }

  /** 终态失败 → 让组合根清会话（SDK 层无 auth 依赖）；无回调时退回本地清 auth 会话。 */
  async function handleTerminalFailure(): Promise<void> {
    if (store.getSession() === null) return
    if (options.onTerminalFailure !== undefined) {
      try {
        await options.onTerminalFailure()
        return
      } catch {
        // 回调失败也必须在本地清掉，避免停在「有会话但 key 已不可用」的半死态。
      }
    }
    try {
      store.clearSession()
      await store.flush?.()
    } catch {
      // best-effort：原始 key 错误仍会抛给调用方。
    }
  }

  async function clearLocalQuietly(sid: string): Promise<void> {
    try {
      const manager = await getManager()
      await manager.clear(sid)
    } catch {
      // 本地清理失败不阻塞会话切换 / 登出；下次登录 ensure 会按服务端状态拒绝并要求重登。
    }
  }

  /* ----------------------------- 生命周期订阅 ----------------------------- */

  const unsubscribe = store.subscribe(() => {
    const sid = readSid(store)
    if (sid === observedSid) return
    const previous = observedSid
    observedSid = sid
    v2FallbackSid = null
    if (previous !== null) {
      // 迟到清理按「旧 sid」精确匹配，绝不误清刚刚登录的新会话 key（manager.clear 按 sid）。
      void clearLocalQuietly(previous)
    }
  })

  /* ------------------------------- 登录登记 ------------------------------- */

  async function runEnsureAfterLogin(): Promise<void> {
    const sid = readSid(store)
    if (sid === null || preference === 2) return
    if (v2FallbackSid === sid) return

    let manager: SessionKeyManager
    try {
      manager = await getManager()
    } catch (error) {
      // 后端选择失败（无 CSPRNG / 无可用 provider / 无 IDB 且纯 JS 也失败）：无法登记 → 重登。
      await handleTerminalFailure()
      throw error
    }

    try {
      // 换会话清理：只保留本次登录 sid 的 key，旧账号 / 旧会话记录全部清掉。
      await manager.clearAllExcept(sid)
      await manager.ensureRegistered(sid)
    } catch (error) {
      if (isSessionKeyError(error) && error.code === 'sign-version-unsupported') {
        if (preference === 'auto') {
          // 服务端 SIGN_V3_MODE=off：不登记，继续用 v2 完成登录（pending 候选清掉）。
          v2FallbackSid = sid
          await clearLocalQuietly(sid)
          return
        }
        await handleTerminalFailure()
        throw error
      }
      // fresh-login 登记失败（register_not_fresh / already_registered / challenge 重试耗尽 /
      // 网络 / store）：这次登录无法建立 v3 会话 → 清掉 fresh 会话要求重新登录。
      await handleTerminalFailure()
      throw error
    }
  }

  function ensureAfterLogin(): Promise<void> {
    if (loginEnsureInFlight !== null) return loginEnsureInFlight
    const run = runEnsureAfterLogin().finally(() => {
      if (loginEnsureInFlight === run) loginEnsureInFlight = null
    })
    loginEnsureInFlight = run
    return run
  }

  /* ----------------------------- 40125 / 40129 ---------------------------- */

  async function heal(): Promise<void> {
    const sid = readSid(store)
    if (sid === null) {
      throw new Error('[mobile-app] session is unavailable for session-key registration')
    }
    if (preference === 2) {
      throw new Error('[mobile-app] sign v3 heal is disabled by preference=2')
    }
    const manager = await getManager()
    try {
      await manager.ensureRegistered(sid)
      // 40125 说明服务端此刻要求 / 接受 v3：解除之前的 auto 回退标记，重放才会重新签 v3。
      if (v2FallbackSid === sid) v2FallbackSid = null
    } catch (error) {
      if (isSessionKeyError(error) && error.code === 'sign-version-unsupported') {
        if (preference === 'auto') {
          // 40125 后服务端又报 v3 不可用：标 v2 回退并清 pending；请求层重放会走 v2。
          v2FallbackSid = sid
          await clearLocalQuietly(sid)
          return
        }
        await handleTerminalFailure()
        throw error
      }
      if (isTerminalKeyFailure(error)) {
        await handleTerminalFailure()
      }
      throw error
    }
  }

  /**
   * 40129 / v3 40112 的 `signVersionFallback` 端口（仅 auto）：40129 要求 status 明确非 required /
   * 接受 2 / off / recommended=2（probe 失败 → false）；40112（V3R-06 旧服务端）先试 status，
   * **探针失败（无 status 路由 404 / 40112 / 网络）也允许粘性切 v2**，required / 不接受 2 → false。
   * status 是 SignFree，不递归；不失效 / 不清任何材料。
   */
  async function fallbackToV2(
    context: { code?: number; meta?: Record<string, unknown> } = {},
  ): Promise<boolean> {
    if (preference !== 'auto') return false
    const sid = readSid(store)
    if (sid === null) return false
    const unsupported40112 = context.code === Code.UNAUTHORIZED_INVALID_SIGNATURE
    try {
      const manager = await getManager()
      const status = await manager.status(sid)
      const versions = status.signVersions
      if (versions.required || versions.mode === 'required') return false
      if (!Array.isArray(versions.accepted) || !versions.accepted.includes(2)) return false
      if (unsupported40112) {
        // 新服务端也会 40112（签名错 / 时钟等）：只要仍接受 v2 且非 required，auto 允许切一次。
        v2FallbackSid = sid
        return true
      }
      const acceptsV3 = versions.accepted.includes(3)
      if (versions.mode === 'off' || versions.recommended === 2 || !acceptsV3) {
        v2FallbackSid = sid
        return true
      }
      return false
    } catch {
      if (unsupported40112) {
        // 旧服务端（无 `/auth/session-key/status`）：40112 来源直接粘性切 v2；40129 仍要求确认。
        v2FallbackSid = sid
        return true
      }
      return false
    }
  }

  /* ------------------------------- v3 签名 ------------------------------- */

  function toSignInput(input: SignerInput) {
    return {
      method: input.method,
      path: input.path,
      ...(input.query === undefined ? {} : { query: input.query }),
      ...(input.wireBody === undefined
        ? input.body === undefined
          ? {}
          : { body: input.body }
        : { wireBody: input.wireBody }),
      headers: input.headers,
    }
  }

  async function sign(input: SignerInput): Promise<Record<string, string> | null> {
    if (preference === 2) return null
    const sid = readSid(store)
    if (sid === null || v2FallbackSid === sid) return null

    let manager: SessionKeyManager
    try {
      manager = await getManager()
    } catch {
      // 后端不可用：不假装 v3 已就绪，退回 v2（required 下服务端 40125 → heal 报错）。
      return null
    }

    let activeKid: string | null
    try {
      activeKid = await manager.getActiveKid(sid)
    } catch (error) {
      if (isSessionKeyError(error) && error.code === 'key-lost') {
        await handleTerminalFailure()
        throw new Error('[mobile-app] session P-256 key is corrupted; please sign in again')
      }
      return null
    }
    if (activeKid === null) {
      if (preference === 3) {
        throw new Error('[mobile-app] sign v3 is required but no active session key is registered')
      }
      return null
    }

    try {
      const headers = await getSigner(manager).sign(toSignInput(input))
      return headers as unknown as Record<string, string>
    } catch (error) {
      if (isSessionKeyError(error)) {
        if (
          error.code === 'key-lost' ||
          error.code === 'session-revoked' ||
          error.code === 'session-invalid'
        ) {
          await handleTerminalFailure()
          throw new Error('[mobile-app] session P-256 key is invalid; please sign in again')
        }
        if (
          error.code === 'no-key' ||
          error.code === 'crypto-unavailable' ||
          error.code === 'random-unavailable' ||
          error.code === 'store-unavailable'
        ) {
          // 不静默假装签成功：退回既有 v2 signer，由服务端 40125 / 40129 决定重登记或回退。
          return null
        }
      }
      throw error
    }
  }

  /* ------------------------------- 清理 ------------------------------- */

  async function revokeForLogout(): Promise<void> {
    const sid = readSid(store)
    try {
      if (sid !== null && preference !== 2) {
        const manager = await getManager()
        let active = false
        try {
          active = (await manager.getActiveKid(sid)) !== null
        } catch {
          active = false
        }
        if (active) {
          try {
            // 已签名 DELETE /auth/session-key：40127（已 revoked）按幂等成功；网络 / 其它失败不阻塞登出。
            await manager.revoke(sid)
          } catch {
            // best-effort：本地会话照常清理（清 key 由下面 clearAllExcept 兜底）。
          }
        }
      }
    } catch {
      // 后端无法创建（例如 crypto 不可用）：仍继续清本地。
    }
    try {
      const manager = await getManager()
      await manager.clearAllExcept(null)
    } catch {
      // ignore
    }
    v2FallbackSid = null
  }

  async function clearCurrent(): Promise<void> {
    const sid = readSid(store) ?? observedSid
    try {
      const manager = await getManager()
      if (sid !== null) await manager.clear(sid)
    } catch {
      // ignore
    }
    v2FallbackSid = null
  }

  /**
   * 手动轮换（`manager.rotate`；暂未接 UI）。transport 用基准 active key 预签 + `sign:'none'` 解
   * 同源 signer 死锁。40127 `rotation_in_progress` → SDK `rotation-in-progress`（retryable）：
   * **不清会话**、旧 active 不变（SDK 已回滚候选），宽限后可再 rotate；其它 40127 走请求层 terminal。
   */
  async function rotate(): Promise<SessionKeyRotateResult> {
    const sid = readSid(store)
    if (sid === null) {
      throw new Error('[mobile-app] session is unavailable for session-key rotation')
    }
    if (preference === 2) {
      throw new Error('[mobile-app] sign v3 rotation is disabled by preference=2')
    }
    const manager = await getManager()
    try {
      const result = await manager.rotate(sid)
      if (v2FallbackSid === sid) v2FallbackSid = null
      return result
    } catch (error) {
      if (isSessionKeyError(error) && error.code === 'key-lost') {
        await handleTerminalFailure()
      }
      throw error
    }
  }

  async function diagnose(): Promise<MobileSessionKeyDiagnose> {
    const sid = readSid(store)
    const base: MobileSessionKeyDiagnose = {
      preference,
      mode: null,
      storeKind: null,
      sid,
      activeKid: null,
      v2Fallback: sid !== null && v2FallbackSid === sid,
      error: null,
    }
    try {
      const backend = await getBackend()
      base.mode = backend.mode
      base.storeKind = backend.storeKind
      if (sid !== null) {
        base.activeKid = await (await getManager()).getActiveKid(sid)
      }
    } catch (error) {
      base.error = messageOf(error)
    }
    return base
  }

  return {
    ensureAfterLogin,
    heal,
    fallbackToV2,
    sign,
    revokeForLogout,
    rotate,
    clearCurrent,
    diagnose,
    dispose: () => {
      if (disposed) return
      disposed = true
      unsubscribe()
    },
  }
}

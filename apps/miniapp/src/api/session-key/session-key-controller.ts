import type {
  SessionKeyLoggerPort,
  SessionKeyManager,
  SessionKeyP256Provider,
  SessionKeyRevokeResult,
  SessionKeyRotateResult,
  SessionKeySignedHeaders,
  SessionKeySignInput,
  SessionKeyStatus,
  SessionKeyStorePort,
  SessionKeyTelemetryPort,
  SessionKeyTransportPort,
  StoredSessionKey,
} from '@walnut/session-key-sdk'
import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import {
  createSessionKeyManager,
  isSessionKeyError,
  SessionKeyError,
} from '@walnut/session-key-sdk'
import {
  buildSignV3RequestHeaders,
  isSignV3Nonce,
  isSignV3Signature,
  prepareSignV3Request,
} from '@walnut/sign-sdk/protocol'
import { MINIAPP_SIGN_UA } from '@walnut/sign-sdk/sign-raw'

/**
 * 小程序会话 P-256 组合根控制器（依赖注入，无 wx / HTTP 全局）：
 * 登录 / MFA 后 `ensureRegistered(sid)`（auto：status.recommended=3 才登记；off/observe 保持 v2）；
 * 40125 heal；40129 仅 auto 回退；40127 / 非 fresh / 丢钥 → 清 key + 重登；会话清除按旧 sid 清 key；
 * 版本选择：未记录时调用方按「本地有 active key 就 v3，否则 v2」。私钥 / challenge / 签名不打印。
 */

export type MiniAppSessionKeyVersion = 2 | 3

export type SessionKeyLoginOutcome =
  | { status: 'active'; sid: string; kid: string; reused: boolean; registered: boolean }
  | { status: 'v2'; sid: string; reason: string }
  | { status: 'relogin-required'; sid: string; reason: string }
  | { status: 'no-session' }

export interface MiniAppSessionKeyReloginInput {
  readonly sid: string
  readonly reason: string
}

export interface MiniAppSignVersionFallbackContext {
  readonly code?: number
  readonly meta?: Record<string, unknown>
}

export interface MiniAppSessionKeyLifecycleInput {
  readonly method: 'POST' | 'DELETE'
  readonly path: string
  readonly payload?: Record<string, unknown>
}

export interface MiniAppSessionKeyControllerDeps {
  /** 注入 P-256 provider（miniapp 运行期 = pure-JS noble；单测用真实纯 JS provider）。 */
  provider: SessionKeyP256Provider
  store: SessionKeyStorePort
  transport: SessionKeyTransportPort
  /** 当前会话 sid（无会话 / 未登录 → null）。同步读取。 */
  getSid: () => string | null
  now?: () => number
  nonce?: () => string
  randomBytes?: (length: number) => Uint8Array
  challengeRetries?: number
  telemetry?: SessionKeyTelemetryPort
  logger?: SessionKeyLoggerPort
  /**
   * 需要重新登录时的收口（清 auth 会话 / 回登录页 / 事件）。缺省只清本地 key（测试可注入 spy）。
   * 不抛：失败不影响已完成的本地清收。
   */
  onReloginRequired?: (input: MiniAppSessionKeyReloginInput) => void | Promise<void>
}

export interface MiniAppSessionKeyController {
  readonly manager: SessionKeyManager
  /** 登录 / MFA 完成后调用；永不抛（结果用 status 判别）。 */
  ensureAfterLogin: () => Promise<SessionKeyLoginOutcome>
  /**
   * 等待在途的登录 ensure（若有）。供请求 signer 在「刚登录、本地 key 尚未落盘」的窗口里等待
   * 登记结果再决定 v3 / v2（避免 `session:login` 触发的首个业务请求抢跑成 v2）。
   */
  waitForPendingLoginEnsure: () => Promise<void>
  /** 40125：幂等 ensure；成功后可重放 v3；失败抛 SessionKeyError（runtime 落 40125 错误）。 */
  heal: () => Promise<void>
  /**
   * 40129 / v3 40112（旧服务端）：auto 下切 v2 并返回 true 可重放一次。40112 时 status 探针失败
   * （旧服务端无 status 路由）也粘性切 v2；required / 不接受 v2 → false（不降级）。40129 仍需
   * status 明确确认（recommended=2 / mode=off / accepted 不含 3）才切。
   */
  fallbackToV2: (context?: MiniAppSignVersionFallbackContext) => Promise<boolean>
  /** 当前 sid 的版本选择（未记录 → undefined，调用方按「有 active key 就 v3」）。 */
  resolveSignVersion: (sid: string) => MiniAppSessionKeyVersion | undefined
  /** 本地 active kid（损坏 → key-lost；无 / pending → null）。 */
  getActiveKid: (sid: string) => Promise<string | null>
  /** 用本地 active P-256 key 产 v3 头（不重试；40126 重新签名由请求层触发）。 */
  signRequest: (sid: string, input: SessionKeySignInput) => Promise<SessionKeySignedHeaders>
  /**
   * 显式撤销当前会话 key（安全事件 / 主动清钥）：`DELETE /auth/session-key`（正常签名请求）→
   * 服务端标 revoked + 清本地 + 同实例 tombstone；40127 按幂等成功。成功后需重登（调用方清会话）。
   */
  revoke: () => Promise<SessionKeyRevokeResult>
  /** 主动轮换（`manager.rotate`）：成功记 v3；`key-lost` 才重登；`rotation-in-progress` 等不终态。 */
  rotate: () => Promise<SessionKeyRotateResult>
  /**
   * 生命周期请求（rotate / revoke）预签：读 store **基准 active 记录**（忽略 rotation 候选）→
   * `prepareSignV3Request` + provider 签 → v3 头（请求层 `sign:'none'` 发出）。不经 manager signer，
   * 避免 `manager.rotate` 持 sid 锁时 signer 的 reconcile 重入同锁死锁（V3R-02）。失败 → null。
   */
  signLifecycleRequest: (
    input: MiniAppSessionKeyLifecycleInput,
  ) => Promise<Record<string, string> | null>
  /** 会话清除（登出 / 换会话 / 40127 终态）→ 按旧 sid 清单地 key；串行，不让新登录被误清。 */
  enqueueSessionCleared: (sid: string | null) => void
  /** 等已入队的本地清理完成（登录 ensure 前 / 测试）。 */
  flushPendingClear: () => Promise<void>
  /** 丢钥 / 记录损坏 / 被撤销 → 清本地 + 交给会话层重登。 */
  terminateForRelogin: (sid: string, reason: string) => Promise<void>
}

export function createMiniAppSessionKeyController(
  deps: MiniAppSessionKeyControllerDeps,
): MiniAppSessionKeyController {
  const manager = createSessionKeyManager({
    provider: deps.provider,
    store: deps.store,
    transport: deps.transport,
    ...(deps.now === undefined ? {} : { now: deps.now }),
    ...(deps.nonce === undefined ? {} : { nonce: deps.nonce }),
    ...(deps.randomBytes === undefined ? {} : { randomBytes: deps.randomBytes }),
    ...(deps.challengeRetries === undefined ? {} : { challengeRetries: deps.challengeRetries }),
    ...(deps.telemetry === undefined ? {} : { telemetry: deps.telemetry }),
    ...(deps.logger === undefined ? {} : { logger: deps.logger }),
  })

  /** sid → 已决定的请求签名版本（active 3 / 回退 2）。未记录 = 冷启动按本地 active key 判。 */
  const versions = new Map<string, MiniAppSessionKeyVersion>()
  let pendingClear: Promise<void> = Promise.resolve()
  let loginEnsure: { sid: string; promise: Promise<SessionKeyLoginOutcome> } | null = null

  function setVersion(sid: string, version: MiniAppSessionKeyVersion): void {
    versions.set(sid, version)
  }

  async function runClear(sid: string | null): Promise<void> {
    try {
      if (sid === null) {
        versions.clear()
        await manager.clearAll()
      } else {
        versions.delete(sid)
        await manager.clear(sid)
      }
    } catch {
      // 清理 best-effort：最需要清态时不能反过来阻断登出 / 换会话。
    }
  }

  function enqueueSessionCleared(sid: string | null): void {
    const next = pendingClear.then(
      () => runClear(sid),
      () => runClear(sid),
    )
    pendingClear = next
  }

  async function flushPendingClear(): Promise<void> {
    await pendingClear
  }

  async function terminateForRelogin(sid: string, reason: string): Promise<void> {
    versions.delete(sid)
    try {
      await manager.clear(sid)
    } catch {
      // 本地清不掉（例如存储坏）也要让会话层重登；重登后旧记录不再被引用。
    }
    try {
      await deps.onReloginRequired?.({ sid, reason })
    } catch {
      // 重登收口失败不改变结果（调用方按 relogin-required 处理）。
    }
  }

  async function isV3Required(sid: string): Promise<boolean> {
    try {
      const status: SessionKeyStatus = await manager.status(sid)
      return status.signVersions.required === true
    } catch {
      // 读不到能力：乐观按非 required 处理（v2 仍可能被服务端 40125 拒，由请求层 heal）。
      return false
    }
  }

  async function handleEnsureFailure(sid: string, error: unknown): Promise<SessionKeyLoginOutcome> {
    const mapped = isSessionKeyError(error) ? error : null
    const code = mapped?.code
    const reason = mapped?.reason ?? code ?? 'ensure-failed'

    if (code === 'sign-version-unsupported' || mapped?.serverCode === 40129) {
      setVersion(sid, 2)
      return { status: 'v2', sid, reason: reason === 'ensure-failed' ? 'v3-disabled' : reason }
    }

    // 轮换在途（SDK 专用 code `rotation-in-progress`，可重试）：共享 policy 亦为 business（不清
    // 会话）；ensure 中遇到时不泛化为 40127 终态（V3R-02 同步 review）。其它 rotate 40127
    //（rotate-rejected 终态 / old-key mismatch）仍按终态。
    if (code === 'rotation-in-progress' || reason === 'rotation_in_progress') {
      setVersion(sid, 2)
      return { status: 'v2', sid, reason: `rotate-retryable:${reason}` }
    }

    if (code === 'register-rejected' || mapped?.serverCode === 40127 || code === 'key-lost') {
      await terminateForRelogin(sid, reason)
      return { status: 'relogin-required', sid, reason }
    }

    if (code === 'session-revoked') {
      await terminateForRelogin(sid, reason)
      return { status: 'relogin-required', sid, reason }
    }

    if (code === 'session-changed') {
      // 在途操作被会话切换作废：不重登、不标记版本（下一次 ensure / 冷启动重新判定）。
      return { status: 'v2', sid, reason }
    }

    // 其余（40128 重试耗尽 / 网络 / crypto / random / store）：非 required 下按 v2 降级登录；
    // required 下无法回退 → 清本地 + 重登（服务端会拒绝 v2，硬留会话只会全站失败）。
    if (!(await isV3Required(sid))) {
      setVersion(sid, 2)
      return { status: 'v2', sid, reason: `ensure-failed:${reason}` }
    }

    await terminateForRelogin(sid, reason)
    return { status: 'relogin-required', sid, reason: `ensure-failed:${reason}` }
  }

  async function runEnsureAfterLogin(sid: string): Promise<SessionKeyLoginOutcome> {
    // 先落完旧会话的清理（换会话时不能清到新 key）。
    await flushPendingClear()

    // auto 选版：status 是 SignFree 只读能力（off/observe recommended=2 → 保持 v2、不登记）。
    let status: SessionKeyStatus | null = null
    try {
      status = await manager.status(sid)
    } catch {
      status = null
    }
    if (
      status !== null &&
      status.signVersions.required !== true &&
      status.signVersions.recommended !== 3
    ) {
      setVersion(sid, 2)
      return { status: 'v2', sid, reason: `mode:${status.signVersions.mode}` }
    }

    try {
      const result = await manager.ensureRegistered(sid)
      setVersion(sid, 3)
      return {
        status: 'active',
        sid,
        kid: result.kid,
        reused: result.reused,
        registered: result.registered,
      }
    } catch (error) {
      return await handleEnsureFailure(sid, error)
    }
  }

  function ensureAfterLogin(): Promise<SessionKeyLoginOutcome> {
    const sid = deps.getSid()
    if (sid === null) return Promise.resolve({ status: 'no-session' })
    if (loginEnsure !== null && loginEnsure.sid === sid) return loginEnsure.promise

    // 在返回的 promise settle 同一步清掉在途标记（早于调用方 await 续体），避免下一次 ensure
    // 复用已结束的旧结果（`reused` 读数错位）。
    const promise: Promise<SessionKeyLoginOutcome> = runEnsureAfterLogin(sid).then(
      (outcome) => {
        if (loginEnsure?.promise === promise) loginEnsure = null
        return outcome
      },
      (error: unknown) => {
        if (loginEnsure?.promise === promise) loginEnsure = null
        throw error
      },
    )
    loginEnsure = { sid, promise }
    return promise
  }

  async function waitForPendingLoginEnsure(): Promise<void> {
    const pending = loginEnsure
    if (pending === null) return
    try {
      await pending.promise
    } catch {
      // outcome 已承载失败；signer 再按本地 key / 版本决定。
    }
  }

  async function heal(): Promise<void> {
    const sid = deps.getSid()
    if (sid === null) {
      throw new SessionKeyError('no-key', '[miniapp] session key heal requires a session', {
        operation: 'ensure',
        reason: 'no-session',
        retryable: true,
      })
    }
    await flushPendingClear()
    try {
      await manager.ensureRegistered(sid)
      setVersion(sid, 3)
    } catch (error) {
      const outcome = await handleEnsureFailure(sid, error)
      const mapped = isSessionKeyError(error) ? error : null
      throw new SessionKeyError(
        mapped?.code ?? 'server-error',
        '[miniapp] session key heal failed',
        {
          operation: 'ensure',
          reason: outcome.status === 'v2' ? 'v3-unavailable' : 'relogin-required',
          ...(mapped?.serverCode === undefined ? {} : { serverCode: mapped.serverCode }),
          retryable: outcome.status === 'v2',
        },
      )
    }
  }

  async function fallbackToV2(context?: MiniAppSignVersionFallbackContext): Promise<boolean> {
    const sid = deps.getSid()
    if (sid === null) return false
    // 旧服务端不识别 v3 → 已鉴权请求 40112（V3R-06）；status 探针本身可能也不存在 / 也 40112。
    const oldServer40112 = context?.code === Code.UNAUTHORIZED_INVALID_SIGNATURE
    try {
      const status = await manager.status(sid)
      const versions = status.signVersions
      if (versions.required === true || versions.mode === 'required') return false
      const acceptsV2 = versions.accepted.includes(2)
      if (oldServer40112) {
        if (!acceptsV2) return false
        setVersion(sid, 2)
        return true
      }
      if (!acceptsV2) return false
      if (versions.mode === 'off' || versions.recommended === 2 || !versions.accepted.includes(3)) {
        setVersion(sid, 2)
        return true
      }
      return false
    } catch {
      // 旧服务端（v3 40112）可能没有 `/auth/session-key/status` → 探针失败也粘性切 v2；
      // 40129 仍要求 status 明确确认（探针失败 → false，不静默降级）。
      if (oldServer40112) {
        setVersion(sid, 2)
        return true
      }
      return false
    }
  }

  async function revoke(): Promise<SessionKeyRevokeResult> {
    const sid = deps.getSid()
    if (sid === null) {
      throw new SessionKeyError('no-key', '[miniapp] session key revoke requires a session', {
        operation: 'revoke',
        reason: 'no-session',
      })
    }
    const result = await manager.revoke(sid)
    versions.delete(sid)
    return result
  }

  async function rotate(): Promise<SessionKeyRotateResult> {
    const sid = deps.getSid()
    if (sid === null) {
      throw new SessionKeyError('no-key', '[miniapp] session key rotate requires a session', {
        operation: 'rotate',
        reason: 'no-session',
      })
    }
    try {
      const result = await manager.rotate(sid)
      setVersion(sid, 3)
      return result
    } catch (error) {
      // 仅丢钥是终态；`rotation-in-progress` / `rotate-rejected`（40127 等）不清会话、不重登。
      if (isSessionKeyError(error) && error.code === 'key-lost') {
        await terminateForRelogin(sid, error.reason ?? error.code)
      }
      throw error
    }
  }

  function lifecycleNonce(): string | null {
    try {
      let nonce: string
      if (deps.nonce !== undefined) nonce = deps.nonce()
      else if (deps.randomBytes !== undefined) {
        const bytes = deps.randomBytes(16)
        nonce = ''
        for (const byte of bytes) nonce += byte.toString(16).padStart(2, '0')
      } else return null
      return isSignV3Nonce(nonce) ? nonce : null
    } catch {
      return null
    }
  }

  async function signLifecycleRequest(
    input: MiniAppSessionKeyLifecycleInput,
  ): Promise<Record<string, string> | null> {
    const sid = deps.getSid()
    if (sid === null) return null
    let record: StoredSessionKey | null
    try {
      record = await deps.store.load(sid)
    } catch {
      return null
    }
    if (record === null || (record.state ?? 'active') !== 'active') return null
    if (typeof record.kid !== 'string' || record.kid === '') return null
    if (record.material === null || record.material === undefined) return null
    const nonce = lifecycleNonce()
    if (nonce === null) return null
    try {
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
          timestamp: deps.now === undefined ? Date.now() : deps.now(),
          nonce,
          kid: record.kid,
          sid,
        },
        MINIAPP_SIGN_UA,
      )
      const signature = await deps.provider.sign({
        privateKey: record.material,
        message: prepared.raw,
      })
      if (typeof signature !== 'string' || !isSignV3Signature(signature)) return null
      return { ...buildSignV3RequestHeaders(prepared, signature) }
    } catch {
      return null
    }
  }

  return {
    manager,
    ensureAfterLogin,
    waitForPendingLoginEnsure,
    heal,
    fallbackToV2,
    revoke,
    rotate,
    signLifecycleRequest,
    resolveSignVersion: (sid: string) => versions.get(sid),
    getActiveKid: (sid: string) => manager.getActiveKid(sid),
    // miniapp 的 UA 是固定常量（与 v2 `buildMiniAppSignHeaders` 的 `MINIAPP_SIGN_UA` 同源）；
    // 显式传入的 ua 优先（单测 / 特殊调用）。
    signRequest: (sid: string, input: SessionKeySignInput) =>
      manager.signRequest(sid, { ...input, ua: input.ua ?? MINIAPP_SIGN_UA }),
    enqueueSessionCleared,
    flushPendingClear,
    terminateForRelogin,
  }
}

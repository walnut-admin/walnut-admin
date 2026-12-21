import type {
  SessionKeyLoggerPort,
  SessionKeyManager,
  SessionKeyP256Provider,
  SessionKeyReconcileResult,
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
import {
  createSessionKeyManager,
  isSessionKeyError,
  SessionKeyError,
} from '@walnut/session-key-sdk'
import {
  buildSignV3RequestHeaders,
  isSignV3Nonce,
  isSignV3Signature,
  MINIAPP_SIGN_UA,
  prepareSignV3Request,
} from '@walnut/sign-sdk/protocol'

/**
 * 小程序会话 P-256 组合根控制器（依赖注入，无 wx / HTTP 全局）：
 * 登录 / MFA 后 `ensureRegistered(sid)`（**请求签 v3-only**：无 `SIGN_V3_MODE` / 无 v2 / 无 40129 回退）；
 * MFA-pending（status `registration.reason='mfa_pending'`）→ `skipped`、不 ensure，MFA 后再登记；
 * 40125 heal；40127 / 非 fresh / 丢钥 → 清 key + 重登；会话清除按旧 sid 清 key。
 * 私钥 / challenge / 签名不打印。
 */

export type SessionKeyLoginOutcome =
  | { status: 'active'; sid: string; kid: string; reused: boolean; registered: boolean }
  | { status: 'skipped'; sid: string; reason: string }
  | { status: 'relogin-required'; sid: string; reason: string }
  | { status: 'no-session' }

export interface MiniAppSessionKeyReloginInput {
  readonly sid: string
  readonly reason: string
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
   * 登记结果再决定 v3 / 空头（避免 `session:login` 触发的首个业务请求抢跑）。
   */
  waitForPendingLoginEnsure: () => Promise<void>
  /**
   * 40125：先 `reconcile` 对齐 server/local（服务端丢钥时清掉本地 active 记录），再 ensure
   * （allowed 时重新 challenge+register；active 同 kid 幂等复用；needsRelogin → 清会话重登）。
   * 成功后可重放 v3；失败抛 SessionKeyError（runtime 落 40125 错误）。
   */
  heal: () => Promise<void>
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

  let pendingClear: Promise<void> = Promise.resolve()
  let loginEnsure: { sid: string; promise: Promise<SessionKeyLoginOutcome> } | null = null

  async function runClear(sid: string | null): Promise<void> {
    try {
      if (sid === null) {
        await manager.clearAll()
      } else {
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

  async function handleEnsureFailure(sid: string, error: unknown): Promise<SessionKeyLoginOutcome> {
    const mapped = isSessionKeyError(error) ? error : null
    const code = mapped?.code
    const reason = mapped?.reason ?? code ?? 'ensure-failed'

    // 轮换在途（SDK 专用 code `rotation-in-progress`，可重试）：共享 policy 亦为 business（不清
    // 会话）；ensure 中遇到时不泛化为 40127 终态（V3R-02 同步 review）。其它 rotate 40127
    //（rotate-rejected 终态 / old-key mismatch）仍按终态。
    if (code === 'rotation-in-progress' || reason === 'rotation_in_progress') {
      return { status: 'skipped', sid, reason: `rotate-retryable:${reason}` }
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
      return { status: 'skipped', sid, reason }
    }

    // 其余（40128 重试耗尽 / 网络 / crypto / random / store）：v3-only 无 v2 可退。
    // 没有 sk1 就无法签任何已登录请求 → 清本地 key + 重登（硬留会话只会全站 40125）。
    await terminateForRelogin(sid, reason)
    return { status: 'relogin-required', sid, reason: `ensure-failed:${reason}` }
  }

  async function runEnsureAfterLogin(sid: string): Promise<SessionKeyLoginOutcome> {
    // 先落完旧会话的清理（换会话时不能清到新 key）。
    await flushPendingClear()

    // status 是 SignFree 只读；MFA-pending 时不能登记（challenge/register 受 MFA guard 保护），
    // 直接 skipped，MFA 完成后页面再次调用 ensureAfterLogin 才登记 sk1。
    let status: SessionKeyStatus | null = null
    try {
      status = await manager.status(sid)
    } catch {
      status = null
    }
    if (status !== null && status.key.state === 'none' && status.registration.allowed === false) {
      if (status.registration.reason === 'mfa_pending') {
        return { status: 'skipped', sid, reason: 'mfa_pending' }
      }
      // state none 且不可登记（非 fresh 等）→ 无法建立 sk1（v3-only 无 v2 回退）→ 清 key + 重登。
      await terminateForRelogin(sid, status.registration.reason)
      return { status: 'relogin-required', sid, reason: status.registration.reason }
    }

    try {
      const result = await manager.ensureRegistered(sid)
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
    // F-V3-1：先 reconcile 对齐 server/local —— 服务端丢钥时清本地 active（allowed → 重新登记）；
    // needsRelogin（非 fresh / revoked / 另一把 key）→ 清本地 key + 清会话重登。
    // status 不可用（非终态）→ 退回 ensureRegistered。
    let reconciled: SessionKeyReconcileResult | null = null
    try {
      reconciled = await manager.reconcile(sid)
    } catch (error) {
      if (isSessionKeyError(error) && error.code === 'session-changed') {
        throw new SessionKeyError('session-changed', '[miniapp] session changed during heal', {
          operation: 'ensure',
          reason: 'session-changed',
          retryable: true,
        })
      }
      // status 暂时不可用（网络 / 5xx / 响应损坏）：退回 ensureRegistered，保持旧行为。
    }
    if (reconciled !== null && reconciled.needsRelogin) {
      const revoked = reconciled.server.state === 'revoked'
      const reason = revoked
        ? 'key_state_revoked'
        : reconciled.keyLost
          ? 'server-key-diverged'
          : 'registration-not-allowed'
      await terminateForRelogin(sid, reason)
      throw new SessionKeyError(
        revoked ? 'session-revoked' : 'key-lost',
        '[miniapp] session key cannot be restored for this session; re-login required',
        { operation: 'ensure', reason, retryable: false },
      )
    }
    try {
      await manager.ensureRegistered(sid)
    } catch (error) {
      const outcome = await handleEnsureFailure(sid, error)
      const mapped = isSessionKeyError(error) ? error : null
      throw new SessionKeyError(
        mapped?.code ?? 'server-error',
        '[miniapp] session key heal failed',
        {
          operation: 'ensure',
          reason: outcome.status === 'skipped' ? 'v3-unavailable' : 'relogin-required',
          ...(mapped?.serverCode === undefined ? {} : { serverCode: mapped.serverCode }),
          retryable: outcome.status === 'skipped',
        },
      )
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
    revoke,
    rotate,
    signLifecycleRequest,
    getActiveKid: (sid: string) => manager.getActiveKid(sid),
    // miniapp 的 UA 是固定常量（协议包唯一真源 `MINIAPP_SIGN_UA`）；
    // 显式传入的 ua 优先（单测 / 特殊调用）。
    signRequest: (sid: string, input: SessionKeySignInput) =>
      manager.signRequest(sid, { ...input, ua: input.ua ?? MINIAPP_SIGN_UA }),
    enqueueSessionCleared,
    flushPendingClear,
    terminateForRelogin,
  }
}

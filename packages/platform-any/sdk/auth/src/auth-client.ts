import type {
  ClockPort,
  RefreshFailureClassifier,
  RefreshLockPort,
  RefreshTransportPort,
  SessionPersistencePort,
  SignMaterialProvider,
} from './ports'
import type { StepUpTracker } from './step-up'
import type {
  AuthCredentials,
  AuthEvent,
  AuthResponsePayload,
  AuthSessionRecord,
  AuthSnapshot,
  AuthStatus,
  EnsureSignMaterialOptions,
  SessionCommitMode,
  SessionEndReason,
  SignMaterial,
} from './types'
import {
  buildAuthSessionView,
  isAccessTokenUsable,
  isSessionRecordForClientType,
  mergeAuthSessionRecord,
} from './session-record'
import { createSignMaterialCoordinator } from './sign-material'
import { createSingleFlight } from './singleflight'
import { AuthSessionError } from './types'

export interface AuthClientPolicy {
  /** AT 可用性提前量（restore 用；默认 60s）。 */
  refreshSkewMs?: number
  /** 签名材料提前量（默认 0，由 adapter 显式传 native 60s）。 */
  signMaterialSkewMs?: number
  /** 并发 40102-rotate 是否重试一次（默认 true；需同时注入 `isRotateRaceError`，否则不重试）。 */
  retryRotateRace?: boolean
  /** 刷新失败时默认是否清本地（默认 false；由业务层 / adapter 决定）。 */
  clearOnRefreshFailure?: boolean
  /**
   * RT 来源：`record`（native：会话记录 / body RT，默认）或 `cookie`（admin：HttpOnly cookie，
   * 会话记录里的 refreshToken 恒为空串，refresh 不以记录缺 RT 判失败）。
   */
  refreshTokenMode?: 'record' | 'cookie'
  /** refresh 响应是否必须带新 RT（默认：`record` 模式 true，`cookie` 模式 false）。 */
  requireRefreshTokenOnRefresh?: boolean
  /** 40102-rotate 宽限期重试前的等待（ms，默认 0；admin 旧实现为 60）。 */
  rotateRetryDelayMs?: number
  /**
   * 登录提交 / 会话清理时是否清空签名材料。
   * native 的 signKey 是会话级材料 → 默认 true；admin 的 aesKey 是设备级材料 → 设 false。
   */
  clearSignMaterialOnLogin?: boolean
  clearSignMaterialOnSessionEnd?: boolean
  /** 允许的端（防串端）；缺省 = `clientType`。 */
  expectedClientType?: string
  /**
   * 额外允许的 clientType（防串端不放宽其它端）：admin 同一份产物同时跑在 Web 与桌面壳，
   * AT 的 `ct` 可能是 `admin-web` 或 `admin-desktop` → 传 `['admin-desktop']`。
   */
  allowedClientTypes?: readonly string[]
  /**
   * 端适配器注入的失败清理策略（错误码 → 是否清态）。返回 null 表示保留会话。
   * 未注入时：`clearOnFailure` 为 true → `'expired'`，否则保留。
   */
  classifyRefreshFailure?: RefreshFailureClassifier
}

export interface AuthClientOptions<TMaterial extends SignMaterial = SignMaterial> {
  clientType: string
  persistence: SessionPersistencePort
  /** bare refresh 传输（绕过业务拦截器 / 自动重试 / 签名）。 */
  refreshTransport: RefreshTransportPort
  /** 签名材料 provider（native signKey；admin opaque 材料可选）。 */
  signMaterial?: SignMaterialProvider<TMaterial>
  /** 覆盖 policy.signMaterialSkewMs。 */
  signMaterialSkewMs?: number
  /** 跨实例刷新锁（Web Locks / no-op）。 */
  lock?: RefreshLockPort
  /** MFA step-up 标记（可选；clearSession 会清）。 */
  stepUp?: StepUpTracker
  clock?: ClockPort
  policy?: AuthClientPolicy
  /** 事件订阅；不含凭据。 */
  onEvent?: (event: AuthEvent) => void
  /**
   * 40102-rotate 判定（由端 / 业务层注入；如 `@walnut/request/code-policy` 的 `isRotateRaceError`）。
   * SDK 不内置错误码表：未注入时视为「不是 rotate 竞态」，不会自动重试。
   */
  isRotateRaceError?: (error: unknown) => boolean
}

export interface CommitAuthResponseOptions {
  /** 缺省 `refresh`；`login` 先清旧会话 / signMaterial / step-up 再写。 */
  mode?: SessionCommitMode
  clientType?: string
  requireRefreshToken?: boolean
  requireSessionKey?: boolean
  fallbackSessionKey?: string
  userName?: string
  fallbackUserName?: string
}

export interface RefreshOptions {
  /** 覆盖 policy.clearOnRefreshFailure（restore 传 false：离线保留会话）。 */
  clearOnFailure?: boolean
  reason?: 'expired' | 'manual'
  /**
   * 端侧 post-refresh 副作用（如 admin `AppCoreFn1()` 重拉权限），在单飞 refresh 成功提交后、
   * promise 结算前 `await` 一次；随首个调用方执行（并发调用共享同一 flight，不重复跑）。
   * 属于 adapter / 业务层的效果，SDK 自身不做任何导航 / 重拉 / 通知。
   */
  afterCommit?: (snapshot: AuthSnapshot) => Promise<void> | void
}

export interface RestoreOptions {
  /** AT 可用性提前量；缺省 policy.refreshSkewMs ?? 60s。 */
  skewMs?: number
}

/** 刷新提交的陈旧守卫快照：落盘前后都核对 version / 起始 AT。 */
interface SessionMutationGuard {
  version: number
  accessToken: string
}

interface CommitInternalResult {
  snapshot: AuthSnapshot
  /** false = 响应在提交窗口内被更新的登录 / 清理作废，未发布 version / 事件。 */
  committed: boolean
}

export type SessionRestoreResult = 'anonymous' | 'restored' | 'expired' | 'offline'

export interface AuthClient<TMaterial extends SignMaterial = SignMaterial> {
  getSnapshot: () => AuthSnapshot
  /** 含密凭据：仅请求适配器 / refresh 传输使用，禁止日志 / 上报。 */
  getCredentials: () => AuthCredentials
  getAccessToken: () => string
  getRefreshToken: () => string
  subscribe: (listener: (event: AuthEvent) => void) => () => void

  /** 登录 / 轮换 / 刷新响应落盘：校验 ct / AT / RT 规则；login 先清旧会话；成功后 bump version。 */
  commitAuthResponse: (
    payload: AuthResponsePayload,
    options?: CommitAuthResponseOptions,
  ) => Promise<AuthSnapshot>

  /** 刷新：单飞 + 可选跨实例锁 + 版本/AT 守卫 + 40102-rotate 重试一次；不导航 / 不清态（除非策略指定）。 */
  refresh: (options?: RefreshOptions) => Promise<AuthSnapshot>

  /** 签名材料：单飞 + TTL skew + force + 过期作废旧在途。接受 boolean 以对齐 SessionPort。 */
  ensureSignMaterial: (options?: EnsureSignMaterialOptions | boolean) => Promise<TMaterial>
  /** 40112 后调用：清材料 + 作废在途签发（不自动重签）。 */
  invalidateSignMaterial: () => Promise<void>

  /** 本地清理：bump version → 清 signMaterial / session / step-up → await flush → emit；不发 HTTP / 不导航。 */
  clearSession: (reason?: SessionEndReason) => Promise<void>

  /** 主动恢复（mobile 语义；admin 的「无 key 不刷新」恢复留 adapter）。 */
  restore: (options?: RestoreOptions) => Promise<SessionRestoreResult>

  markStepUpVerified: () => boolean
  isStepUpVerified: (now?: number) => boolean

  dispose: () => void
}

/**
 * 会话状态机 / 编排入口（纯 TS，端口注入）：快照 / 事件不含凭据；`refresh()` 不导航、不做错误码表；
 * `clearSession()` 不发 HTTP、不清理业务 store；`version` 每次提交 / 清理 +1，刷新按 startVersion + 起始 AT 丢弃迟到响应。
 */
export function createAuthClient<TMaterial extends SignMaterial = SignMaterial>(
  options: AuthClientOptions<TMaterial>,
): AuthClient<TMaterial> {
  const clock: ClockPort = options.clock ?? { now: () => Date.now() }
  const policy: AuthClientPolicy = options.policy ?? {}
  const expectedClientType = policy.expectedClientType ?? options.clientType
  const allowedClientTypes = policy.allowedClientTypes ?? []
  const listeners = new Set<(event: AuthEvent) => void>()

  let version = 0
  let status: AuthStatus =
    options.persistence.readSession() !== null ? 'authenticated' : 'anonymous'
  let disposed = false

  function emit(event: AuthEvent): void {
    if (disposed) return
    try {
      options.onEvent?.(event)
    } catch {
      // 观测回调失败不影响会话编排
    }
    for (const listener of [...listeners]) {
      try {
        listener(event)
      } catch {
        // 同上
      }
    }
  }

  const signCoordinator = options.signMaterial
    ? createSignMaterialCoordinator<TMaterial>({
        provider: options.signMaterial,
        clock,
        skewMs: options.signMaterialSkewMs ?? policy.signMaterialSkewMs ?? 0,
        onEvent: emit,
      })
    : null

  const refreshFlight = createSingleFlight<AuthSnapshot>()
  const clearFlight = createSingleFlight<void>()
  const restoreFlight = createSingleFlight<SessionRestoreResult>()

  /**
   * 会话变更串行队列：login / refresh-commit / rotate-commit / clearSession 都入同一队列。
   * - 旧刷新在 writeSession 异步窗口内遇到新登录：新登录的 version 已同步递增，刷新落盘后
   *   复核 guard 不再发布 version / 事件；新登录随后覆盖记录。
   * - 旧 clear 挂起时新登录入队：clear 先完成，login 后完成，最终为新登录。
   * - 并发 login：按调用顺序落盘，后发起者最终生效。
   */
  let mutationTail: Promise<unknown> = Promise.resolve()

  function enqueueMutation<T>(task: () => Promise<T>): Promise<T> {
    const run = mutationTail.then(task, task)
    mutationTail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /** 当前会话是否已偏离 guard（version 或 AT 被更新）。 */
  function isGuardStale(guard: SessionMutationGuard): boolean {
    return (
      version !== guard.version ||
      (options.persistence.readSession()?.accessToken ?? '') !== guard.accessToken
    )
  }

  function snapshot(): AuthSnapshot {
    const record = options.persistence.readSession()
    const effectiveStatus: AuthStatus =
      status === 'restoring' && record !== null
        ? 'restoring'
        : record !== null
          ? 'authenticated'
          : 'anonymous'
    return {
      status: effectiveStatus,
      version,
      session: record === null ? null : buildAuthSessionView(record, expectedClientType),
      deviceId: options.persistence.getDeviceId?.() ?? null,
      signMaterialExpiresAt: signCoordinator?.read()?.expiresAt ?? null,
      storageDegraded: options.persistence.isDegraded?.() ?? false,
    }
  }

  function credentials(): AuthCredentials {
    const record = options.persistence.readSession()
    return {
      accessToken: record?.accessToken ?? '',
      refreshToken: record?.refreshToken ?? '',
      sessionKey: record?.sessionKey ?? '',
      deviceId: options.persistence.getDeviceId?.() ?? '',
      version,
    }
  }

  function mergeOptions(commitOptions: CommitAuthResponseOptions) {
    // `commitOptions.clientType` 只允许收窄到 policy 已声明的端，不能借单次调用绕过
    // expectedClientType / allowedClientTypes。未配置的请求值回落到 expectedClientType。
    const requestedClientType = commitOptions.clientType
    const clientType =
      requestedClientType === undefined ||
      requestedClientType === expectedClientType ||
      allowedClientTypes.includes(requestedClientType)
        ? (requestedClientType ?? expectedClientType)
        : expectedClientType
    return {
      clientType,
      allowedClientTypes,
      mode: commitOptions.mode ?? 'refresh',
      requireRefreshToken: commitOptions.requireRefreshToken,
      requireSessionKey: commitOptions.requireSessionKey,
      fallbackSessionKey: commitOptions.fallbackSessionKey,
      userName: commitOptions.userName,
      fallbackUserName: commitOptions.fallbackUserName,
    } as const
  }

  async function commitInternal(
    payload: AuthResponsePayload,
    commitOptions: CommitAuthResponseOptions,
    refreshReason?: 'expired' | 'manual' | 'rotate-race',
    guard?: SessionMutationGuard,
  ): Promise<CommitInternalResult> {
    const mode = commitOptions.mode ?? 'refresh'

    if (mode === 'login') {
      // 先校验（失败不得清掉现有会话），再作废旧在途 / 清旧会话 / 写新会话。
      const record: AuthSessionRecord = mergeAuthSessionRecord(
        null,
        payload,
        mergeOptions(commitOptions),
      )
      version += 1
      const commitVersion = version
      refreshFlight.invalidate()
      // 登录与 clear / 其它提交串行：后发起者入队在后、最终生效；先前的旧刷新落盘后会被
      // guard 判 stale 而不再发布 version / 事件。
      return enqueueMutation(async () => {
        await options.persistence.clearSession()
        if (signCoordinator && policy.clearSignMaterialOnLogin !== false) {
          await signCoordinator.invalidate()
        }
        options.stepUp?.clear()
        await options.persistence.writeSession(record)
        await options.persistence.flush?.()
        if (options.persistence.readSession() === null) {
          throw new AuthSessionError(
            'INVALID_TOKEN_PAYLOAD',
            'login response could not be persisted to session storage',
          )
        }
        status = 'authenticated'
        emit({ type: 'session:login', version: commitVersion, reason: 'login' })
        return { snapshot: snapshot(), committed: true }
      })
    }

    return enqueueMutation(async () => {
      // 响应到达后到进入队列之间已有新登录 / 清理 → 不写、不发布。
      if (guard && isGuardStale(guard)) {
        return { snapshot: snapshot(), committed: false }
      }
      const record: AuthSessionRecord = mergeAuthSessionRecord(
        options.persistence.readSession(),
        payload,
        mergeOptions(commitOptions),
      )
      await options.persistence.writeSession(record)
      await options.persistence.flush?.()
      if (options.persistence.readSession() === null) {
        throw new AuthSessionError(
          'INVALID_TOKEN_PAYLOAD',
          `${mode} response could not be persisted to session storage`,
        )
      }
      // writeSession / flush 异步窗口内已有新登录 / clear（version 已同步递增）→ 不发布 version / 事件；
      // 自己的写入已换掉 AT，不能再与起始 AT 比较；外部变更都在同步入口先递增 version。
      // 新登录的队列任务随后覆盖本次旧记录。
      if (guard && version !== guard.version) {
        return { snapshot: snapshot(), committed: false }
      }
      version += 1
      status = 'authenticated'
      if (mode === 'rotate') {
        emit({ type: 'session:login', version, reason: 'rotate' })
      } else {
        emit({ type: 'session:refreshed', version, reason: refreshReason ?? 'manual' })
      }
      return { snapshot: snapshot(), committed: true }
    })
  }

  async function commitAuthResponse(
    payload: AuthResponsePayload,
    commitOptions: CommitAuthResponseOptions = {},
  ): Promise<AuthSnapshot> {
    const result = await commitInternal(payload, commitOptions)
    return result.snapshot
  }

  async function clearSession(reason: SessionEndReason = 'manual'): Promise<void> {
    return clearFlight.run(async () => {
      version += 1
      const clearVersion = version
      refreshFlight.invalidate()
      restoreFlight.invalidate()
      // 与 login / refresh-commit 串行：先入队的变更先完成；clear 之后再 login 时最终为新登录。
      return enqueueMutation(async () => {
        if (signCoordinator && policy.clearSignMaterialOnSessionEnd !== false) {
          await signCoordinator.invalidate()
        }
        options.stepUp?.clear()
        await options.persistence.clearSession()
        await options.persistence.flush?.()
        status = 'anonymous'
        emit({ type: 'session:cleared', reason, version: clearVersion })
      })
    })
  }

  async function refresh(refreshOptions: RefreshOptions = {}): Promise<AuthSnapshot> {
    return refreshFlight.run(async () => {
      const startVersion = version
      const startRecord = options.persistence.readSession()
      const startAccessToken = startRecord?.accessToken ?? ''
      const guard: SessionMutationGuard = { version: startVersion, accessToken: startAccessToken }
      const clearOnFailure = refreshOptions.clearOnFailure ?? policy.clearOnRefreshFailure ?? false
      const isStale = (): boolean => isGuardStale(guard)
      let committedSnapshot: AuthSnapshot | null = null

      const run = async (): Promise<AuthSnapshot> => {
        if (isStale()) return snapshot()

        const current = options.persistence.readSession()
        const cookieMode = policy.refreshTokenMode === 'cookie'
        if (current === null && !cookieMode) {
          throw new AuthSessionError(
            'MISSING_REFRESH_TOKEN',
            'no refresh token available for this session',
          )
        }
        if (!cookieMode && (current === null || current.refreshToken === '')) {
          throw new AuthSessionError(
            'MISSING_REFRESH_TOKEN',
            'no refresh token available for this session',
          )
        }

        let attempt = 0
        for (;;) {
          // 等待 rotateRetryDelayMs 期间可能已经重新登录 / 清理：不得再发起下一次 refresh。
          if (isStale()) return snapshot()
          try {
            const payload = await options.refreshTransport.issueRefresh({
              refreshToken: current?.refreshToken ?? '',
            })
            // 迟到响应：刷新期间重新登录 / 清理 / 刷新被作废 → 丢弃，不覆盖新会话。
            if (isStale()) return snapshot()
            const result = await commitInternal(
              payload,
              {
                mode: 'refresh',
                requireRefreshToken:
                  policy.requireRefreshTokenOnRefresh ?? policy.refreshTokenMode !== 'cookie',
              },
              refreshOptions.reason ?? 'expired',
              guard,
            )
            if (result.committed) committedSnapshot = result.snapshot
            return result.snapshot
          } catch (error) {
            if (
              options.isRotateRaceError?.(error) === true &&
              attempt === 0 &&
              policy.retryRotateRace !== false
            ) {
              attempt += 1
              emit({ type: 'refresh:rotate-race', attempt })
              const retryDelayMs = policy.rotateRetryDelayMs ?? 0
              if (retryDelayMs > 0) {
                await new Promise<void>((resolve) => {
                  setTimeout(resolve, retryDelayMs)
                })
              }
              continue
            }
            throw error
          }
        }
      }

      let result: AuthSnapshot
      try {
        result = options.lock ? await options.lock.runExclusive(run) : await run()
      } catch (error) {
        // 错误 → 动作表归业务层 / adapter（通过 classifyRefreshFailure 注入）；SDK 不内置码表。
        const reason: SessionEndReason | null = policy.classifyRefreshFailure
          ? policy.classifyRefreshFailure(error, { clearOnFailure })
          : clearOnFailure
            ? 'expired'
            : null
        if (reason !== null && !isStale()) {
          await clearSession(reason)
        }
        throw error
      }
      // afterCommit 是成功提交后的端侧副作用，不属于刷新失败 / rotate 重试分类：
      // 放在分类 catch 之外，且只在真正提交（非 stale 丢弃）后执行。
      if (committedSnapshot === null) {
        // 被新登录 / clear 作废：等已入队的会话变更完成，返回的 snapshot 才是最终会话，
        // 而不是「旧刷新刚写完、新登录尚未落盘」的中间态。
        await mutationTail
        return snapshot()
      }
      if (refreshOptions.afterCommit) {
        await refreshOptions.afterCommit(committedSnapshot)
      }
      return result
    })
  }

  async function ensureSignMaterial(
    ensureOptions: EnsureSignMaterialOptions | boolean = {},
  ): Promise<TMaterial> {
    if (signCoordinator === null) {
      throw new Error('[auth-sdk] ensureSignMaterial called without a signMaterial provider')
    }
    const normalized: EnsureSignMaterialOptions =
      typeof ensureOptions === 'boolean' ? { force: ensureOptions } : ensureOptions
    return signCoordinator.ensure(normalized)
  }

  async function invalidateSignMaterial(): Promise<void> {
    if (signCoordinator === null) return
    await signCoordinator.invalidate()
  }

  async function restore(restoreOptions: RestoreOptions = {}): Promise<SessionRestoreResult> {
    return restoreFlight.run(async () => {
      const record = options.persistence.readSession()
      if (record === null) {
        status = 'anonymous'
        return 'anonymous'
      }

      if (!isSessionRecordForClientType(record, expectedClientType, allowedClientTypes)) {
        await clearSession('client-mismatch')
        return 'expired'
      }

      const skewMs = restoreOptions.skewMs ?? policy.refreshSkewMs ?? 60_000
      if (isAccessTokenUsable(record.accessToken, skewMs, clock.now())) {
        version += 1
        status = 'authenticated'
        emit({ type: 'session:restored', version })
        return 'restored'
      }

      if (record.refreshToken === '') {
        await clearSession('expired')
        return 'expired'
      }

      status = 'restoring'
      try {
        await refresh({ clearOnFailure: false, reason: 'expired' })
        status = 'authenticated'
        if (options.persistence.readSession() === null) return 'expired'
        emit({ type: 'session:restored', version })
        return 'restored'
      } catch {
        // 离线 / 5xx：保留本地会话，由后续业务请求 40101 再刷新；终态由 classify 清态后返回 expired。
        const alive = options.persistence.readSession() !== null
        status = alive ? 'authenticated' : 'anonymous'
        return alive ? 'offline' : 'expired'
      }
    })
  }

  function stepUpSession(): { accessToken: string } | null {
    const record = options.persistence.readSession()
    return record === null ? null : { accessToken: record.accessToken }
  }

  return {
    getSnapshot: snapshot,
    getCredentials: credentials,
    getAccessToken: () => options.persistence.readSession()?.accessToken ?? '',
    getRefreshToken: () => options.persistence.readSession()?.refreshToken ?? '',
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    commitAuthResponse,
    refresh,
    ensureSignMaterial,
    invalidateSignMaterial,
    clearSession,
    restore,
    markStepUpVerified: () => options.stepUp?.markVerified(stepUpSession()) ?? false,
    isStepUpVerified: (at?: number) => options.stepUp?.isVerified(stepUpSession(), at) ?? false,
    dispose() {
      disposed = true
      listeners.clear()
      refreshFlight.invalidate()
      clearFlight.invalidate()
      restoreFlight.invalidate()
    },
  }
}

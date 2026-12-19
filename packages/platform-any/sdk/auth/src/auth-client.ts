import type {
  ClockPort,
  RefreshLockPort,
  RefreshSharePort,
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
  decodeJwtPayload,
  isAccessTokenUsable,
  isSessionRecordForClientType,
  mergeAuthSessionRecord,
} from './session-record'
import { createSignMaterialCoordinator } from './sign-material'
import { createSingleFlight } from './singleflight'
import { AuthSessionError } from './types'

export interface AuthClientPolicy {
  /** 签名材料提前量（默认 0，由 adapter 显式传 native 60s）。 */
  signMaterialSkewMs?: number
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
  /**
   * 跨实例刷新结果共享（多标签 Web 去重；仅与 `lock` 同时注入时生效）。
   * 同源内存通道，不落盘 AT；native 单实例不注入。
   */
  refreshShare?: RefreshSharePort
  /** MFA step-up 标记（可选；clearSession 会清）。 */
  stepUp?: StepUpTracker
  clock?: ClockPort
  policy?: AuthClientPolicy
  /** 事件订阅；不含凭据。 */
  onEvent?: (event: AuthEvent) => void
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
  reason?: 'expired' | 'manual'
  /**
   * 本次 refresh 响应是否必须带新 RT（缺省 true）。admin 的 RT 在 HttpOnly cookie 里、响应不回 RT → 传 false。
   * 业务侧是否重试 / 是否清态由 `@walnut/request/refresh-policy` 组合根决定，SDK 不处理。
   */
  requireRefreshToken?: boolean
  /**
   * 端侧 post-refresh 副作用（如 admin `AppCoreFn1()` 重拉权限），在单飞 refresh 成功提交后、
   * promise 结算前 `await` 一次；随首个调用方执行（并发调用共享同一 flight，不重复跑）。
   * 属于 adapter / 业务层的效果，SDK 自身不做任何导航 / 重拉 / 通知。
   */
  afterCommit?: (snapshot: AuthSnapshot) => Promise<void> | void
  /**
   * 单次 refresh 的超时（毫秒，可选；覆盖等锁后的 transport 调用 + 提交）。
   * 超时后 reject（`Error.name='TimeoutError'`），单飞 / 锁随之释放；是否重试 / 清态由
   * `@walnut/request/refresh-policy` 分类决定。缺省不设超时（端 wrapper 注入默认值）。
   */
  timeoutMs?: number
  /** 外部取消信号（可选）；abort 后 reject（`AbortError`），同样释放单飞 / 锁。 */
  signal?: AbortSignal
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

  /** 刷新：单飞 + 可选跨实例锁/共享去重 + 版本/AT 守卫 + 一次 issue；不重试、不导航、不清态。 */
  refresh: (options?: RefreshOptions) => Promise<AuthSnapshot>

  /** 签名材料：单飞 + TTL skew + force + 过期作废旧在途。接受 boolean 以对齐 SessionPort。 */
  ensureSignMaterial: (options?: EnsureSignMaterialOptions | boolean) => Promise<TMaterial>
  /** 40112 后调用：清材料 + 作废在途签发（不自动重签）。 */
  invalidateSignMaterial: () => Promise<void>

  /** 本地清理：bump version → 清 signMaterial / session / step-up → await flush → emit；不发 HTTP / 不导航。 */
  clearSession: (reason?: SessionEndReason) => Promise<void>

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

  /** 丢弃跨实例共享缓存（登录 / 轮换 / 清理时；best-effort，不影响主流程）。 */
  function clearRefreshShare(): void {
    try {
      options.refreshShare?.clear?.()
    } catch {
      // 共享通道清理失败不影响本地会话状态机
    }
  }

  /** 刷新成功提交后发布给同源其它实例（best-effort；不落盘 AT）。 */
  function publishRefreshedSession(): void {
    const share = options.refreshShare
    if (!share) return
    const record = options.persistence.readSession()
    if (record === null) return
    try {
      void Promise.resolve(share.publish(record)).catch(() => undefined)
    } catch {
      // 发布失败只影响跨实例去重，不影响本次刷新结果
    }
  }

  /**
   * 锁内读取其它实例的刷新结果：仅当同一会话（AT 的 `sid` 相同，且都有 userId 时一致）、
   * 客户端类型合法、AT 仍在可用窗口内才采用。cookie RT 的多标签共享载体才有此端口；
   * 读到不同登录会话 / 过期 / 串端一律忽略，走自己的 refresh。
   */
  async function readSharedRefresh(
    startRecord: AuthSessionRecord | null,
  ): Promise<AuthSessionRecord | null> {
    const share = options.refreshShare
    if (!share || !options.lock || startRecord === null) return null
    const startClaims = decodeJwtPayload(startRecord.accessToken)
    if (startClaims === null || typeof startClaims.sid !== 'string' || startClaims.sid === '') {
      return null
    }
    try {
      const shared = await share.readLatest()
      if (shared === null || shared.accessToken === '') return null
      if (shared.accessToken === startRecord.accessToken) return null
      if (!isSessionRecordForClientType(shared, expectedClientType, allowedClientTypes)) return null
      const claims = decodeJwtPayload(shared.accessToken)
      if (claims === null || claims.sid !== startClaims.sid) return null
      if (
        typeof startClaims.userId === 'string' &&
        typeof claims.userId === 'string' &&
        startClaims.userId !== claims.userId
      ) {
        return null
      }
      if (!isAccessTokenUsable(shared.accessToken, 0, clock.now())) return null
      return shared
    } catch {
      return null
    }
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
    refreshReason?: 'expired' | 'manual',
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
      clearRefreshShare()
      // 登录与 clear / 其它提交串行：后发起者入队在后、最终生效；先前的旧刷新落盘后会被
      // guard 判 stale 而不再发布 version / 事件。
      return enqueueMutation(async () => {
        await options.persistence.clearSession()
        if (signCoordinator && policy.clearSignMaterialOnLogin !== false) {
          // 签名材料清理 best-effort：端口 clear 失败不得阻断新登录 / 后续写会话。
          try {
            await signCoordinator.invalidate()
          } catch {
            // 旧材料是否清理成功不影响已校验通过的登录提交
          }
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
      if (mode === 'rotate') clearRefreshShare()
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
      clearRefreshShare()
      // 与 login / refresh-commit 串行：先入队的变更先完成；clear 之后再 login 时最终为新登录。
      return enqueueMutation(async () => {
        if (signCoordinator && policy.clearSignMaterialOnSessionEnd !== false) {
          // 签名材料清理 best-effort：最需要清态的时候不能因 clear 端口异常阻断本地会话清理。
          try {
            await signCoordinator.invalidate()
          } catch {
            // 继续清会话 / step-up / flush
          }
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
      const isStale = (): boolean => isGuardStale(guard)
      let committedSnapshot: AuthSnapshot | null = null

      /**
       * 一次 bare refresh；可选超时 / 外部取消。transport 忽略 signal 时 Promise.race 也会及时拒绝并释放单飞 / 锁。
       * 外部 `signal` 透传给 issueRefresh({ signal }) 并 abort transport；仅 `timeoutMs` 由 race 拒绝（不注入 signal）。
       */
      const issueOnce = async (refreshToken: string): Promise<AuthResponsePayload> => {
        const timeoutMs = refreshOptions.timeoutMs
        const outerSignal = refreshOptions.signal
        const hasTimeout = timeoutMs !== undefined && timeoutMs > 0
        if (!hasTimeout && outerSignal === undefined) {
          return options.refreshTransport.issueRefresh({ refreshToken })
        }
        if (outerSignal?.aborted === true) throw createRefreshAbortError(outerSignal)

        const controller =
          outerSignal !== undefined && typeof AbortController !== 'undefined'
            ? new AbortController()
            : null
        let timer: ReturnType<typeof setTimeout> | undefined
        let onAbort: (() => void) | undefined
        let rejectAbort!: (error: Error) => void
        const abortPromise = new Promise<never>((_, reject) => {
          rejectAbort = reject
        })
        if (hasTimeout) {
          timer = setTimeout(() => {
            rejectAbort(createRefreshTimeoutError(timeoutMs))
          }, timeoutMs)
        }
        if (outerSignal !== undefined) {
          onAbort = () => {
            controller?.abort()
            rejectAbort(createRefreshAbortError(outerSignal))
          }
          outerSignal.addEventListener('abort', onAbort, { once: true })
        }
        const transportPromise = options.refreshTransport.issueRefresh({
          refreshToken,
          ...(controller === null ? {} : { signal: controller.signal }),
        })
        try {
          return await Promise.race([transportPromise, abortPromise])
        } finally {
          if (timer !== undefined) clearTimeout(timer)
          if (outerSignal !== undefined && onAbort !== undefined) {
            outerSignal.removeEventListener('abort', onAbort)
          }
        }
      }

      const run = async (): Promise<AuthSnapshot> => {
        if (isStale()) return snapshot()

        // A7：等锁期间另一实例已刷新并发布同一会话的 AT → 锁内直接采用，不二次打 /auth/refresh。
        if (options.lock !== undefined && options.refreshShare !== undefined) {
          const share = options.refreshShare
          // 同步预检：没有共享缓存时不进入任何额外 await（保持既有刷新发起时序）。
          if (share.peek === undefined || share.peek() !== null) {
            const shared = await readSharedRefresh(startRecord)
            if (shared !== null) {
              const adopted = await enqueueMutation<AuthSnapshot | null>(async () => {
                if (isGuardStale(guard)) return null
                await options.persistence.writeSession(shared)
                await options.persistence.flush?.()
                if (options.persistence.readSession() === null) return null
                if (version !== guard.version) return null
                version += 1
                status = 'authenticated'
                emit({
                  type: 'session:refreshed',
                  version,
                  reason: refreshOptions.reason ?? 'expired',
                })
                return snapshot()
              })
              if (adopted !== null) {
                committedSnapshot = adopted
                return adopted
              }
              if (isStale()) return snapshot()
            }
          }
        }

        const current = options.persistence.readSession()
        // 一次 issue（预算 / 重试 / 失败分类在 `@walnut/request/refresh-policy` 的组合根外壳）；
        // 无刷新凭据时由 adapter 的 refreshTransport 决定抛错（如 AuthSessionError MISSING_REFRESH_TOKEN）。
        const payload = await issueOnce(current?.refreshToken ?? '')
        // 迟到响应：刷新期间重新登录 / 清理 / 刷新被作废 → 丢弃，不覆盖新会话。
        if (isStale()) return snapshot()
        const result = await commitInternal(
          payload,
          {
            mode: 'refresh',
            requireRefreshToken: refreshOptions.requireRefreshToken ?? true,
          },
          refreshOptions.reason ?? 'expired',
          guard,
        )
        if (result.committed) {
          committedSnapshot = result.snapshot
          publishRefreshedSession()
        }
        return result.snapshot
      }

      const result = options.lock ? await options.lock.runExclusive(run) : await run()
      // afterCommit 是成功提交后的端侧副作用，不属于刷新失败（分类 / 重试在 request 外壳）：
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
    markStepUpVerified: () => options.stepUp?.markVerified(stepUpSession()) ?? false,
    isStepUpVerified: (at?: number) => options.stepUp?.isVerified(stepUpSession(), at) ?? false,
    dispose() {
      disposed = true
      listeners.clear()
      refreshFlight.invalidate()
      clearFlight.invalidate()
    },
  }
}

function createRefreshTimeoutError(timeoutMs: number): Error {
  const error = new Error(`refresh request timed out after ${timeoutMs}ms`)
  error.name = 'TimeoutError'
  // 非业务码；request 外壳按网络 / 超时失败处理（不误判为终态 401xx）。
  Object.assign(error, { code: 'ETIMEDOUT' })
  return error
}

function createRefreshAbortError(signal: AbortSignal): Error {
  const reason = (signal as AbortSignal & { reason?: unknown }).reason
  if (reason instanceof Error) return reason
  const error = new Error('refresh request was aborted')
  error.name = 'AbortError'
  Object.assign(error, { code: 'ABORT_ERR' })
  return error
}

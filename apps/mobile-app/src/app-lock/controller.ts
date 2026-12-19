import type { AppLockEvent, AppLockState } from './state'
import type {
  BiometricGateway,
  BiometricOutcome,
  BiometricReason,
  BiometricStatus,
} from '@/native/biometric'
import {
  BIOMETRIC_PROTOCOL_VERSION,
  emptyBiometricStatus,
  isFatalVerifyReason,
} from '@/native/biometric'
import { noticeForBlock, noticeForFatalVerify } from './messages'
import {
  APP_LOCK_BACKGROUND_GRACE_MS,
  createInitialAppLockState,
  reduceAppLockState,
  verifyReasonForBlock,
} from './state'

/**
 * 指纹锁编排器：纯状态机（state.ts）+ 原生网关 / 会话 / 路由。
 * 关键顺序：冷启动先 boot 上锁再挂载（/home 不提前 restore）；回前台先判超时再刷新 status；
 * cancel 留锁屏、lockout 留会话、fatal 清本机锁 + 清会话回登录；显式登出才清 vault；
 * 恢复期 recovering 继续盖住业务 UI，避免清会话到跳转 /login 之间闪首页。
 */

export interface AppLockSessionPort {
  hasSession: () => boolean
  subscribe: (listener: () => void) => () => void
  /** 撤 RT（best-effort）并清本地会话；本地清态必须保证成功。 */
  signOut: () => Promise<void>
  /** 只清本地会话（不请求服务端）；signOut 失败时的兜底。 */
  clearLocal: () => Promise<void>
}

export interface AppLockControllerDeps {
  biometric: BiometricGateway
  session: AppLockSessionPort
  navigateToLogin: () => Promise<void> | void
  now?: () => number
  graceMs?: number
}

export interface AppLockController {
  getState: () => AppLockState
  subscribe: (listener: () => void) => () => void
  initialize: () => Promise<void>
  refreshStatus: () => Promise<BiometricStatus>
  enableLock: () => Promise<BiometricOutcome>
  verify: () => Promise<BiometricOutcome>
  disableLock: () => Promise<BiometricOutcome>
  lockNow: () => Promise<void>
  /** 锁屏「使用其他方式登录」：可用的 vault 保留，不可用的清掉，然后清会话去登录页。 */
  useAnotherWay: () => Promise<void>
  /** 显式登出：清本机指纹锁（vault + enabled）+ 撤 RT + 清会话 → 登录页。 */
  logout: () => Promise<void>
  retryAfterBlock: () => Promise<BiometricOutcome>
  handleAppHidden: (now?: number) => void
  handleAppVisible: (now?: number) => void
  dismissNotice: () => void
  openEnrollmentSettings: () => Promise<BiometricOutcome>
  dispose: () => void
}

export function createAppLockController(deps: AppLockControllerDeps): AppLockController {
  const now = deps.now ?? (() => Date.now())
  const graceMs = deps.graceMs ?? APP_LOCK_BACKGROUND_GRACE_MS

  let state = createInitialAppLockState()
  const listeners = new Set<() => void>()
  let unsubscribeSession: (() => void) | null = null
  let initPromise: Promise<void> | null = null
  /** 递增即让在途的 status 响应失效（避免旧状态覆盖 enable / verify / reset 的结果）。 */
  let statusSeq = 0

  function emit(): void {
    for (const listener of Array.from(listeners)) listener()
  }

  function setState(next: AppLockState): void {
    if (next === state) return
    state = next
    emit()
  }

  function dispatch(event: AppLockEvent): void {
    setState(reduceAppLockState(state, event))
  }

  function syncSession(): void {
    const hasSession = deps.session.hasSession()
    if (hasSession !== state.hasSession) {
      dispatch({ type: 'session/changed', hasSession })
    }
  }

  async function readStatus(): Promise<BiometricStatus> {
    try {
      return await deps.biometric.status()
    } catch {
      return emptyBiometricStatus('UNAVAILABLE')
    }
  }

  async function refreshStatus(): Promise<BiometricStatus> {
    const seq = ++statusSeq
    const status = await readStatus()
    if (seq !== statusSeq || state.phase !== 'idle' || state.recovering) {
      return status
    }
    // 探针失败（协议不匹配 / 超时 / 缺插件）不能把已开启的锁“洗白”为未开启：保持现状 fail-closed。
    if (status.protocolVersion !== BIOMETRIC_PROTOCOL_VERSION && state.enabled) {
      return status
    }
    dispatch({ type: 'status/refreshed', status })
    return status
  }

  async function initialize(): Promise<void> {
    if (initPromise !== null) return initPromise
    initPromise = (async () => {
      const status = await readStatus()
      const hasSession = deps.session.hasSession()
      dispatch({ type: 'boot', status, hasSession })

      if (unsubscribeSession === null) {
        unsubscribeSession = deps.session.subscribe(() => syncSession())
        // 订阅前的一瞬间会话可能已变化：补一次同步（只会在 false→true 时触发 fresh-login 语义）。
        syncSession()
      }

      // JS 重新加载（进程仍在）时原生 marker 可能是 true；冷启动门禁已上锁，顺手清 marker 保持一致。
      if (status.unlocked && (state.gate === 'locked' || state.gate === 'blocked')) {
        void deps.biometric.lock().catch(() => undefined)
      }
    })()
    return initPromise
  }

  async function enableLock(): Promise<BiometricOutcome> {
    if (state.phase !== 'idle') return { ok: false, reason: 'BUSY' }
    if (!state.hasSession) return { ok: false, reason: 'NO_SESSION' }
    if (state.enabled) return { ok: true, alreadyEnabled: true, unlocked: state.unlocked }

    statusSeq += 1
    dispatch({ type: 'enable/start' })
    let outcome: BiometricOutcome
    try {
      outcome = await deps.biometric.enable()
    } catch {
      outcome = { ok: false, reason: 'FAILED' }
    }
    if (outcome.ok) {
      dispatch({ type: 'enable/success' })
    } else {
      dispatch({ type: 'enable/failed', reason: outcome.reason })
    }
    return outcome
  }

  async function disableLock(): Promise<BiometricOutcome> {
    if (state.phase !== 'idle') return { ok: false, reason: 'BUSY' }

    statusSeq += 1
    dispatch({ type: 'disable/start' })
    let outcome: BiometricOutcome
    try {
      outcome = await deps.biometric.disable()
    } catch {
      outcome = { ok: false, reason: 'FAILED' }
    }
    if (outcome.ok) {
      dispatch({ type: 'disable/success' })
    } else {
      dispatch({ type: 'disable/failed', reason: outcome.reason })
    }
    return outcome
  }

  async function finishRecovery(): Promise<void> {
    try {
      await deps.session.signOut()
    } catch {
      // signOut 内部已尽量清本地；仍失败则用 clearLocal 兜底。
    }
    if (deps.session.hasSession()) {
      try {
        await deps.session.clearLocal()
      } catch {
        // 下面仍会再检查；清不掉就保持 recovering，避免带会话回到业务页。
      }
    }
    syncSession()
    if (deps.session.hasSession()) {
      // 极端情况下本地会话清不掉：继续盖住业务 UI（recovering），不导航。
      return
    }
    try {
      await deps.navigateToLogin()
    } catch {
      // 导航失败不影响已经清掉的会话；下次路由变化会回登录。
    }
    dispatch({ type: 'recover/end' })
  }

  async function recoverAfterFatal(reason: BiometricReason): Promise<void> {
    statusSeq += 1
    dispatch({ type: 'recover/start' })
    dispatch({ type: 'notice/set', text: noticeForFatalVerify(reason) })
    try {
      await deps.biometric.reset()
    } catch {
      // best effort：原生 verify 失败时多已自清；reset 再兜底。
    }
    dispatch({ type: 'vault/reset' })
    await finishRecovery()
  }

  async function verify(): Promise<BiometricOutcome> {
    if (state.phase !== 'idle') return { ok: false, reason: 'BUSY' }
    if (!state.hasSession) return { ok: false, reason: 'NO_SESSION' }
    if (!state.enabled) return { ok: false, reason: 'NOT_ENABLED' }
    if (state.block !== null) return { ok: false, reason: verifyReasonForBlock(state.block) }

    statusSeq += 1
    dispatch({ type: 'verify/start' })
    let outcome: BiometricOutcome
    try {
      outcome = await deps.biometric.verify()
    } catch {
      outcome = { ok: false, reason: 'FAILED' }
    }

    if (outcome.ok) {
      dispatch({ type: 'verify/success' })
      return outcome
    }

    dispatch({ type: 'verify/failed', reason: outcome.reason })

    if (outcome.reason === 'NEGATIVE_BUTTON') {
      // 系统对话框的「使用其他方式登录」：明确走完整登录（清本地会话 + 撤 RT），不保留锁屏。
      await useAnotherWay()
      return outcome
    }

    if (isFatalVerifyReason(outcome.reason)) {
      // 失效 / 密文被改 / 指纹清空：清本机锁 + 清会话 → 登录页（带 notice）。
      await recoverAfterFatal(outcome.reason)
      return outcome
    }

    if (outcome.reason === 'NOT_ENABLED') {
      // 原生说锁未开启（可能 vault 已被外部/旧版本清掉）：同步权威状态。
      await refreshStatus()
    }
    return outcome
  }

  async function useAnotherWay(): Promise<void> {
    if (state.recovering) return
    const block = state.block
    const wipeVault =
      block !== null &&
      (block.source === 'status' ||
        block.reason === 'invalidated' ||
        block.reason === 'corrupt' ||
        block.reason === 'not_enrolled' ||
        block.reason === 'device_not_secure' ||
        block.reason === 'unavailable')

    statusSeq += 1
    dispatch({ type: 'recover/start' })
    if (block !== null) {
      dispatch({ type: 'notice/set', text: noticeForBlock(block) })
    }
    if (wipeVault) {
      try {
        await deps.biometric.reset()
      } catch {
        // best effort
      }
      dispatch({ type: 'vault/reset' })
    }
    await finishRecovery()
  }

  async function logout(): Promise<void> {
    if (state.recovering) return
    statusSeq += 1
    dispatch({ type: 'recover/start' })
    dispatch({ type: 'notice/clear' })
    try {
      await deps.biometric.reset()
    } catch {
      // best effort
    }
    dispatch({ type: 'vault/reset' })
    await finishRecovery()
  }

  async function lockNow(): Promise<void> {
    if (
      state.phase !== 'idle' ||
      !state.enabled ||
      !state.hasSession ||
      state.recovering ||
      state.gate === 'locked' ||
      state.gate === 'blocked'
    ) {
      return
    }
    statusSeq += 1
    dispatch({ type: 'lock/now' })
    try {
      await deps.biometric.lock()
    } catch {
      // 原生 marker 清失败不影响 JS 门禁：gate 已是 locked。
    }
  }

  async function retryAfterBlock(): Promise<BiometricOutcome> {
    if (state.block === null) return verify()
    if (state.block.source === 'status') {
      await refreshStatus()
      if (state.block === null && state.gate === 'locked') {
        return verify()
      }
      const block = state.block
      return { ok: false, reason: block === null ? 'UNAVAILABLE' : verifyReasonForBlock(block) }
    }
    dispatch({ type: 'block/clear' })
    return verify()
  }

  function handleAppHidden(at = now()): void {
    if (!state.initialized) return
    dispatch({ type: 'app/hidden', now: at })
  }

  function handleAppVisible(at = now()): void {
    if (!state.initialized) return
    const wasUnlocked = state.unlocked
    const hadBackgroundedAt = state.backgroundedAt !== null
    dispatch({ type: 'app/visible', now: at, graceMs })
    if (hadBackgroundedAt && wasUnlocked && !state.unlocked && state.enabled) {
      // 超时重新上锁：清原生 marker，让 status / 下次验证保持一致。
      void deps.biometric.lock().catch(() => undefined)
    }
    if (hadBackgroundedAt && state.enabled) {
      void refreshStatus()
    }
  }

  function dismissNotice(): void {
    dispatch({ type: 'notice/clear' })
  }

  function openEnrollmentSettings(): Promise<BiometricOutcome> {
    return deps.biometric.openEnrollmentSettings()
  }

  function dispose(): void {
    unsubscribeSession?.()
    unsubscribeSession = null
    listeners.clear()
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    initialize,
    refreshStatus,
    enableLock,
    verify,
    disableLock,
    lockNow,
    useAnotherWay,
    logout,
    retryAfterBlock,
    handleAppHidden,
    handleAppVisible,
    dismissNotice,
    openEnrollmentSettings,
    dispose,
  }
}

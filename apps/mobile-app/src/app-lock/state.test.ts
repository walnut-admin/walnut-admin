import type { AppLockEvent, AppLockState } from './state'
import { describe, expect, it } from 'vitest'
import {
  blockFromStatus,
  canEnableLock,
  createInitialAppLockState,
  deriveGate,
  isBackgroundExpired,
  isGateVisible,
  isLockAvailable,
  reduceAppLockState,
  verifyReasonForBlock,
} from './state'
import { enabledBiometricStatus, makeBiometricStatus } from './test-helpers'

function booted(status = enabledBiometricStatus(), hasSession = true): AppLockState {
  return reduceAppLockState(createInitialAppLockState(), { type: 'boot', status, hasSession })
}

function apply(state: AppLockState, ...events: AppLockEvent[]): AppLockState {
  return events.reduce((current, event) => reduceAppLockState(current, event), state)
}

const T0 = 1_000_000

describe('门禁派生（deriveGate / 初始态）', () => {
  it('未初始化：gate=disabled，不显示锁屏', () => {
    const state = createInitialAppLockState()
    expect(state.initialized).toBe(false)
    expect(state.gate).toBe('disabled')
    expect(isGateVisible(state)).toBe(false)
    expect(deriveGate(state)).toBe('disabled')
  })

  it('已开启 + 有会话 + 未解锁 → locked；covered（切后台）立即盖住', () => {
    const state = booted()
    expect(state.gate).toBe('locked')
    expect(isGateVisible(state)).toBe(true)
    expect(deriveGate({ ...state, covered: true })).toBe('locked')
    expect(deriveGate({ ...state, unlocked: true })).toBe('unlocked')
    expect(deriveGate({ ...state, unlocked: true, covered: true })).toBe('locked')
  })

  it('recovering 优先于 unlocked / 会话状态 → blocked（恢复期继续遮挡）', () => {
    const state = booted()
    expect(deriveGate({ ...state, recovering: true, unlocked: true })).toBe('blocked')
    expect(deriveGate({ ...state, recovering: true, hasSession: false })).toBe('blocked')
  })

  it('block 优先于 unlocked → blocked', () => {
    const state = booted()
    expect(
      deriveGate({ ...state, unlocked: true, block: { reason: 'invalidated', source: 'prompt' } }),
    ).toBe('blocked')
  })
})

describe('冷启动 / 会话边界', () => {
  it('冷启动已开启 + 有会话：必锁（忽略原生 unlocked marker）', () => {
    const state = booted(enabledBiometricStatus({ unlocked: true, locked: false }))
    expect(state.gate).toBe('locked')
    expect(state.unlocked).toBe(false)
    expect(state.enabled).toBe(true)
    expect(state.initialized).toBe(true)
  })

  it('冷启动已开启但无会话：不显示锁屏（走登录页）；enabled 保留', () => {
    const state = booted(enabledBiometricStatus(), false)
    expect(state.gate).toBe('disabled')
    expect(state.enabled).toBe(true)
    expect(state.hasSession).toBe(false)
    expect(isGateVisible(state)).toBe(false)
  })

  it('冷启动未开启：disabled，不影响现有登录流程', () => {
    const state = booted(makeBiometricStatus(), true)
    expect(state.gate).toBe('disabled')
    expect(state.enabled).toBe(false)
    expect(state.unlocked).toBe(false)
  })

  it('未录入指纹的已开启锁：启动即 blocked(not_enrolled)', () => {
    const state = booted(
      enabledBiometricStatus({ enrolled: false, reason: 'NONE_ENROLLED', locked: true }),
      true,
    )
    expect(state.block).toEqual({ reason: 'not_enrolled', source: 'status' })
    expect(state.gate).toBe('blocked')
    expect(blockFromStatus(makeBiometricStatus())).toBeNull()
  })

  it('已有会话被清（401 / 失效）：重置解锁但保留 enabled；下次冷启动仍会锁', () => {
    let state = apply(booted(), { type: 'verify/success' })
    expect(state.gate).toBe('unlocked')
    state = reduceAppLockState(state, { type: 'session/changed', hasSession: false })
    expect(state.gate).toBe('disabled')
    expect(state.enabled).toBe(true)
    expect(state.unlocked).toBe(false)
    expect(state.block).toBeNull()
  })

  it('重新登录（session false→true）：本次视为已解锁，不立刻弹指纹；之后仍可被锁回', () => {
    let state = reduceAppLockState(booted(enabledBiometricStatus(), false), {
      type: 'session/changed',
      hasSession: true,
    })
    expect(state.gate).toBe('unlocked')
    expect(state.unlocked).toBe(true)

    // 新登录的会话：下一次后台超时仍要验证，证明不是永远放行。
    state = apply(
      state,
      { type: 'app/hidden', now: T0 },
      { type: 'app/visible', now: T0 + 30_001, graceMs: 30_000 },
    )
    expect(state.gate).toBe('locked')
  })

  it('session/changed 相同值不产生新状态', () => {
    const state = booted()
    expect(reduceAppLockState(state, { type: 'session/changed', hasSession: true })).toBe(state)
  })
})

describe('后台 / 回前台 grace', () => {
  it('边界：恰好 grace 仍免验，多 1ms 即过期；时钟回拨 fail-closed', () => {
    expect(isBackgroundExpired(T0, T0 + 30_000, 30_000)).toBe(false)
    expect(isBackgroundExpired(T0, T0 + 30_001, 30_000)).toBe(true)
    expect(isBackgroundExpired(T0, T0 - 1, 30_000)).toBe(true)
  })

  it('解锁后切后台立即 covered（gate locked）；grace 内回前台恢复 unlocked', () => {
    let state = apply(booted(), { type: 'verify/success' })
    expect(state.gate).toBe('unlocked')

    state = reduceAppLockState(state, { type: 'app/hidden', now: T0 })
    expect(state.covered).toBe(true)
    expect(state.backgroundedAt).toBe(T0)
    expect(state.gate).toBe('locked')
    expect(state.unlocked).toBe(true)

    state = reduceAppLockState(state, { type: 'app/visible', now: T0 + 30_000, graceMs: 30_000 })
    expect(state.covered).toBe(false)
    expect(state.backgroundedAt).toBeNull()
    expect(state.unlocked).toBe(true)
    expect(state.gate).toBe('unlocked')
  })

  it('后台超过 grace：回前台 locked，必须重新验证', () => {
    let state = apply(booted(), { type: 'verify/success' })
    state = apply(
      state,
      { type: 'app/hidden', now: T0 },
      { type: 'app/visible', now: T0 + 30_001, graceMs: 30_000 },
    )
    expect(state.unlocked).toBe(false)
    expect(state.covered).toBe(false)
    expect(state.gate).toBe('locked')
  })

  it('时钟回拨：按过期处理，重新锁', () => {
    let state = apply(booted(), { type: 'verify/success' })
    state = apply(
      state,
      { type: 'app/hidden', now: T0 + 100_000 },
      { type: 'app/visible', now: T0, graceMs: 30_000 },
    )
    expect(state.gate).toBe('locked')
    expect(state.unlocked).toBe(false)
  })

  it('未解锁时后台/回前台不改变锁定；重复 hidden 不覆盖起始时间', () => {
    let state = booted()
    state = apply(state, { type: 'app/hidden', now: T0 }, { type: 'app/hidden', now: T0 + 20_000 })
    expect(state.backgroundedAt).toBe(T0)
    // 回前台已超过从第一次后台算起的 grace → 仍 locked（本来就没解锁）。
    state = reduceAppLockState(state, { type: 'app/visible', now: T0 + 30_001, graceMs: 30_000 })
    expect(state.gate).toBe('locked')
    expect(state.backgroundedAt).toBeNull()
  })

  it('未开启 / 无会话 / 恢复中：切后台不 cover、不记时间', () => {
    expect(
      reduceAppLockState(booted(makeBiometricStatus(), true), { type: 'app/hidden', now: T0 })
        .covered,
    ).toBe(false)
    expect(
      reduceAppLockState(booted(enabledBiometricStatus(), false), { type: 'app/hidden', now: T0 })
        .covered,
    ).toBe(false)
    const recovering = apply(booted(), { type: 'recover/start' })
    expect(
      reduceAppLockState(recovering, { type: 'app/hidden', now: T0 }).backgroundedAt,
    ).toBeNull()
  })

  it('blocked 状态切后台回来仍 blocked（不因 grace 内回来就放行）', () => {
    let state = apply(booted(), { type: 'verify/failed', reason: 'LOCKOUT' })
    expect(state.gate).toBe('blocked')
    state = apply(
      state,
      { type: 'app/hidden', now: T0 },
      { type: 'app/visible', now: T0 + 1_000, graceMs: 30_000 },
    )
    expect(state.gate).toBe('blocked')
    expect(state.block?.reason).toBe('lockout')
  })
})

describe('enable / disable / verify 状态迁移', () => {
  it('enable 流程：start → success 后 enabled/unlocked/gate=unlocked', () => {
    let state = booted(makeBiometricStatus(), true)
    state = reduceAppLockState(state, { type: 'enable/start' })
    expect(state.phase).toBe('enabling')
    expect(state.gate).toBe('disabled')
    state = reduceAppLockState(state, { type: 'enable/success' })
    expect(state.phase).toBe('idle')
    expect(state.enabled).toBe(true)
    expect(state.unlocked).toBe(true)
    expect(state.gate).toBe('unlocked')
  })

  it('enable 失败（取消 / 无硬件）：保持 disabled，记录 lastReason；可再次尝试', () => {
    let state = reduceAppLockState(booted(makeBiometricStatus(), true), { type: 'enable/start' })
    state = reduceAppLockState(state, { type: 'enable/failed', reason: 'CANCELLED' })
    expect(state.enabled).toBe(false)
    expect(state.phase).toBe('idle')
    expect(state.lastReason).toBe('CANCELLED')
    expect(state.gate).toBe('disabled')

    state = reduceAppLockState(state, { type: 'enable/start' })
    expect(state.phase).toBe('enabling')
    state = reduceAppLockState(state, { type: 'enable/failed', reason: 'NO_HARDWARE' })
    expect(state.lastReason).toBe('NO_HARDWARE')
    expect(state.gate).toBe('disabled')
  })

  it('verify 成功 → unlocked；失败（取消）→ 留 locked 并记录原因，可重试', () => {
    let state = apply(booted(), { type: 'verify/start' })
    expect(state.phase).toBe('verifying')
    state = reduceAppLockState(state, { type: 'verify/failed', reason: 'CANCELLED' })
    expect(state.gate).toBe('locked')
    expect(state.block).toBeNull()
    expect(state.lastReason).toBe('CANCELLED')
    expect(state.phase).toBe('idle')

    state = reduceAppLockState(state, { type: 'verify/success' })
    expect(state.gate).toBe('unlocked')
    expect(state.unlocked).toBe(true)
    expect(state.lastReason).toBeNull()
  })

  it('lockout / lockout_permanent / invalidated → blocked + 对应原因', () => {
    const lockout = reduceAppLockState(booted(), { type: 'verify/failed', reason: 'LOCKOUT' })
    expect(lockout.gate).toBe('blocked')
    expect(lockout.block).toEqual({ reason: 'lockout', source: 'prompt' })
    expect(lockout.unlocked).toBe(false)

    const permanent = reduceAppLockState(booted(), {
      type: 'verify/failed',
      reason: 'LOCKOUT_PERMANENT',
    })
    expect(permanent.block?.reason).toBe('lockout_permanent')

    const invalidated = reduceAppLockState(booted(), {
      type: 'verify/failed',
      reason: 'INVALIDATED',
    })
    expect(invalidated.block).toEqual({ reason: 'invalidated', source: 'prompt' })
    expect(invalidated.gate).toBe('blocked')
  })

  it('非 fatal 的 verify 失败（HW_UNAVAILABLE / TIMEOUT / BUSY）不阻塞，只留 locked + 原因', () => {
    for (const reason of ['HW_UNAVAILABLE', 'TIMEOUT', 'BUSY', 'NOT_UNLOCKED', 'FAILED'] as const) {
      const state = reduceAppLockState(booted(), { type: 'verify/failed', reason })
      expect(state.gate).toBe('locked')
      expect(state.block).toBeNull()
      expect(state.lastReason).toBe(reason)
    }
  })

  it('fatal verify 原因映射到阻塞原因', () => {
    expect(
      reduceAppLockState(booted(), { type: 'verify/failed', reason: 'DECRYPT_FAILED' }).block
        ?.reason,
    ).toBe('corrupt')
    expect(
      reduceAppLockState(booted(), { type: 'verify/failed', reason: 'VERIFIER_MISMATCH' }).block
        ?.reason,
    ).toBe('corrupt')
    expect(
      reduceAppLockState(booted(), { type: 'verify/failed', reason: 'NOT_ENROLLED' }).block?.reason,
    ).toBe('not_enrolled')
  })

  it('verify 成功后再次 lock/now → locked；blocked 时 lock/now 不清阻塞', () => {
    let state = apply(booted(), { type: 'verify/success' })
    state = reduceAppLockState(state, { type: 'lock/now' })
    expect(state.gate).toBe('locked')
    expect(state.unlocked).toBe(false)

    const blocked = reduceAppLockState(booted(), { type: 'verify/failed', reason: 'LOCKOUT' })
    expect(reduceAppLockState(blocked, { type: 'lock/now' }).gate).toBe('blocked')
  })

  it('disable 成功 → disabled 并清 block/lastReason；disable 失败保持原状态', () => {
    let state = apply(booted(), { type: 'verify/success' })
    state = reduceAppLockState(state, { type: 'disable/start' })
    expect(state.phase).toBe('disabling')
    state = reduceAppLockState(state, { type: 'disable/failed', reason: 'FAILED' })
    expect(state.enabled).toBe(true)
    expect(state.phase).toBe('idle')

    state = reduceAppLockState(state, { type: 'disable/success' })
    expect(state.enabled).toBe(false)
    expect(state.unlocked).toBe(false)
    expect(state.gate).toBe('disabled')
    expect(state.block).toBeNull()
    expect(state.lastReason).toBeNull()
  })

  it('block/clear 只清阻塞，不清 enabled', () => {
    let state = reduceAppLockState(booted(), { type: 'verify/failed', reason: 'LOCKOUT' })
    state = reduceAppLockState(state, { type: 'block/clear' })
    expect(state.block).toBeNull()
    expect(state.enabled).toBe(true)
    expect(state.gate).toBe('locked')
  })
})

describe('status 刷新', () => {
  it('已解锁时发现指纹被清空 → blocked + 重新上锁', () => {
    let state = apply(booted(), { type: 'verify/success' })
    state = reduceAppLockState(state, {
      type: 'status/refreshed',
      status: enabledBiometricStatus({ enrolled: false, reason: 'NONE_ENROLLED' }),
    })
    expect(state.gate).toBe('blocked')
    expect(state.block?.reason).toBe('not_enrolled')
    expect(state.unlocked).toBe(false)
  })

  it('重新录入后刷新：status block 清除，回到 locked（仍需 verify）', () => {
    let state = booted(enabledBiometricStatus({ enrolled: false, reason: 'NONE_ENROLLED' }))
    expect(state.gate).toBe('blocked')
    state = reduceAppLockState(state, {
      type: 'status/refreshed',
      status: enabledBiometricStatus(),
    })
    expect(state.block).toBeNull()
    expect(state.gate).toBe('locked')
    expect(state.unlocked).toBe(false)
  })

  it('prompt lockout 阻塞不会被普通 status 刷新清掉', () => {
    let state = reduceAppLockState(booted(), { type: 'verify/failed', reason: 'LOCKOUT' })
    state = reduceAppLockState(state, {
      type: 'status/refreshed',
      status: enabledBiometricStatus(),
    })
    expect(state.block?.reason).toBe('lockout')
    expect(state.gate).toBe('blocked')
  })

  it('status 显示原生锁已关闭 → 回到 disabled 并清锁状态', () => {
    let state = apply(booted(), { type: 'verify/success' })
    state = reduceAppLockState(state, {
      type: 'status/refreshed',
      status: makeBiometricStatus({ enabled: false }),
    })
    expect(state.enabled).toBe(false)
    expect(state.gate).toBe('disabled')
    expect(state.unlocked).toBe(false)
  })
})

describe('恢复 / 登出 / notice', () => {
  it('recover 流程：blocked 遮罩 → 会话清空仍保持 → recover/end 回 disabled', () => {
    let state = apply(booted(), { type: 'verify/failed', reason: 'INVALIDATED' })
    state = apply(
      state,
      { type: 'recover/start' },
      { type: 'notice/set', text: '指纹已变更' },
      { type: 'vault/reset' },
      { type: 'session/changed', hasSession: false },
    )
    expect(state.recovering).toBe(true)
    expect(state.gate).toBe('blocked')
    expect(state.enabled).toBe(false)
    expect(state.notice).toBe('指纹已变更')

    state = reduceAppLockState(state, { type: 'recover/end' })
    expect(state.recovering).toBe(false)
    expect(state.gate).toBe('disabled')
    expect(state.notice).toBe('指纹已变更')
  })

  it('notice：set / clear / 新登录 / enable 成功会清掉', () => {
    let state = apply(booted(enabledBiometricStatus(), false), {
      type: 'notice/set',
      text: '请重新登录',
    })
    expect(state.notice).toBe('请重新登录')
    state = reduceAppLockState(state, { type: 'session/changed', hasSession: true })
    expect(state.notice).toBeNull()
  })

  it('vault/reset 不清 recovering（恢复顺序由 controller 控制）', () => {
    const state = apply(booted(), { type: 'recover/start' }, { type: 'vault/reset' })
    expect(state.recovering).toBe(true)
    expect(state.gate).toBe('blocked')
    expect(state.enabled).toBe(false)
  })
})

describe('设置页辅助选择器与 block→reason 映射', () => {
  it('canEnableLock 需要 initialized + 有会话 + 未开启 + 强生物识别可用', () => {
    expect(canEnableLock(booted(makeBiometricStatus(), true))).toBe(true)
    expect(canEnableLock(booted(makeBiometricStatus(), false))).toBe(false)
    expect(canEnableLock(booted(enabledBiometricStatus(), true))).toBe(false)
    expect(
      canEnableLock(
        booted(makeBiometricStatus({ enrolled: false, reason: 'NONE_ENROLLED' }), true),
      ),
    ).toBe(false)
    expect(canEnableLock(createInitialAppLockState())).toBe(false)
  })

  it('isLockAvailable 只读 status 能力', () => {
    expect(isLockAvailable(booted(makeBiometricStatus(), false))).toBe(true)
    expect(isLockAvailable(booted(makeBiometricStatus({ deviceSecure: false }), false))).toBe(false)
  })

  it('verifyReasonForBlock 覆盖所有阻塞原因', () => {
    expect(verifyReasonForBlock({ reason: 'lockout', source: 'prompt' })).toBe('LOCKOUT')
    expect(verifyReasonForBlock({ reason: 'lockout_permanent', source: 'prompt' })).toBe(
      'LOCKOUT_PERMANENT',
    )
    expect(verifyReasonForBlock({ reason: 'invalidated', source: 'prompt' })).toBe('INVALIDATED')
    expect(verifyReasonForBlock({ reason: 'corrupt', source: 'prompt' })).toBe('DECRYPT_FAILED')
    expect(verifyReasonForBlock({ reason: 'not_enrolled', source: 'status' })).toBe('NONE_ENROLLED')
    expect(verifyReasonForBlock({ reason: 'device_not_secure', source: 'status' })).toBe(
      'DEVICE_NOT_SECURE',
    )
    expect(verifyReasonForBlock({ reason: 'unavailable', source: 'status' })).toBe('UNAVAILABLE')
    expect(verifyReasonForBlock({ reason: 'unknown', source: 'prompt' })).toBe('FAILED')
  })
})

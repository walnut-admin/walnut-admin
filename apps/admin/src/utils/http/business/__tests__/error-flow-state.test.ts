import { describeSessionEndNotice } from '@walnut/error-presentation'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearAccountLockState,
  clearLoginNotice,
  consumeLoginNotice,
  loginNoticePriority,
  peekLoginNotice,
  readAccountLockState,
  rememberAccountLockState,
  rememberLoginNotice,
  resetErrorFlowState,
  shouldUpgradeLoginNotice,
  subscribeAccountLockState,
  subscribeLoginNotice,
} from '../error-flow-state'
import { loginNoticeFromSessionEnd } from '../error-presentation'

/**
 * F5：登录页原因 banner 的优先级 / 一次性语义。
 *
 * socket `FORCE_QUIT` / 倒计时结束只能给通用 forceQuit 文案（低优先级）；40109 duplicateAuth、
 * 40121 clientMismatch、40102 revokeReason 等更具体原因（高优先级）不得被它覆盖，反过来可以
 * 覆盖通用提示（覆盖 FORCE_QUIT 与 HTTP 终态响应的两种到达顺序）。
 */

function sessionNotice(meta: Record<string, unknown> | undefined, code: number) {
  return loginNoticeFromSessionEnd(describeSessionEndNotice(meta, code))
}

function forceQuitNotice() {
  return loginNoticeFromSessionEnd(describeSessionEndNotice({ revokeReason: 'forceQuitOnline' }))
}

beforeEach(() => {
  resetErrorFlowState()
})

describe('loginNoticePriority：具体度分级', () => {
  it('通用强制下线（forceQuitOnline / forceQuitOffline）低优先级；具体终态 / 设备页原因高优先级', () => {
    expect(loginNoticePriority(forceQuitNotice())).toBe(1)
    expect(
      loginNoticePriority(
        loginNoticeFromSessionEnd(describeSessionEndNotice({ revokeReason: 'forceQuitOffline' })),
      ),
    ).toBe(1)

    for (const code of [40109, 40121, 40123, 40124, 40127]) {
      expect(loginNoticePriority(sessionNotice(undefined, code)), String(code)).toBe(2)
    }
    expect(
      loginNoticePriority(
        loginNoticeFromSessionEnd(
          describeSessionEndNotice({ revokeReason: 'userKickOther' }, 40102),
        ),
      ),
    ).toBe(2)
    expect(
      loginNoticePriority(
        loginNoticeFromSessionEnd(
          describeSessionEndNotice({ revokeReason: 'deviceBanned' }, 40102),
          'device-blocked',
        ),
      ),
    ).toBe(2)
  })
})

describe('rememberLoginNotice：通用 forceQuit 不覆盖更具体的待消费原因（F5）', () => {
  it.each([
    [40109, 'duplicateAuth'],
    [40121, 'clientMismatch'],
    [40123, 'absoluteExpired'],
    [40124, 'rtReuse'],
    [40127, 'signKeyRevoked'],
  ])('先写入 %i（%s）→ FORCE_QUIT 的 forceQuitOnline 不覆盖', (code, reason) => {
    const specific = sessionNotice(undefined, code)
    rememberLoginNotice(specific)
    expect(peekLoginNotice()).toBe(specific)

    rememberLoginNotice(forceQuitNotice())

    expect(peekLoginNotice()).toBe(specific)
    expect(peekLoginNotice()).toMatchObject({ kind: 'session-end', reason })
  })

  it('40102 + 具体 revokeReason（userKickOther / credentialChanged / 角色停用）不被通用 forceQuit 覆盖', () => {
    for (const [revokeReason, reason] of [
      ['userKickOther', 'userKickOther'],
      ['updatePass', 'credentialChanged'],
      ['currentRoleBanned', 'currentRoleBanned'],
      ['currentUserBanned', 'currentUserBanned'],
      ['deviceHighRisk', 'deviceHighRisk'],
      ['versionUpgrade', 'versionUpgrade'],
    ] as const) {
      resetErrorFlowState()
      const specific = sessionNotice({ revokeReason }, 40102)
      rememberLoginNotice(specific)
      rememberLoginNotice(forceQuitNotice())
      expect(peekLoginNotice(), revokeReason).toBe(specific)
      expect(peekLoginNotice()?.reason).toBe(reason)
    }
  })

  it('设备页退出原因（高优先级）不被通用 forceQuit 覆盖', () => {
    const deviceNotice = loginNoticeFromSessionEnd(
      describeSessionEndNotice({ revokeReason: 'deviceBanned' }, 40102),
      'device-blocked',
    )
    rememberLoginNotice(deviceNotice)
    rememberLoginNotice(forceQuitNotice())
    expect(peekLoginNotice()).toBe(deviceNotice)
  })

  it('反序：先有通用 forceQuit 提示、后到具体原因 → 具体原因覆盖通用提示', () => {
    rememberLoginNotice(forceQuitNotice())
    expect(peekLoginNotice()?.reason).toBe('forceQuitOnline')

    const specific = sessionNotice(undefined, 40109)
    rememberLoginNotice(specific)

    expect(peekLoginNotice()).toBe(specific)
    expect(peekLoginNotice()).toMatchObject({ reason: 'duplicateAuth' })
  })

  it('40102 + forceQuitOnline（同为通用原因）保持强制下线提示；重复写入幂等', () => {
    const fromRefresh = sessionNotice({ revokeReason: 'forceQuitOnline' }, 40102)
    rememberLoginNotice(fromRefresh)
    rememberLoginNotice(forceQuitNotice())
    rememberLoginNotice(forceQuitNotice())

    expect(peekLoginNotice()).toMatchObject({
      reason: 'forceQuitOnline',
      fallbackTitle: '已被强制下线',
    })
    expect(peekLoginNotice()).toEqual(fromRefresh)
  })

  it('真正强制下线（此前没有任何 notice）→ forceQuitOnline 正常提示', () => {
    rememberLoginNotice(forceQuitNotice())
    expect(peekLoginNotice()).toMatchObject({
      kind: 'session-end',
      reason: 'forceQuitOnline',
      fallbackTitle: '已被强制下线',
      fallbackMessage: '您已被管理员强制下线，请重新登录。',
    })
  })

  it('显式 preserveMoreSpecific:false 时允许后写覆盖（逃生口）', () => {
    const specific = sessionNotice(undefined, 40109)
    rememberLoginNotice(specific)
    rememberLoginNotice(forceQuitNotice(), { preserveMoreSpecific: false })
    expect(peekLoginNotice()?.reason).toBe('forceQuitOnline')
  })
})

describe('once / 清态 / 幂等', () => {
  it('consume 一次性：具体原因被消费后清空；再次 consume null；新事件重新写入通用 forceQuit', () => {
    const specific = sessionNotice(undefined, 40121)
    rememberLoginNotice(specific)
    expect(consumeLoginNotice()).toBe(specific)
    expect(peekLoginNotice()).toBeNull()
    expect(consumeLoginNotice()).toBeNull()

    rememberLoginNotice(forceQuitNotice())
    expect(peekLoginNotice()?.reason).toBe('forceQuitOnline')
  })

  it('clearLoginNotice / rememberLoginNotice(null) / resetErrorFlowState 均清空', () => {
    rememberLoginNotice(sessionNotice(undefined, 40109))
    clearLoginNotice()
    expect(peekLoginNotice()).toBeNull()

    rememberLoginNotice(sessionNotice(undefined, 40109))
    rememberLoginNotice(null)
    expect(peekLoginNotice()).toBeNull()

    rememberLoginNotice(sessionNotice(undefined, 40109))
    resetErrorFlowState()
    expect(peekLoginNotice()).toBeNull()
  })

  it('高优先级重复写入幂等（40109 多次到达仍是同一个 duplicateAuth 原因，内容不变）', () => {
    rememberLoginNotice(sessionNotice(undefined, 40109))
    const first = peekLoginNotice()
    rememberLoginNotice(sessionNotice(undefined, 40109))
    expect(peekLoginNotice()).toEqual(first)
    expect(peekLoginNotice()?.reason).toBe('duplicateAuth')
  })
})

describe('accountLockState 订阅（/lock 40118 banner 响应式）', () => {
  it('remember / clear / reset 通知订阅者最新状态；取消订阅后不再收到', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeAccountLockState(listener)

    rememberAccountLockState({ code: 40118 })
    expect(readAccountLockState()).toEqual({ code: 40118 })
    expect(listener).toHaveBeenLastCalledWith({ code: 40118 })

    clearAccountLockState()
    expect(readAccountLockState()).toBeNull()
    expect(listener).toHaveBeenLastCalledWith(null)

    rememberAccountLockState({ code: 40118 })
    resetErrorFlowState()
    expect(readAccountLockState()).toBeNull()
    expect(listener).toHaveBeenLastCalledWith(null)
    expect(listener).toHaveBeenCalledTimes(4)

    unsubscribe()
    rememberAccountLockState({ code: 40118 })
    expect(listener).toHaveBeenCalledTimes(4)
    expect(readAccountLockState()).toEqual({ code: 40118 })
  })

  it('订阅回调抛错不影响状态写入 / 其它订阅者（banner 订阅失败不阻断 40118 流程）', () => {
    const bad = vi.fn(() => {
      throw new Error('listener failed')
    })
    const good = vi.fn()
    const unsubscribeBad = subscribeAccountLockState(bad)
    const unsubscribeGood = subscribeAccountLockState(good)

    expect(() => rememberAccountLockState({ code: 40118 })).not.toThrow()
    expect(readAccountLockState()).toEqual({ code: 40118 })
    expect(good).toHaveBeenCalledWith({ code: 40118 })

    unsubscribeBad()
    unsubscribeGood()
  })

  it('listener 拿到副本：外部改返回值不会污染内存状态', () => {
    let received: { code: number } | null = null
    const unsubscribe = subscribeAccountLockState((state) => {
      received = state as { code: number } | null
    })
    rememberAccountLockState({ code: 40118 })
    received!.code = 40000
    expect(readAccountLockState()).toEqual({ code: 40118 })
    unsubscribe()
  })
})

describe('loginNotice 订阅 / 迟到原因升级（登录页已挂载）', () => {
  it('shouldUpgradeLoginNotice：null→任意；通用→具体升级；具体→通用 / 同级不降级', () => {
    const genericForce = forceQuitNotice()
    const generic = sessionNotice(undefined, 40102)
    const specific = sessionNotice({ revokeReason: 'userKickOther' }, 40102)

    expect(shouldUpgradeLoginNotice(null, genericForce)).toBe(true)
    expect(shouldUpgradeLoginNotice(null, null)).toBe(false)
    expect(shouldUpgradeLoginNotice(genericForce, specific)).toBe(true)
    expect(shouldUpgradeLoginNotice(specific, genericForce)).toBe(false)
    expect(shouldUpgradeLoginNotice(specific, generic)).toBe(false)
    expect(shouldUpgradeLoginNotice(specific, specific)).toBe(false)
    // 同级具体原因也不互相覆盖（先展示的原因保持稳定）。
    expect(
      shouldUpgradeLoginNotice(sessionNotice(undefined, 40109), sessionNotice(undefined, 40121)),
    ).toBe(false)
  })

  it('remember 通知；低优先级被拒不通知；consume / clear / reset 通知 null；取消订阅后停止', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeLoginNotice(listener)
    const specific = sessionNotice(undefined, 40109)

    rememberLoginNotice(specific)
    expect(listener).toHaveBeenLastCalledWith(specific)
    expect(listener).toHaveBeenCalledTimes(1)

    // 低优先级 forceQuit 被全局优先级拒绝 → 不通知（已展示的具体原因不被降级）。
    rememberLoginNotice(forceQuitNotice())
    expect(listener).toHaveBeenCalledTimes(1)

    expect(consumeLoginNotice()).toBe(specific)
    expect(listener).toHaveBeenLastCalledWith(null)
    expect(listener).toHaveBeenCalledTimes(2)

    rememberLoginNotice(forceQuitNotice())
    expect(listener).toHaveBeenCalledTimes(3)
    clearLoginNotice()
    expect(listener).toHaveBeenLastCalledWith(null)
    expect(listener).toHaveBeenCalledTimes(4)

    rememberLoginNotice(specific)
    resetErrorFlowState()
    expect(listener).toHaveBeenLastCalledWith(null)
    expect(listener).toHaveBeenCalledTimes(6)

    unsubscribe()
    rememberLoginNotice(specific)
    expect(listener).toHaveBeenCalledTimes(6)
  })

  it('订阅回调抛错不影响 notice 写入 / 其它订阅者', () => {
    const bad = subscribeLoginNotice(() => {
      throw new Error('listener failed')
    })
    const good = vi.fn()
    const unsubscribeGood = subscribeLoginNotice(good)

    expect(() => rememberLoginNotice(sessionNotice(undefined, 40109))).not.toThrow()
    expect(peekLoginNotice()?.reason).toBe('duplicateAuth')
    expect(good).toHaveBeenCalledTimes(1)

    bad()
    unsubscribeGood()
  })
})

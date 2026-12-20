import { describeSessionEndNotice } from '@walnut/error-presentation'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearLoginNotice,
  consumeLoginNotice,
  loginNoticePriority,
  peekLoginNotice,
  rememberLoginNotice,
  resetErrorFlowState,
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

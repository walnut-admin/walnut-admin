import { describeSessionEndNotice } from '@walnut/error-presentation'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { peekLoginNotice, rememberLoginNotice, resetErrorFlowState } from '../error-flow-state'
import { loginNoticeFromSessionEnd } from '../error-presentation'
import {
  rememberSessionEndNoticeBeforeRevoke,
  revokeAdminServerSession,
} from '../session-end-revoke'

/**
 * F5（端到端时序）：40109 / 40121 的 `revoke=true` 终态在撤销服务端会话**之前**先落具体原因。
 *
 * 真实时序：endSession.revoke → 服务端 revokeSession → AUTH_SESSION_REVOKED → kick socket 推
 * FORCE_QUIT。FORCE_QUIT 可能先于 signout HTTP 响应到达并触发本地 Signout(false) 清 AT，
 * 使 endSession 的陈旧守卫判 stale、跳过 onSessionExpired。因此具体原因不能只靠 onSessionExpired。
 */

const mocks = vi.hoisted(() => ({
  signoutAPI: vi.fn(async (_config?: unknown) => undefined),
}))

vi.mock('@/api/auth', () => ({ signoutAPI: mocks.signoutAPI }))

function forceQuitNotice() {
  return loginNoticeFromSessionEnd(describeSessionEndNotice({ revokeReason: 'forceQuitOnline' }))
}

beforeEach(() => {
  resetErrorFlowState()
  mocks.signoutAPI.mockReset()
  mocks.signoutAPI.mockResolvedValue(undefined)
})

describe('rememberSessionEndNoticeBeforeRevoke：撤销前预记 code-specific 原因', () => {
  it.each([
    [40109, 'duplicateAuth', '已结束本设备旧会话，请重新登录。'],
    [40121, 'clientMismatch', '登录端与会话不匹配，请使用正确的客户端重新登录。'],
  ] as const)('%i → 立刻记录 %s（不依赖 onSessionExpired）', (code, reason, fallbackMessage) => {
    rememberSessionEndNoticeBeforeRevoke({ code })
    expect(peekLoginNotice()).toMatchObject({
      kind: 'session-end',
      reason,
      fallbackMessage,
    })

    // 服务端 kick 推来的 FORCE_QUIT 紧接着到达：通用提示（低优先级）不得覆盖。
    rememberLoginNotice(forceQuitNotice())
    expect(peekLoginNotice()).toMatchObject({ kind: 'session-end', reason })
  })

  it('反序（FORCE_QUIT 已先写入通用提示）→ 预记具体原因覆盖通用提示', () => {
    rememberLoginNotice(forceQuitNotice())
    rememberSessionEndNoticeBeforeRevoke({ code: 40109 })
    expect(peekLoginNotice()).toMatchObject({
      kind: 'session-end',
      reason: 'duplicateAuth',
      fallbackTitle: '会话已结束',
    })
  })

  it('裸 401（once=false，非登录页终态）不产生 banner，保持原行为', () => {
    rememberSessionEndNoticeBeforeRevoke({ code: 401 })
    expect(peekLoginNotice()).toBeNull()

    rememberLoginNotice(forceQuitNotice())
    rememberSessionEndNoticeBeforeRevoke({ code: 401 })
    expect(peekLoginNotice()?.reason).toBe('forceQuitOnline')
  })

  it('40102 + deviceBanned（设备页路径）不落登录 banner；40102 + 具体 revokeReason 落具体原因', () => {
    rememberSessionEndNoticeBeforeRevoke({ code: 40102, meta: { revokeReason: 'deviceBanned' } })
    expect(peekLoginNotice()).toBeNull()

    rememberSessionEndNoticeBeforeRevoke({ code: 40102, meta: { revokeReason: 'userKickOther' } })
    expect(peekLoginNotice()).toMatchObject({
      kind: 'session-end',
      reason: 'userKickOther',
      fallbackTitle: '已在其他设备登录',
    })
  })

  it('幂等：重复预记同一 code 不改变内容；具体原因不被后到的通用提示替换', () => {
    rememberSessionEndNoticeBeforeRevoke({ code: 40121 })
    const first = peekLoginNotice()
    rememberSessionEndNoticeBeforeRevoke({ code: 40121 })
    expect(peekLoginNotice()).toEqual(first)

    rememberLoginNotice(forceQuitNotice())
    rememberLoginNotice(forceQuitNotice())
    expect(peekLoginNotice()).toEqual(first)
  })
})

describe('revokeAdminServerSession：先记原因再发 signout（F5 真实 revoke 端口）', () => {
  it.each([
    [40109, 'duplicate-auth', 'duplicateAuth'],
    [40121, 'client-mismatch', 'clientMismatch'],
  ] as const)(
    '%i：signoutAPI 尚未返回时 notice 已是 %s；FORCE_QUIT 在 revoke 期间到达也不覆盖',
    async (code, reason, noticeReason) => {
      mocks.signoutAPI.mockImplementation(async () => {
        // 模拟服务端 revokeSession → kick socket → FORCE_QUIT 在 HTTP 响应前到达。
        expect(peekLoginNotice()).toMatchObject({ reason: noticeReason })
        rememberLoginNotice(forceQuitNotice())
      })

      await revokeAdminServerSession({
        reason: reason as never,
        revoke: true,
        code,
        msg: `msg-${code}`,
      })

      expect(mocks.signoutAPI).toHaveBeenCalledOnce()
      expect(mocks.signoutAPI).toHaveBeenCalledWith(
        expect.objectContaining({
          _duplicateAuthRetried: true,
          _walnut: {
            policy: { endSession: 'none', notify: 'none' },
          },
        }),
      )
      expect(peekLoginNotice()).toMatchObject({ kind: 'session-end', reason: noticeReason })
    },
  )

  it('revoke 请求失败（离线 / 5xx）仍保留预记原因；异常原样抛出由 endSession best-effort 捕获', async () => {
    mocks.signoutAPI.mockRejectedValue(new Error('network down'))
    await expect(
      revokeAdminServerSession({ reason: 'duplicate-auth', revoke: true, code: 40109 }),
    ).rejects.toThrow('network down')
    expect(peekLoginNotice()).toMatchObject({ reason: 'duplicateAuth' })
  })

  it('裸 401：revoke 前不落 banner（与 onSessionExpired 的 once 判定一致）', async () => {
    await revokeAdminServerSession({ reason: 'unauthenticated', revoke: true, code: 401 })
    expect(mocks.signoutAPI).toHaveBeenCalledOnce()
    expect(peekLoginNotice()).toBeNull()
  })
})

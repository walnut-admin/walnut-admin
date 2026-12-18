import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'
import { AuthAuditService } from '@walnut-server/auth'
import { describe, expect, it, vi } from 'vitest'
import { SysUserMeController } from '../user.me.controller'

/**
 * AUTH-SEC-04：自助角色 / 角色模式切换必须留下 auth audit（成功与失败均留痕）。
 * 审计旁路只记标识与前后值，不得携带 token / PII；emit 自身吞异常，不影响切换主流程。
 */
function actor(
  patch: Partial<IWalnutAdminAccessTokenPayload> = {},
): IWalnutAdminAccessTokenPayload {
  return {
    sid: 'sid-1',
    userName: 'it-user',
    userId: '00000000-0000-4000-8000-000000000001',
    roleIds: ['role-a'],
    roleNames: ['developer'],
    currentRole: 'role-a',
    roleMode: 'switchable',
    currentRoleName: 'developer',
    realm: 'admin',
    ct: 'admin-web',
    mfaSetup: true,
    mfaVerified: true,
    ...patch,
  }
}

function createHarness() {
  const switchRole = vi.fn()
  const switchRoleMode = vi.fn()
  const audit = new AuthAuditService()
  const emitSpy = vi.spyOn(audit, 'emit')
  const controller = new SysUserMeController({ switchRole, switchRoleMode } as never, audit)
  return { controller, switchRole, switchRoleMode, audit, emitSpy }
}

describe('user.me 角色 / roleMode 切换审计：成功与失败均留痕', () => {
  it('switchRole 成功：事件带 actor/session/realm/ct 与 from→to roleId', async () => {
    const h = createHarness()
    h.switchRole.mockResolvedValueOnce({ currentRole: 'role-b' })

    await expect(h.controller.switchRole(actor(), 'role-b')).resolves.toBe(true)

    expect(h.switchRole).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000001', 'role-b')
    expect(h.emitSpy).toHaveBeenCalledTimes(1)
    expect(h.emitSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'role_switch',
        outcome: 'success',
        userId: '00000000-0000-4000-8000-000000000001',
        actorId: '00000000-0000-4000-8000-000000000001',
        realm: 'admin',
        clientType: 'admin-web',
        sessionId: 'sid-1',
        reason: 'role_switch',
        meta: {
          fromRoleId: 'role-a',
          toRoleId: 'role-b',
          requestedRoleId: 'role-b',
        },
      }),
    )
    const event = h.emitSpy.mock.calls[0]?.[0]
    expect(JSON.stringify(event)).not.toMatch(/token|secret|password/i)
  })

  it('switchRole 失败（目标不在 junction 等）：failure 事件留痕并原样抛出', async () => {
    const h = createHarness()
    const error = new Error('role not bound to user')
    h.switchRole.mockRejectedValueOnce(error)

    await expect(h.controller.switchRole(actor(), 'role-x')).rejects.toBe(error)

    expect(h.emitSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'role_switch',
        outcome: 'failure',
        userId: '00000000-0000-4000-8000-000000000001',
        actorId: '00000000-0000-4000-8000-000000000001',
        sessionId: 'sid-1',
        meta: {
          fromRoleId: 'role-a',
          requestedRoleId: 'role-x',
          errorName: 'Error',
        },
      }),
    )
  })

  it('switchRoleMode 成功 / 失败均产生 role_mode_switch 事件（from→to roleMode）', async () => {
    const h = createHarness()
    h.switchRoleMode.mockResolvedValueOnce({ roleMode: 'combinable' })
    await expect(h.controller.switchRoleMode(actor(), 'combinable')).resolves.toBe(true)
    expect(h.emitSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        type: 'role_mode_switch',
        outcome: 'success',
        meta: {
          fromRoleMode: 'switchable',
          toRoleMode: 'combinable',
          requestedRoleMode: 'combinable',
        },
      }),
    )

    const error = new Error('redis down')
    h.switchRoleMode.mockRejectedValueOnce(error)
    await expect(h.controller.switchRoleMode(actor(), 'combinable')).rejects.toBe(error)
    expect(h.emitSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        type: 'role_mode_switch',
        outcome: 'failure',
        meta: {
          fromRoleMode: 'switchable',
          requestedRoleMode: 'combinable',
          errorName: 'Error',
        },
      }),
    )

    expect(h.audit.getMetricsSnapshot()).toEqual({
      total: 2,
      byType: { role_mode_switch: 2 },
      byOutcome: { success: 1, failure: 1 },
    })
  })
})

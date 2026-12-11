import type { ExecutionContext } from '@nestjs/common'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import { Role } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminGuardVisitorDeny } from '../visitor.guard'

/**
 * P1（安全复审）：visitor deny 必须与 permission/role guard 同口径 —— `effectiveRoleMode`
 * + effective currentRoleName，不再看 AT/用户行值。
 *
 * 击穿面：默认 GLOBAL=COMBINE 下 junction=[visitor, admin]、currentRole=visitor 的用户，
 * permission/role guard 按全角色放行，visitor guard 却按行值 SWITCH+visitor 拒绝（口径
 * 不一致）；反过来也不能把「effective 非 visitor」的用户挡在 `/system/menu/tree` 外。
 */

function createContext(user: Record<string, unknown> | null): ExecutionContext {
  const request = { user, headers: {}, body: {}, query: {} }
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => function visitorGuardSpecHandler() {},
    getClass: () => class VisitorGuardSpecController {},
  } as unknown as ExecutionContext
}

function makeProvider(snapshot: {
  effectiveRoleMode: string
  currentRoleName: string
  roleNames?: string[]
}) {
  return {
    getRoles: vi.fn(async () => ({
      roleIds: ['role-visitor'],
      roleNames: snapshot.roleNames ?? [snapshot.currentRoleName],
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      effectiveRoleMode: snapshot.effectiveRoleMode,
      currentRole: 'role-visitor',
      currentRoleName: snapshot.currentRoleName,
      mfaSetup: true,
      realm: 'admin',
    })),
    getPermissions: vi.fn(async () => []),
    getDataScope: vi.fn(),
  }
}

const SWITCH_VISITOR_USER = {
  userId: 'visitor-1',
  roleMode: WalnutAdminConstRoleMode.SWITCH,
  currentRoleName: Role.VISITOR,
  roleNames: [Role.VISITOR, Role.ADMIN],
}

describe('visitor guard：effectiveRoleMode 口径（P1）', () => {
  it('未登录 → 放行（交 JWT 守卫处理）', async () => {
    const guard = new WalnutAdminGuardVisitorDeny()
    await expect(guard.canActivate(createContext(null))).resolves.toBe(true)
  })

  it('无端口（最小上下文）：回退行值，SWITCH + visitor ⇒ 40105', async () => {
    const guard = new WalnutAdminGuardVisitorDeny()
    await expect(guard.canActivate(createContext(SWITCH_VISITOR_USER))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
  })

  it('global=COMBINE + 行值 SWITCH + [visitor,admin] + current=visitor ⇒ 放行（全角色生效）', async () => {
    const provider = makeProvider({
      effectiveRoleMode: WalnutAdminConstRoleMode.COMBINE,
      currentRoleName: Role.VISITOR,
      roleNames: [Role.VISITOR, Role.ADMIN],
    })
    const guard = new WalnutAdminGuardVisitorDeny(provider as never)

    await expect(guard.canActivate(createContext(SWITCH_VISITOR_USER))).resolves.toBe(true)
    expect(provider.getRoles).toHaveBeenCalledWith('visitor-1', undefined, undefined)
  })

  it('effective COMBINE 且集合只有 visitor ⇒ 40105（访客只读身份）', async () => {
    const provider = makeProvider({
      effectiveRoleMode: WalnutAdminConstRoleMode.COMBINE,
      currentRoleName: Role.VISITOR,
      roleNames: [Role.VISITOR],
    })
    const guard = new WalnutAdminGuardVisitorDeny(provider as never)

    await expect(guard.canActivate(createContext(SWITCH_VISITOR_USER))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
  })

  it('effective SWITCH + current=visitor ⇒ 40105（合法 visitor 仍拒绝菜单树）', async () => {
    const provider = makeProvider({
      effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRoleName: Role.VISITOR,
    })
    const guard = new WalnutAdminGuardVisitorDeny(provider as never)

    await expect(guard.canActivate(createContext(SWITCH_VISITOR_USER))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
  })

  it('effective SWITCH + current=admin ⇒ 放行（不受 junction 里的 visitor 影响）', async () => {
    const provider = makeProvider({
      effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRoleName: Role.ADMIN,
      roleNames: [Role.ADMIN],
    })
    const guard = new WalnutAdminGuardVisitorDeny(provider as never)

    await expect(guard.canActivate(createContext(SWITCH_VISITOR_USER))).resolves.toBe(true)
  })

  it('授权端口异常 ⇒ fail-closed 40105（无法判定时不开放菜单树）', async () => {
    const provider = makeProvider({
      effectiveRoleMode: WalnutAdminConstRoleMode.COMBINE,
      currentRoleName: Role.ADMIN,
    })
    provider.getRoles.mockRejectedValueOnce(new Error('authz unavailable'))
    const guard = new WalnutAdminGuardVisitorDeny(provider as never)

    await expect(guard.canActivate(createContext(SWITCH_VISITOR_USER))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
  })
})

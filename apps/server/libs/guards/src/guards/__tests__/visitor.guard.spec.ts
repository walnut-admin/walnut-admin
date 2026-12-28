import type { ExecutionContext } from '@nestjs/common'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import { Role } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminGuardVisitorDeny } from '../visitor.guard'

/**
 * visitor deny（`@VisitorDeny`）必须与 permission/role guard 同口径 —— 只读角色由
 * 显式属性 `readOnlyOnly`（有效选择非空且全为 is_read_only）判定，不再看角色名 / AT 行值。
 * 有效集合含可写角色（COMBINE）时放行；只读集合拒绝；无端口时 fail-closed。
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
  readOnlyOnly: boolean
}) {
  return {
    getRoles: vi.fn(async () => ({
      roleIds: ['role-1'],
      roleNames: snapshot.roleNames ?? [snapshot.currentRoleName],
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      effectiveRoleMode: snapshot.effectiveRoleMode,
      currentRole: 'role-1',
      currentRoleName: snapshot.currentRoleName,
      mfaSetup: true,
      hasSuper: false,
      readOnlyOnly: snapshot.readOnlyOnly,
      requiresMfa: true,
      readOnlyRoleIds: snapshot.readOnlyOnly ? ['role-1'] : [],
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

describe('visitor guard：显式只读属性口径', () => {
  it('未登录 → 放行（交 JWT 守卫处理）', async () => {
    const guard = new WalnutAdminGuardVisitorDeny()
    await expect(guard.canActivate(createContext(null))).resolves.toBe(true)
  })

  it('无端口（最小上下文）：无法确认角色属性 → fail-closed 40105', async () => {
    const guard = new WalnutAdminGuardVisitorDeny()
    await expect(guard.canActivate(createContext(SWITCH_VISITOR_USER))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
  })

  it('cOMBINE + 只读 + 可写（readOnlyOnly=false）⇒ 放行', async () => {
    const provider = makeProvider({
      effectiveRoleMode: WalnutAdminConstRoleMode.COMBINE,
      currentRoleName: Role.VISITOR,
      roleNames: [Role.VISITOR, Role.ADMIN],
      readOnlyOnly: false,
    })
    const guard = new WalnutAdminGuardVisitorDeny(provider as never)

    await expect(guard.canActivate(createContext(SWITCH_VISITOR_USER))).resolves.toBe(true)
    expect(provider.getRoles).toHaveBeenCalledWith('visitor-1', undefined)
  })

  it('有效集合全为只读角色（readOnlyOnly=true）⇒ 40105', async () => {
    const provider = makeProvider({
      effectiveRoleMode: WalnutAdminConstRoleMode.COMBINE,
      currentRoleName: Role.VISITOR,
      roleNames: [Role.VISITOR],
      readOnlyOnly: true,
    })
    const guard = new WalnutAdminGuardVisitorDeny(provider as never)

    await expect(guard.canActivate(createContext(SWITCH_VISITOR_USER))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
  })

  it('sWITCH + 只读当前角色（readOnlyOnly=true）⇒ 40105', async () => {
    const provider = makeProvider({
      effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRoleName: Role.VISITOR,
      readOnlyOnly: true,
    })
    const guard = new WalnutAdminGuardVisitorDeny(provider as never)

    await expect(guard.canActivate(createContext(SWITCH_VISITOR_USER))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
  })

  it('sWITCH + 可写当前角色（readOnlyOnly=false）⇒ 放行', async () => {
    const provider = makeProvider({
      effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRoleName: Role.ADMIN,
      roleNames: [Role.ADMIN],
      readOnlyOnly: false,
    })
    const guard = new WalnutAdminGuardVisitorDeny(provider as never)

    await expect(guard.canActivate(createContext(SWITCH_VISITOR_USER))).resolves.toBe(true)
  })

  it('授权端口异常 ⇒ fail-closed 40105（无法判定时不开放菜单树）', async () => {
    const provider = makeProvider({
      effectiveRoleMode: WalnutAdminConstRoleMode.COMBINE,
      currentRoleName: Role.ADMIN,
      readOnlyOnly: false,
    })
    provider.getRoles.mockRejectedValueOnce(new Error('authz unavailable'))
    const guard = new WalnutAdminGuardVisitorDeny(provider as never)

    await expect(guard.canActivate(createContext(SWITCH_VISITOR_USER))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
  })
})

import type { ExecutionContext } from '@nestjs/common'
import type { Reflector } from '@nestjs/core'
import {
  WalnutAdminConstDecoratorRoleMetadataKey,
  WalnutAdminConstDecoratorRoleMode,
} from '@walnut-server/const/decorator/role'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { WalnutAdminExceptionNoAccessRolePermission } from '@walnut-server/exceptions/business/auth'
import { Role } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { WalnutAdminGuardRole } from '../roles.guard'

/**
 * 角色守卫的 `数组 + AND + switchable` 组合此前只打日志、
 * `canNext` 保持默认 true —— 静默放行任意角色（安全陷阱）。修复后受控 40106。
 * 零破坏依据：全仓数组调用方（device.controller / log.operate.controller）都显式传
 * `'or'`；`and` 只在 COMBINE 下真正参与判定。
 *
 * K3：guard 从 `AuthContextMemo` 取 effective 快照；本 spec 的默认 provider 按
 * 当前 fixture 的 AT 行值构造「无 GLOBAL 覆盖」的 effective 快照（真实 provider 的
 * SWITCH 收窄由 rbac-authorization.provider.spec 覆盖）。
 */

let currentUser: Record<string, unknown> | null = null

function createContext(user: Record<string, unknown> | null): ExecutionContext {
  // memo 默认 provider 从这里取 fixture（每个用例的 createContext 先于 canActivate 求值）
  const normalizedUser = user === null ? null : { userId: 'u-role-spec', ...user }
  currentUser = normalizedUser
  const request = { user: normalizedUser }
  return {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
    getHandler: () => function roleGuardSpecHandler() {},
    getClass: () => class RoleGuardSpecController {},
  } as unknown as ExecutionContext
}

function providerFromFixture(user: Record<string, unknown> | null) {
  const roleMode = (user?.roleMode as string | undefined) ?? WalnutAdminConstRoleMode.COMBINE
  const roleNames = (user?.roleNames as string[] | undefined) ?? []
  const currentRoleName = (user?.currentRoleName as string | undefined) ?? ''
  const hasSuper = user?.hasSuper === true
  const readOnlyOnly = user?.readOnlyOnly === true

  return {
    getRoles: async () => ({
      roleIds: roleNames.map((_, index) => `role-${index}`),
      roleNames,
      roleMode,
      effectiveRoleMode: roleMode,
      currentRole: null,
      currentRoleName,
      mfaSetup: false,
      hasSuper,
      readOnlyOnly,
      requiresMfa: user?.requiresMfa === true,
      readOnlyRoleIds: readOnlyOnly ? roleNames.map((_, index) => `role-${index}`) : [],
    }),
    getPermissions: async () => [],
    getDataScope: async () => ({ mode: 'ALL', deptIds: [] }),
  }
}

function createGuard(
  roleMetadata: unknown,
  roleMode: unknown = undefined,
  provider?: unknown,
): WalnutAdminGuardRole {
  const reflector = {
    getAllAndOverride: (key: string) => {
      if (key === WalnutAdminConstDecoratorRoleMetadataKey.ROLE) {
        return roleMetadata
      }
      if (key === WalnutAdminConstDecoratorRoleMetadataKey.ROLE_MODE) {
        return roleMode
      }
      return undefined
    },
  } as unknown as Reflector

  const effectiveProvider = provider ?? {
    getRoles: async () => providerFromFixture(currentUser).getRoles(),
  }

  return new WalnutAdminGuardRole(reflector, effectiveProvider as never)
}

const SWITCH_USER = {
  roleMode: WalnutAdminConstRoleMode.SWITCH,
  currentRoleName: Role.ADMIN,
  roleNames: [Role.ADMIN, Role.DEVELOPER],
}

const COMBINE_USER = {
  roleMode: WalnutAdminConstRoleMode.COMBINE,
  currentRoleName: Role.ADMIN,
  roleNames: [Role.ADMIN, Role.DEVELOPER],
}

describe('role guard：空数组 / 缺省 mode fail-closed（复审 2026-12-11）', () => {
  it('@HasRole([]) + COMBINE → 40106（旧实现 every 空集合恒 true = 任意登录用户可过）', async () => {
    const guard = createGuard([], WalnutAdminConstDecoratorRoleMode.AND)

    await expect(guard.canActivate(createContext(COMBINE_USER))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessRolePermission,
    )
  })

  it('角色数组缺省 mode（undefined）→ 按 AND fail-closed，不静默放行', async () => {
    const guard = createGuard([Role.ADMIN, Role.DEVELOPER])

    // COMBINE 用户两个角色都在 junction 里，但缺省 mode 不得解释成「随便」：
    // 按 AND 判定后仍应通过；缺一个角色必须拒绝。
    await expect(guard.canActivate(createContext(COMBINE_USER))).resolves.toBe(true)

    const missing = createGuard([Role.ADMIN, Role.ROOT])
    await expect(missing.canActivate(createContext(COMBINE_USER))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessRolePermission,
    )
  })

  it('无角色元数据 → 40106（guard 被误用时不放行）', async () => {
    const guard = createGuard(undefined, undefined)

    await expect(guard.canActivate(createContext(SWITCH_USER))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessRolePermission,
    )
  })
})

describe('role guard：AND + SWITCH 不再静默放行（P3-32）', () => {
  it('switchable 用户 + 角色数组 + and → 40106（修复前 canNext 保持 true 直接放行）', async () => {
    const guard = createGuard([Role.ADMIN, Role.DEVELOPER], WalnutAdminConstDecoratorRoleMode.AND)

    await expect(guard.canActivate(createContext(SWITCH_USER))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessRolePermission,
    )
  })

  it('switchable 用户 + 角色数组 + or → 按 currentRoleName 判定（合法组合不受影响）', async () => {
    const guard = createGuard([Role.ADMIN, Role.DEVELOPER], WalnutAdminConstDecoratorRoleMode.OR)

    await expect(guard.canActivate(createContext(SWITCH_USER))).resolves.toBe(true)
  })

  it('combinable 用户 + 角色数组 + and → every 判定（双角色全中放行）', async () => {
    const guard = createGuard([Role.ADMIN, Role.DEVELOPER], WalnutAdminConstDecoratorRoleMode.AND)

    await expect(guard.canActivate(createContext(COMBINE_USER))).resolves.toBe(true)
  })

  it('combinable 用户 + 角色数组 + and 缺一角色 → 40106', async () => {
    const guard = createGuard([Role.ADMIN, Role.ROOT], WalnutAdminConstDecoratorRoleMode.AND)

    await expect(guard.canActivate(createContext(COMBINE_USER))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessRolePermission,
    )
  })

  it('无角色元数据 → 40106（guard 被误用时不放行；见上方 fail-closed 段）', async () => {
    const guard = createGuard(undefined, undefined)

    await expect(guard.canActivate(createContext(SWITCH_USER))).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessRolePermission,
    )
  })

  it('switchable + 只读角色（readOnlyOnly）→ 40106（显式属性拒绝显式角色门）', async () => {
    const guard = createGuard(Role.ADMIN, WalnutAdminConstDecoratorRoleMode.OR)

    await expect(
      guard.canActivate(
        createContext({
          roleMode: WalnutAdminConstRoleMode.SWITCH,
          currentRoleName: Role.VISITOR,
          roleNames: [Role.VISITOR],
          readOnlyOnly: true,
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionNoAccessRolePermission)
  })
})

describe('role guard：P0-5 / AUTHZ-30 live 判定', () => {
  it('cOMBINE + root 不在首位但仍存在 → 放行（不再依赖 roleNames[0]）', async () => {
    const guard = createGuard(Role.ROOT, WalnutAdminConstDecoratorRoleMode.OR)

    await expect(
      guard.canActivate(
        createContext({
          roleMode: WalnutAdminConstRoleMode.COMBINE,
          currentRoleName: Role.ADMIN,
          roleNames: [Role.ADMIN, Role.ROOT],
        }),
      ),
    ).resolves.toBe(true)
  })

  it('sWITCH + 单角色字符串：只认当前角色（junction 里有 root 但当前是 admin → 40106）', async () => {
    const guard = createGuard(Role.ROOT)

    await expect(
      guard.canActivate(
        createContext({
          roleMode: WalnutAdminConstRoleMode.SWITCH,
          currentRoleName: Role.ADMIN,
          roleNames: [Role.ADMIN, Role.ROOT],
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionNoAccessRolePermission)
  })

  it('sWITCH + 单角色字符串：当前角色命中 → 放行', async () => {
    const guard = createGuard(Role.ADMIN)

    await expect(
      guard.canActivate(
        createContext({
          roleMode: WalnutAdminConstRoleMode.SWITCH,
          currentRoleName: Role.ADMIN,
          roleNames: [Role.ADMIN, Role.ROOT],
        }),
      ),
    ).resolves.toBe(true)
  })
})

describe('role guard：AUTHZ-01 effectiveRoleMode（SWITCH 击穿）', () => {
  function provider(snapshot: {
    roleMode: string
    effectiveRoleMode: string
    roleNames: string[]
    currentRoleName: string
  }) {
    return {
      getRoles: async () => ({
        roleIds: ['effective-role'],
        roleNames: snapshot.roleNames,
        roleMode: snapshot.roleMode,
        effectiveRoleMode: snapshot.effectiveRoleMode,
        currentRole: 'effective-role',
        currentRoleName: snapshot.currentRoleName,
        mfaSetup: false,
        hasSuper: snapshot.roleNames.includes(Role.ROOT),
        readOnlyOnly: false,
        requiresMfa: false,
        readOnlyRoleIds: [],
      }),
      getPermissions: async () => [],
      getDataScope: async () => ({ mode: 'ALL', deptIds: [] }),
    }
  }

  it('global=SWITCH + 行值 COMBINE + junction 有 root、current=visitor → 40106（旧口径凭 root 短路放行）', async () => {
    const guard = createGuard(
      Role.ROOT,
      undefined,
      provider({
        roleMode: WalnutAdminConstRoleMode.COMBINE,
        effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
        roleNames: [Role.VISITOR],
        currentRoleName: Role.VISITOR,
      }),
    )

    await expect(
      guard.canActivate(
        createContext({
          userId: 'u1',
          roleMode: WalnutAdminConstRoleMode.COMBINE,
          currentRoleName: Role.VISITOR,
          roleNames: [Role.ADMIN, Role.ROOT],
        }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionNoAccessRolePermission)
  })

  it('global=COMBINE + 行值 SWITCH + current=admin → @HasRole(root) 按 effective 集合放行', async () => {
    const guard = createGuard(
      Role.ROOT,
      undefined,
      provider({
        roleMode: WalnutAdminConstRoleMode.SWITCH,
        effectiveRoleMode: WalnutAdminConstRoleMode.COMBINE,
        roleNames: [Role.ADMIN, Role.ROOT],
        currentRoleName: Role.ADMIN,
      }),
    )

    await expect(
      guard.canActivate(
        createContext({
          userId: 'u1',
          roleMode: WalnutAdminConstRoleMode.SWITCH,
          currentRoleName: Role.ADMIN,
          roleNames: [Role.ADMIN, Role.ROOT],
        }),
      ),
    ).resolves.toBe(true)
  })
})

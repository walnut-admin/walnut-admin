import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { Role } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import {
  getWalnutAdminAuthContextMemo,
  WalnutAdminAuthContextMemoError,
} from '../auth-context.memo'

/**
 * K3 · `AuthContextMemo`：effective 角色 / isRoot / isVisitorOnly / 权限 / dataScope
 * 的**单次计算**与 fail-closed 语义。
 *
 * 判据（auth-kernel-refactor-plan K3 / §6 风险表）：
 * - `getRoles` 每个请求只调用一次（Permission / Role / MFA 共用）；
 * - 失败被缓存为 reject（不重试成成功），Permission/Role/MFA 全部 fail-closed；
 * - **不回退 AT 快照**：request.user 的 roleMode/roleNames 不参与任何派生结论；
 * - SWITCH / COMBINE / visitor-only 三组提权用例。
 */

interface IProviderOptions {
  roleMode?: string
  currentRoleName?: string
  roleNames?: string[]
  effectiveRoleMode?: string
  getRolesRejects?: boolean
  getPermissionsRejects?: boolean
}

function createProvider(options: IProviderOptions = {}) {
  const roleMode = options.roleMode ?? WalnutAdminConstRoleMode.COMBINE
  const roleNames = options.roleNames ?? [Role.ADMIN]
  const currentRoleName = options.currentRoleName ?? Role.ADMIN

  return {
    getRoles: vi.fn(async () => {
      if (options.getRolesRejects === true) {
        throw new Error('authz down')
      }
      return {
        roleIds: roleNames.map((_, index) => `role-${index}`),
        roleNames,
        roleMode,
        effectiveRoleMode: options.effectiveRoleMode ?? roleMode,
        currentRole: null,
        currentRoleName,
        mfaSetup: false,
        realm: 'admin' as const,
      }
    }),
    getPermissions: vi.fn(async () => {
      if (options.getPermissionsRejects === true) {
        throw new Error('permissions down')
      }
      return ['system:user:list']
    }),
    getDataScope: vi.fn(async () => ({ mode: 'ALL', deptIds: [] })),
  }
}

/** AT 快照故意与 provider 相反 —— 证明确实没有回落 */
function requestWithContraryAt(): {
  user: Record<string, unknown>
} {
  return {
    user: {
      userId: 'u1',
      realm: 'admin',
      ct: 'admin-web',
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      roleNames: [Role.VISITOR],
      currentRoleName: Role.VISITOR,
    },
  }
}

describe('authContextMemo · 单次计算', () => {
  it('getRoles / getPermissions / getDataScope 各只调用一次（多次读取共享 memo）', async () => {
    const provider = createProvider()
    const memo = getWalnutAdminAuthContextMemo(requestWithContraryAt(), provider as never)!

    await memo.getEffectiveRoleNames()
    await memo.isRoot()
    await memo.getPermissions()
    await memo.getDataScope()
    await memo.getSnapshot()

    expect(provider.getRoles).toHaveBeenCalledTimes(1)
    expect(provider.getPermissions).toHaveBeenCalledTimes(1)
    expect(provider.getDataScope).toHaveBeenCalledTimes(1)
  })

  it('同一请求复用同一个 memo；不同请求各自创建', () => {
    const provider = createProvider()
    const request = requestWithContraryAt()
    const memoA = getWalnutAdminAuthContextMemo(request, provider as never)
    const memoB = getWalnutAdminAuthContextMemo(request, provider as never)
    const memoC = getWalnutAdminAuthContextMemo({ user: { userId: 'u2' } }, provider as never)

    expect(memoA).toBe(memoB)
    expect(memoA).not.toBe(memoC)
  })

  it('provider 缺失 / 请求无身份 → null（调用方 fail-closed）', () => {
    expect(getWalnutAdminAuthContextMemo(requestWithContraryAt(), undefined)).toBeNull()
    expect(getWalnutAdminAuthContextMemo({}, createProvider() as never)).toBeNull()
  })
})

describe('authContextMemo · SWITCH / COMBINE / visitor', () => {
  it('sWITCH + current=visitor + effective 集合 [visitor] → isVisitorOnly=true', async () => {
    const provider = createProvider({
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      roleNames: [Role.VISITOR],
      currentRoleName: Role.VISITOR,
    })
    const memo = getWalnutAdminAuthContextMemo(requestWithContraryAt(), provider as never)!

    await expect(memo.isVisitorOnly()).resolves.toBe(true)
    await expect(memo.isRoot()).resolves.toBe(false)
  })

  it('cOMBINE + [visitor, admin] → isVisitorOnly=false（不因 currentRole 是 visitor 而豁免）', async () => {
    const provider = createProvider({
      roleMode: WalnutAdminConstRoleMode.COMBINE,
      roleNames: [Role.VISITOR, Role.ADMIN],
      currentRoleName: Role.VISITOR,
    })
    const memo = getWalnutAdminAuthContextMemo(requestWithContraryAt(), provider as never)!

    await expect(memo.isVisitorOnly()).resolves.toBe(false)
  })

  it('sWITCH + current=admin、provider 集合含 root → isRoot=false（只认当前角色）', async () => {
    const provider = createProvider({
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
      roleNames: [Role.ADMIN, Role.ROOT],
      currentRoleName: Role.ADMIN,
    })
    const memo = getWalnutAdminAuthContextMemo(requestWithContraryAt(), provider as never)!

    await expect(memo.isRoot()).resolves.toBe(false)
  })

  it('cOMBINE + 集合含 root → isRoot=true（不看首位）', async () => {
    const provider = createProvider({
      roleMode: WalnutAdminConstRoleMode.COMBINE,
      roleNames: [Role.ADMIN, Role.ROOT],
      currentRoleName: Role.ADMIN,
    })
    const memo = getWalnutAdminAuthContextMemo(requestWithContraryAt(), provider as never)!

    await expect(memo.isRoot()).resolves.toBe(true)
  })

  it('不回落 AT 快照：provider 给 admin 集合时 isVisitorOnly=false（即使 AT 说 visitor）', async () => {
    const provider = createProvider({
      roleMode: WalnutAdminConstRoleMode.COMBINE,
      roleNames: [Role.ADMIN],
      currentRoleName: Role.ADMIN,
    })
    const memo = getWalnutAdminAuthContextMemo(requestWithContraryAt(), provider as never)!

    expect(requestWithContraryAt().user.currentRoleName).toBe(Role.VISITOR)
    await expect(memo.isVisitorOnly()).resolves.toBe(false)
    await expect(memo.getEffectiveRoleNames()).resolves.toEqual([Role.ADMIN])
  })
})

describe('authContextMemo · fail-closed', () => {
  it('getRoles 失败：memo 存失败（重复调用仍 reject），isVisitorOnly=false', async () => {
    const provider = createProvider({ getRolesRejects: true })
    const memo = getWalnutAdminAuthContextMemo(requestWithContraryAt(), provider as never)!

    await expect(memo.getRoles()).rejects.toBeInstanceOf(WalnutAdminAuthContextMemoError)
    await expect(memo.getRoles()).rejects.toBeInstanceOf(WalnutAdminAuthContextMemoError)
    await expect(memo.isRoot()).rejects.toBeInstanceOf(WalnutAdminAuthContextMemoError)
    await expect(memo.isVisitorOnly()).resolves.toBe(false)
    await expect(memo.getSnapshot()).rejects.toBeInstanceOf(WalnutAdminAuthContextMemoError)

    // 失败也被 memo：provider 只被调用一次，不会每次重试
    expect(provider.getRoles).toHaveBeenCalledTimes(1)
  })

  it('getPermissions 失败：权限读取 reject（Permission guard 转 40105）', async () => {
    const provider = createProvider({ getPermissionsRejects: true })
    const memo = getWalnutAdminAuthContextMemo(requestWithContraryAt(), provider as never)!

    await expect(memo.getPermissions()).rejects.toBeInstanceOf(WalnutAdminAuthContextMemoError)
    await expect(memo.getSnapshot()).rejects.toBeInstanceOf(WalnutAdminAuthContextMemoError)
  })

  it('空角色集合不算 visitor-only（fail-closed，不把「无角色」解释成访客）', async () => {
    const provider = createProvider({ roleNames: [] })
    const memo = getWalnutAdminAuthContextMemo(requestWithContraryAt(), provider as never)!

    await expect(memo.isVisitorOnly()).resolves.toBe(false)
  })
})

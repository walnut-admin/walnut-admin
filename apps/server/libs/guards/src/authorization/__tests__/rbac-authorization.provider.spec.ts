import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { SharedScopeResolverService } from '@walnut-server/scope-resolver'
import { EffectiveRoleLoaderService } from '@walnut-server/system'
import { Role } from '@walnut/contract'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RbacAuthorizationProvider } from '../rbac-authorization.provider'

/**
 * 默认 RBAC 端口实现（全局账号 / 全局角色模型）。
 * 判据：
 * 1. 用户级快照（`AUTH:USER:AUTHZ:<userId>:<av>`）命中时不再打库；
 * 2. 快照缺失时读实时 membership，按角色属性（is_super / is_read_only / require_mfa）派生；
 * 3. super → 全局全量菜单权限；只读角色 → 全局可见菜单只读后缀；普通角色 → 自身菜单；
 * 4. 无角色默认拒绝；`requiresMfa` 取全部启用绑定角色（不看 SWITCH 收窄）；
 * 5. 数据权限只按用户实时状态与角色属性解析，`clientType` 不参与否决。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const ROLE_ADMIN = '22222222-2222-4222-8222-222222222222'
const ROLE_ROOT = '33333333-3333-4333-8333-333333333333'
const ROLE_READ_ONLY = '44444444-4444-4444-8444-444444444444'

interface IRoleOption {
  id: string
  roleName: string
  status: boolean
  isSuper?: boolean
  isReadOnly?: boolean
  requireMfa?: boolean
  isProtected?: boolean
}

function createProvider(
  options: {
    snapshot?: Record<string, unknown> | null
    roles?: IRoleOption[]
    boundRoleIds?: string[]
    visibleMenus?: Array<{ permission: string | null }>
    version?: number
    userStatus?: boolean
    generation?: number
    /** app.functional.role 的 globalValue（缺省 combinable） */
    globalRoleMode?: string
  } = {},
) {
  const version = options.version ?? 3
  const generation = options.generation ?? 0
  const snapshots = new Map<number, Record<string, unknown>>()
  if (options.snapshot !== undefined && options.snapshot !== null) {
    snapshots.set(Number(options.snapshot.av ?? version), options.snapshot)
  }

  const getLiveSnapshot = vi.fn(async (_userId: string, av: number = 0) => {
    return snapshots.get(av) ?? null
  })
  const setLiveSnapshot = vi.fn(async (_userId: string, snapshot: { av: number }) => {
    snapshots.set(snapshot.av, snapshot)
  })

  const cacheAuthz = {
    getVersion: vi.fn(async () => version),
    getGeneration: vi.fn(async () => generation),
    getLiveSnapshot,
    setLiveSnapshot,
  }

  const rolePermissions = new Map<string, string[]>()
  const globalPermissions = new Map<string, string[]>()
  const cachePermissions = {
    getRolePermissions: vi.fn(async (roleId: string) => rolePermissions.get(roleId) ?? null),
    setRolePermissions: vi.fn(async (roleId: string, permissions: string[]) => {
      rolePermissions.set(roleId, permissions)
    }),
    getGlobalPermissions: vi.fn(async () => globalPermissions.get('global') ?? null),
    setGlobalPermissions: vi.fn(async (permissions: string[]) => {
      globalPermissions.set('global', permissions)
    }),
  }

  const roles = options.roles ?? []
  const userRepo = {
    findUserByUserId: vi.fn(async (): Promise<Record<string, unknown> | null> => ({
      id: USER_ID,
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRole: ROLE_ADMIN,
      status: options.userStatus ?? true,
    })),
  }
  const roleRepo = {
    findRoleIdsByUserId: vi.fn(async () => options.boundRoleIds ?? roles.map((role) => role.id)),
    findByIds: vi.fn(async (ids: string[]) =>
      ids.map((id) => roles.find((role) => role.id === id)).filter(Boolean),
    ),
    findRolesWithPopulatedMenus: vi.fn(async (ids: string[]) => {
      const role = roles.find((item) => item.id === ids[0])
      if (role === undefined) return []
      return [
        {
          ...role,
          isSuper: role.isSuper ?? false,
          isReadOnly: role.isReadOnly ?? false,
          requireMfa: role.requireMfa ?? true,
          isProtected: role.isProtected ?? false,
          menusList: [
            { meta: { permission: `menu:${role.roleName}:read` } },
            { meta: { permission: `menu:${role.roleName}:write` } },
          ],
        },
      ]
    }),
  }
  const menuRepo = {
    findAllMenus: vi.fn(async () => [
      { status: true, permission: 'system:user:list' },
      { status: true, permission: 'system:user:create' },
      { status: false, permission: 'system:user:delete' },
    ]),
    findVisibleMenus: vi.fn(async () => options.visibleMenus ?? []),
  }
  const appSettings = {
    getFunctionalRole: vi.fn(async () => ({
      scope: 'global',
      globalValue: options.globalRoleMode ?? WalnutAdminConstRoleMode.COMBINE,
      localKey: 'roleMode',
      defaultRole: ROLE_ADMIN,
    })),
  }

  const dataScopeService = {
    resolveForUser: vi.fn(async () => ({ mode: 'ALL' as const })),
  }

  const effectiveRoleLoader = new EffectiveRoleLoaderService(
    userRepo as never,
    roleRepo as never,
    appSettings as never,
    new SharedScopeResolverService(),
  )
  const provider = new RbacAuthorizationProvider(
    cacheAuthz as never,
    cachePermissions as never,
    menuRepo as never,
    roleRepo as never,
    dataScopeService as never,
    effectiveRoleLoader,
  )

  return {
    provider,
    cacheAuthz,
    cachePermissions,
    userRepo,
    roleRepo,
    menuRepo,
    snapshots,
    version,
    rolePermissions,
    globalPermissions,
    dataScopeService,
  }
}

function liveSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    av: 3,
    roleIds: [ROLE_ADMIN],
    roleNames: [Role.ADMIN],
    roleMode: WalnutAdminConstRoleMode.COMBINE,
    effectiveRoleMode: WalnutAdminConstRoleMode.COMBINE,
    currentRole: ROLE_ADMIN,
    currentRoleName: Role.ADMIN,
    mfaSetup: false,
    hasSuper: false,
    readOnlyOnly: false,
    requiresMfa: false,
    readOnlyRoleIds: [],
    ...overrides,
  }
}

describe('rbacAuthorizationProvider：用户级快照', () => {
  let ctx: ReturnType<typeof createProvider>

  beforeEach(() => {
    ctx = createProvider({
      roles: [
        {
          id: ROLE_ADMIN,
          roleName: Role.ADMIN,
          status: true,
          requireMfa: true,
          isProtected: false,
        },
      ],
    })
  })

  it('快照命中（带显式角色属性）→ 直接返回 roles，不打库', async () => {
    ctx.snapshots.set(ctx.version, liveSnapshot({ roleMode: WalnutAdminConstRoleMode.SWITCH }))

    const snapshot = await ctx.provider.getRoles(USER_ID, 'admin-web')

    expect(snapshot.roleIds).toEqual([ROLE_ADMIN])
    expect(snapshot.hasSuper).toBe(false)
    expect(snapshot.readOnlyOnly).toBe(false)
    expect(snapshot.requiresMfa).toBe(false)
    expect(ctx.roleRepo.findByIds).not.toHaveBeenCalled()
  })

  it('旧形态快照缺角色属性 → 回源 DB 重算并回写带属性的快照', async () => {
    ctx.snapshots.set(ctx.version, {
      av: ctx.version,
      roleIds: [ROLE_ADMIN],
      roleNames: [Role.ADMIN],
      roleMode: WalnutAdminConstRoleMode.COMBINE,
      effectiveRoleMode: WalnutAdminConstRoleMode.COMBINE,
      currentRole: ROLE_ADMIN,
      currentRoleName: Role.ADMIN,
      mfaSetup: false,
    })

    const snapshot = await ctx.provider.getRoles(USER_ID, 'admin-web')

    expect(snapshot.roleNames).toEqual([Role.ADMIN])
    expect(ctx.roleRepo.findByIds).toHaveBeenCalled()
    expect(ctx.cacheAuthz.setLiveSnapshot).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({
        hasSuper: false,
        readOnlyOnly: false,
        requiresMfa: true,
        readOnlyRoleIds: [],
      }),
    )
  })

  it('快照缺失 → 读实时 membership 并写回', async () => {
    const snapshot = await ctx.provider.getRoles(USER_ID, 'admin-web')

    expect(snapshot.roleIds).toEqual([ROLE_ADMIN])
    expect(snapshot.roleNames).toEqual([Role.ADMIN])
    expect(snapshot.hasSuper).toBe(false)
    expect(ctx.roleRepo.findRoleIdsByUserId).toHaveBeenCalledWith(USER_ID, undefined)
    expect(ctx.cacheAuthz.setLiveSnapshot).toHaveBeenCalledTimes(1)
  })

  it('版本 bump 后旧 av 快照不可达 → 回源实时 membership', async () => {
    ctx.snapshots.set(ctx.version - 1, liveSnapshot({ av: ctx.version - 1 }))

    const snapshot = await ctx.provider.getRoles(USER_ID, 'admin-web')

    expect(snapshot.roleIds).toEqual([ROLE_ADMIN])
    expect(ctx.roleRepo.findByIds).toHaveBeenCalled()
  })

  it('用户禁用 → 空角色（fail-closed）且不写缓存', async () => {
    const disabled = createProvider({
      roles: [{ id: ROLE_ADMIN, roleName: Role.ADMIN, status: true }],
      userStatus: false,
    })

    const snapshot = await disabled.provider.getRoles(USER_ID, 'admin-web')

    expect(snapshot.roleIds).toEqual([])
    expect(snapshot.roleNames).toEqual([])
    expect(snapshot.hasSuper).toBe(false)
    expect(snapshot.readOnlyOnly).toBe(false)
    expect(disabled.cacheAuthz.setLiveSnapshot).not.toHaveBeenCalled()
  })

  it('计算期间全局世代变化 → 不把旧派生结果写回快照', async () => {
    let reads = 0
    ctx.cacheAuthz.getGeneration.mockImplementation(async () => {
      reads += 1
      return reads === 1 ? 0 : 1
    })

    await ctx.provider.getRoles(USER_ID, 'admin-web')

    expect(ctx.cacheAuthz.setLiveSnapshot).not.toHaveBeenCalled()
  })

  it('角色 status=false 不进入有效集合 → 无角色默认拒绝', async () => {
    const disabledRole = createProvider({
      roles: [{ id: ROLE_ADMIN, roleName: Role.ADMIN, status: false }],
    })

    const snapshot = await disabledRole.provider.getRoles(USER_ID, 'admin-web')

    expect(snapshot.roleIds).toEqual([])
    expect(await disabledRole.provider.getPermissions(USER_ID, 'admin-web')).toEqual([])
  })
})

describe('rbacAuthorizationProvider：权限派生（显式角色属性）', () => {
  it('普通角色 → 只取自身菜单权限（读 + 写）', async () => {
    const ctx = createProvider({
      roles: [{ id: ROLE_ADMIN, roleName: Role.ADMIN, status: true, requireMfa: false }],
    })

    const permissions = await ctx.provider.getPermissions(USER_ID, 'admin-web')

    expect(permissions.sort()).toEqual(['menu:admin:read', 'menu:admin:write'])
    expect(ctx.menuRepo.findVisibleMenus).not.toHaveBeenCalled()
    expect(ctx.menuRepo.findAllMenus).not.toHaveBeenCalled()
  })

  it('super 角色 → 全局全量菜单权限串（status=true 过滤）并写 AUTH:GLOBAL:PERMISSIONS', async () => {
    const ctx = createProvider({
      roles: [{ id: ROLE_ROOT, roleName: Role.ROOT, status: true, isSuper: true }],
      boundRoleIds: [ROLE_ROOT],
    })

    const permissions = await ctx.provider.getPermissions(USER_ID, 'admin-web')

    expect(permissions).toEqual(['system:user:list', 'system:user:create'])
    expect(ctx.globalPermissions.get('global')).toEqual(['system:user:list', 'system:user:create'])
    // 全局缓存命中时不再扫菜单
    await ctx.provider.getPermissions(USER_ID, 'admin-web')
    expect(ctx.menuRepo.findAllMenus).toHaveBeenCalledTimes(1)
  })

  it('只读角色 → 只派生全局可见菜单的只读后缀（不含写权限）', async () => {
    const ctx = createProvider({
      roles: [{ id: ROLE_READ_ONLY, roleName: Role.VISITOR, status: true, isReadOnly: true }],
      boundRoleIds: [ROLE_READ_ONLY],
      visibleMenus: [
        { permission: 'system:user:list' },
        { permission: 'system:user:create' },
        { permission: 'app:shared:ali:sts' },
      ],
    })

    const permissions = await ctx.provider.getPermissions(USER_ID, 'admin-web')

    expect(permissions.sort()).toEqual(['app:shared:ali:sts', 'system:user:list'])
    expect(permissions).not.toContain('system:user:create')
    expect(permissions).not.toContain('menu:visitor:write')
  })

  it('cOMBINE 只读 + 可写：写角色保留自身权限，只读角色只贡献可见菜单只读后缀', async () => {
    const ctx = createProvider({
      roles: [
        { id: ROLE_READ_ONLY, roleName: Role.VISITOR, status: true, isReadOnly: true },
        { id: ROLE_ADMIN, roleName: Role.ADMIN, status: true },
      ],
      visibleMenus: [
        { permission: 'system:user:list' },
        { permission: 'system:user:create' },
        { permission: 'app:shared:ali:sts' },
      ],
    })

    const permissions = await ctx.provider.getPermissions(USER_ID, 'admin-web')

    expect(permissions.sort()).toEqual([
      'app:shared:ali:sts',
      'menu:admin:read',
      'menu:admin:write',
      'system:user:list',
    ])
    expect(permissions).not.toContain('system:user:create')
    expect(permissions).not.toContain('menu:visitor:write')
  })

  it('快照已有 permissions（带属性）→ 直接返回，不读角色缓存', async () => {
    const ctx = createProvider({
      roles: [{ id: ROLE_ADMIN, roleName: Role.ADMIN, status: true }],
      snapshot: liveSnapshot({ permissions: ['cached:permission'] }),
    })

    const permissions = await ctx.provider.getPermissions(USER_ID, 'admin-web')

    expect(permissions).toEqual(['cached:permission'])
    expect(ctx.cachePermissions.getRolePermissions).not.toHaveBeenCalled()
  })

  it('快照缺 permissions → 从角色菜单派生并回写（带属性）', async () => {
    const ctx = createProvider({
      roles: [{ id: ROLE_ADMIN, roleName: Role.ADMIN, status: true }],
      snapshot: liveSnapshot(),
    })

    await ctx.provider.getPermissions(USER_ID, 'admin-web')

    const written = ctx.snapshots.get(ctx.version)
    expect(written?.permissions).toEqual(expect.arrayContaining(['menu:admin:read']))
    expect(written?.hasSuper).toBe(false)
    expect(ctx.cachePermissions.setRolePermissions).toHaveBeenCalled()
  })
})

describe('rbacAuthorizationProvider：SWITCH 收窄与 MFA 义务', () => {
  it('sWITCH current=admin（绑定含 root）→ 只保留 admin，hasSuper=false', async () => {
    const ctx = createProvider({
      roles: [
        { id: ROLE_ROOT, roleName: Role.ROOT, status: true, isSuper: true },
        { id: ROLE_ADMIN, roleName: Role.ADMIN, status: true },
      ],
      globalRoleMode: WalnutAdminConstRoleMode.SWITCH,
    })

    const snapshot = await ctx.provider.getRoles(USER_ID, 'admin-web')

    expect(snapshot.roleNames).toEqual([Role.ADMIN])
    expect(snapshot.hasSuper).toBe(false)
  })

  it('cOMBINE 绑定含 root → hasSuper=true，权限取全局全量', async () => {
    const ctx = createProvider({
      roles: [
        { id: ROLE_ROOT, roleName: Role.ROOT, status: true, isSuper: true },
        { id: ROLE_ADMIN, roleName: Role.ADMIN, status: true },
      ],
    })

    const snapshot = await ctx.provider.getRoles(USER_ID, 'admin-web')
    const permissions = await ctx.provider.getPermissions(USER_ID, 'admin-web')

    expect(snapshot.hasSuper).toBe(true)
    expect(permissions).toEqual(['system:user:list', 'system:user:create'])
  })

  it('requiresMfa 取全部启用绑定角色（SWITCH 切到不要求 MFA 的角色仍为 true）', async () => {
    const ctx = createProvider({
      roles: [
        { id: ROLE_ROOT, roleName: Role.ROOT, status: true, isSuper: true, requireMfa: true },
        { id: ROLE_ADMIN, roleName: Role.ADMIN, status: true, requireMfa: false },
      ],
      globalRoleMode: WalnutAdminConstRoleMode.SWITCH,
    })

    const snapshot = await ctx.provider.getRoles(USER_ID, 'admin-web')

    expect(snapshot.roleNames).toEqual([Role.ADMIN])
    expect(snapshot.requiresMfa).toBe(true)
  })

  it('停用角色不参与 requiresMfa 计算', async () => {
    const ctx = createProvider({
      roles: [
        { id: ROLE_ROOT, roleName: Role.ROOT, status: false, isSuper: true, requireMfa: true },
        { id: ROLE_ADMIN, roleName: Role.ADMIN, status: true, requireMfa: false },
      ],
      globalRoleMode: WalnutAdminConstRoleMode.SWITCH,
    })

    const snapshot = await ctx.provider.getRoles(USER_ID, 'admin-web')

    expect(snapshot.requiresMfa).toBe(false)
  })
})

describe('rbacAuthorizationProvider：getDataScope', () => {
  it('按用户实时状态解析（clientType 不参与否决）', async () => {
    const ctx = createProvider({
      roles: [{ id: ROLE_ADMIN, roleName: Role.ADMIN, status: true }],
    })

    const descriptor = await ctx.provider.getDataScope(USER_ID, 'miniapp')

    expect(descriptor).toEqual({ mode: 'ALL' })
    expect(ctx.dataScopeService.resolveForUser).toHaveBeenCalledWith(USER_ID)
  })

  it('用户不存在 / 停用 → CUSTOM 空集（不调用数据权限解析）', async () => {
    const ctx = createProvider({
      roles: [{ id: ROLE_ADMIN, roleName: Role.ADMIN, status: true }],
      userStatus: false,
    })

    const descriptor = await ctx.provider.getDataScope(USER_ID, 'admin-web')

    expect(descriptor).toEqual({ mode: 'CUSTOM', deptIds: [] })
    expect(ctx.dataScopeService.resolveForUser).not.toHaveBeenCalled()
  })
})

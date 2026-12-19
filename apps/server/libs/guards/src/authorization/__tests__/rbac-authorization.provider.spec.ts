import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { SharedScopeResolverService } from '@walnut-server/scope-resolver'
import { EffectiveRoleLoaderService } from '@walnut-server/system'
import { Role } from '@walnut/contract'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RbacAuthorizationProvider } from '../rbac-authorization.provider'

/**
 * 默认 RBAC 端口实现。
 * 判据：
 * 1. 用户级快照（`AUTH:USER:AUTHZ:<userId>:<av>`）命中时不再打库；
 * 2. 快照缺失时读实时 membership（junction × role），按 realm / status 过滤；
 * 3. 快照里的 `permissions` 缺省时由角色/realm 维度派生并回写同一把用户键；
 * 4. 跨 realm 请求按空快照 fail-closed；
 * 5. root 的权限串取 realm 全量菜单（与 menu.shared 的 root 短路同口径）。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const ROLE_ADMIN = '22222222-2222-4222-8222-222222222222'
const ROLE_ROOT = '33333333-3333-4333-8333-333333333333'
const ROLE_APP = '44444444-4444-4444-8444-444444444444'

function createProvider(
  options: {
    snapshot?: Record<string, unknown> | null
    roles?: Array<{ id: string; roleName: string; status: boolean; realm: string }>
    boundRoleIds?: string[]
    /** 角色菜单的 realm（跨域过滤用；缺省 admin） */
    menuRealm?: string
    /** visitor 可见菜单（findVisibleMenusByRealm；缺省空） */
    visibleMenus?: Array<{ permission: string | null }>
    /** 实时版本（缺省 3）；大于快照 av 时模拟「变更后旧快照不可达」 */
    version?: number
    /** 用户行 status（缺省 true）；false 模拟禁用后旧快照不得复活 */
    userStatus?: boolean
    /** 全局世代（缺省 0） */
    generation?: number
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
  const realmPermissions = new Map<string, string[]>()
  const cachePermissions = {
    getRolePermissions: vi.fn(async (roleId: string) => rolePermissions.get(roleId) ?? null),
    setRolePermissions: vi.fn(async (roleId: string, permissions: string[]) => {
      rolePermissions.set(roleId, permissions)
    }),
    getRealmPermissions: vi.fn(async (realm: string) => realmPermissions.get(realm) ?? null),
    setRealmPermissions: vi.fn(async (realm: string, permissions: string[]) => {
      realmPermissions.set(realm, permissions)
    }),
  }

  const roles = options.roles ?? []
  const userRepo = {
    // 返回类型显式允许 null：getDataScope 的「用户不存在」分支要 mock 到 null
    findUserByUserId: vi.fn(async (): Promise<Record<string, unknown> | null> => ({
      id: USER_ID,
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRole: ROLE_ADMIN,
      realm: 'admin',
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
          menusList: [
            {
              realm: options.menuRealm ?? 'admin',
              meta: { permission: `menu:${role.roleName}:read` },
            },
            {
              realm: options.menuRealm ?? 'admin',
              meta: { permission: `menu:${role.roleName}:write` },
            },
          ],
        },
      ]
    }),
  }
  const menuRepo = {
    findAllMenusByRealm: vi.fn(async () => [
      { status: true, permission: 'system:user:list' },
      { status: true, permission: 'system:user:create' },
      { status: false, permission: 'system:user:delete' },
    ]),
    findVisibleMenusByRealm: vi.fn(async () => options.visibleMenus ?? []),
  }
  const appSettings = {
    getFunctionalRole: vi.fn(async () => ({
      scope: 'global',
      globalValue: WalnutAdminConstRoleMode.SWITCH,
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
    appSettings,
    dataScopeService,
  }
}

describe('rbacAuthorizationProvider：用户级快照', () => {
  let ctx: ReturnType<typeof createProvider>

  beforeEach(() => {
    ctx = createProvider({
      roles: [{ id: ROLE_ADMIN, roleName: Role.ADMIN, status: true, realm: 'admin' }],
    })
  })

  it('快照命中 → 直接返回 roles，不打库', async () => {
    ctx.snapshots.set(ctx.version, {
      av: ctx.version,
      roleIds: [ROLE_ADMIN],
      roleNames: [Role.ADMIN],
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRole: ROLE_ADMIN,
      currentRoleName: Role.ADMIN,
      mfaSetup: false,
      realm: 'admin',
    })

    const snapshot = await ctx.provider.getRoles(USER_ID, 'admin', 'admin-web')

    expect(snapshot.roleIds).toEqual([ROLE_ADMIN])
    expect(ctx.roleRepo.findByIds).not.toHaveBeenCalled()
  })

  it('快照缺失 → 读实时 membership 并按 realm/status 过滤后写回', async () => {
    const snapshot = await ctx.provider.getRoles(USER_ID, 'admin', 'admin-web')

    expect(snapshot.roleNames).toEqual([Role.ADMIN])
    expect(ctx.cacheAuthz.setLiveSnapshot).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({
        av: ctx.version,
        roleIds: [ROLE_ADMIN],
        realm: 'admin',
      }),
    )
  })

  it('p1-3：版本 bump 后旧 av 快照不可达 → 回源实时 membership（不复用旧角色面）', async () => {
    const bumped = createProvider({
      version: 4,
      roles: [{ id: ROLE_ADMIN, roleName: Role.ADMIN, status: true, realm: 'admin' }],
      snapshot: {
        av: 3,
        roleIds: [ROLE_ROOT],
        roleNames: [Role.ROOT],
        roleMode: WalnutAdminConstRoleMode.COMBINE,
        effectiveRoleMode: WalnutAdminConstRoleMode.COMBINE,
        currentRole: ROLE_ROOT,
        currentRoleName: Role.ROOT,
        mfaSetup: false,
        realm: 'admin',
      },
    })

    const snapshot = await bumped.provider.getRoles(USER_ID, 'admin', 'admin-web')

    // 旧 av 的 root 快照没有被读；按 DB 实时角色重算为 admin
    expect(snapshot.roleNames).toEqual([Role.ADMIN])
    expect(bumped.roleRepo.findByIds).toHaveBeenCalledOnce()
  })

  it('p1-3：用户禁用后旧快照不命中，实时计算返回空角色（fail-closed）', async () => {
    const disabled = createProvider({
      version: 4,
      userStatus: false,
      roles: [{ id: ROLE_ADMIN, roleName: Role.ADMIN, status: true, realm: 'admin' }],
      snapshot: {
        av: 3,
        roleIds: [ROLE_ADMIN],
        roleNames: [Role.ADMIN],
        roleMode: WalnutAdminConstRoleMode.SWITCH,
        effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
        currentRole: ROLE_ADMIN,
        currentRoleName: Role.ADMIN,
        mfaSetup: false,
        realm: 'admin',
      },
    })

    const snapshot = await disabled.provider.getRoles(USER_ID, 'admin', 'admin-web')

    expect(snapshot.roleIds).toEqual([])
    expect(snapshot.roleNames).toEqual([])
    // 禁用后的空快照不应被写回（避免把「暂时查不到」固化成空权限）
    expect(disabled.cacheAuthz.setLiveSnapshot).not.toHaveBeenCalled()
  })

  it('p1-3：计算期间全局世代变化 → 不把旧派生结果写回快照', async () => {
    const ctxChanged = createProvider({
      roles: [{ id: ROLE_ADMIN, roleName: Role.ADMIN, status: true, realm: 'admin' }],
    })
    ctxChanged.cacheAuthz.getGeneration.mockResolvedValueOnce(0).mockResolvedValueOnce(1)

    const snapshot = await ctxChanged.provider.getRoles(USER_ID, 'admin', 'admin-web')

    expect(snapshot.roleNames).toEqual([Role.ADMIN])
    expect(ctxChanged.cacheAuthz.setLiveSnapshot).not.toHaveBeenCalled()
  })

  it('跨 realm（快照是 app）→ 空快照 fail-closed', async () => {
    ctx.snapshots.set(ctx.version, {
      av: ctx.version,
      roleIds: [ROLE_APP],
      roleNames: ['app-user'],
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRole: ROLE_APP,
      currentRoleName: 'app-user',
      mfaSetup: false,
      realm: 'app',
    })

    // 用户行 realm=admin，请求 admin 域时快照 realm=app 不匹配 → 重算为 admin 角色
    const snapshot = await ctx.provider.getRoles(USER_ID, 'admin', 'admin-web')
    expect(snapshot.realm).toBe('admin')
  })

  it('快照缺 effectiveRoleMode → 用 app.functional.role 补算（GLOBAL=COMBINE）', async () => {
    ctx.snapshots.set(ctx.version, {
      av: ctx.version,
      roleIds: [ROLE_ADMIN],
      roleNames: [Role.ADMIN],
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRole: ROLE_ADMIN,
      currentRoleName: Role.ADMIN,
      mfaSetup: false,
      realm: 'admin',
    })
    ctx.appSettings.getFunctionalRole.mockResolvedValueOnce({
      scope: 'global',
      globalValue: WalnutAdminConstRoleMode.COMBINE,
      localKey: 'roleMode',
      defaultRole: ROLE_ADMIN,
    } as never)

    const snapshot = await ctx.provider.getRoles(USER_ID, 'admin', 'admin-web')

    expect(snapshot.roleMode).toBe(WalnutAdminConstRoleMode.SWITCH)
    expect(snapshot.effectiveRoleMode).toBe(WalnutAdminConstRoleMode.COMBINE)
  })

  it('补算 effectiveRoleMode 后回写快照 → 后续 getRoles 不再读 sys_user（每请求 2 次 guard 调用只打库一次）', async () => {
    ctx.snapshots.set(ctx.version, {
      av: ctx.version,
      roleIds: [ROLE_ADMIN],
      roleNames: [Role.ADMIN],
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRole: ROLE_ADMIN,
      currentRoleName: Role.ADMIN,
      mfaSetup: false,
      realm: 'admin',
    })
    ctx.appSettings.getFunctionalRole.mockResolvedValue({
      scope: 'global',
      globalValue: WalnutAdminConstRoleMode.COMBINE,
      localKey: 'roleMode',
      defaultRole: ROLE_ADMIN,
    } as never)

    const first = await ctx.provider.getRoles(USER_ID, 'admin', 'admin-web')
    expect(first.effectiveRoleMode).toBe(WalnutAdminConstRoleMode.COMBINE)
    expect(ctx.userRepo.findUserByUserId).toHaveBeenCalledTimes(1)
    // 只合并 effectiveRoleMode，角色面（登录写入）原样保留
    expect(ctx.snapshots.get(ctx.version)).toMatchObject({
      roleIds: [ROLE_ADMIN],
      roleNames: [Role.ADMIN],
      effectiveRoleMode: WalnutAdminConstRoleMode.COMBINE,
    })

    const second = await ctx.provider.getRoles(USER_ID, 'admin', 'admin-web')
    expect(second.effectiveRoleMode).toBe(WalnutAdminConstRoleMode.COMBINE)
    expect(ctx.userRepo.findUserByUserId).toHaveBeenCalledTimes(1)
  })

  it('app.functional.role 变更清快照后：getRoles/getPermissions 按新 roleMode 重算（不沿用旧快照/Permissions）', async () => {
    const ctx = createProvider({
      roles: [
        { id: ROLE_ROOT, roleName: Role.ROOT, status: true, realm: 'admin' },
        { id: ROLE_ADMIN, roleName: Role.ADMIN, status: true, realm: 'admin' },
      ],
      snapshot: {
        av: 3,
        roleIds: [ROLE_ADMIN],
        roleNames: [Role.ADMIN],
        roleMode: WalnutAdminConstRoleMode.SWITCH,
        effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
        currentRole: ROLE_ADMIN,
        currentRoleName: Role.ADMIN,
        mfaSetup: false,
        realm: 'admin',
        permissions: ['menu:admin:read'],
      },
    })

    // 模拟 Policy Center 更新 app.functional.role：清空用户快照 + 世代 bump
    ctx.snapshots.clear()
    ctx.cacheAuthz.getGeneration.mockResolvedValue(1)
    ctx.appSettings.getFunctionalRole.mockResolvedValue({
      scope: 'global',
      globalValue: WalnutAdminConstRoleMode.COMBINE,
      localKey: 'roleMode',
      defaultRole: ROLE_ADMIN,
    } as never)

    const roles = await ctx.provider.getRoles(USER_ID, 'admin', 'admin-web')
    expect(roles.effectiveRoleMode).toBe(WalnutAdminConstRoleMode.COMBINE)
    expect(new Set(roles.roleNames)).toEqual(new Set([Role.ROOT, Role.ADMIN]))

    const permissions = await ctx.provider.getPermissions(USER_ID, 'admin', 'admin-web')
    expect(permissions).toEqual(['system:user:list', 'system:user:create'])
    expect(permissions).not.toEqual(['menu:admin:read'])
    expect(ctx.cachePermissions.setRealmPermissions).toHaveBeenCalledWith('admin', [
      'system:user:list',
      'system:user:create',
    ])
  })
})

describe('rbacAuthorizationProvider：权限派生', () => {
  it('快照已有 permissions → 直接返回，不读角色缓存', async () => {
    const ctx = createProvider({
      snapshot: {
        av: 3,
        roleIds: [ROLE_ADMIN],
        roleNames: [Role.ADMIN],
        roleMode: WalnutAdminConstRoleMode.SWITCH,
        effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
        currentRole: ROLE_ADMIN,
        currentRoleName: Role.ADMIN,
        mfaSetup: false,
        realm: 'admin',
        permissions: ['art.add'],
      },
    })

    await expect(ctx.provider.getPermissions(USER_ID, 'admin', 'admin-web')).resolves.toEqual([
      'art.add',
    ])
    expect(ctx.cachePermissions.getRolePermissions).not.toHaveBeenCalled()
  })

  it('快照无 permissions → 从角色菜单派生并回写同一把用户键', async () => {
    const ctx = createProvider({
      roles: [{ id: ROLE_ADMIN, roleName: Role.ADMIN, status: true, realm: 'admin' }],
    })

    const permissions = await ctx.provider.getPermissions(USER_ID, 'admin', 'admin-web')

    expect(permissions).toEqual(['menu:admin:read', 'menu:admin:write'])
    expect(ctx.cachePermissions.setRolePermissions).toHaveBeenCalledWith(ROLE_ADMIN, permissions)
    expect(ctx.cacheAuthz.setLiveSnapshot).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({ av: ctx.version, permissions }),
    )
  })

  it('root → realm 全量菜单权限串（status=false 的菜单过滤）', async () => {
    const ctx = createProvider({
      roles: [{ id: ROLE_ROOT, roleName: Role.ROOT, status: true, realm: 'admin' }],
      boundRoleIds: [ROLE_ROOT],
    })

    await expect(ctx.provider.getPermissions(USER_ID, 'admin', 'admin-web')).resolves.toEqual([
      'system:user:list',
      'system:user:create',
    ])
    expect(ctx.cachePermissions.setRealmPermissions).toHaveBeenCalledWith('admin', [
      'system:user:list',
      'system:user:create',
    ])
  })
})

describe('rbacAuthorizationProvider：AUTHZ-01 SWITCH 快照收窄', () => {
  const roles = [
    { id: ROLE_ROOT, roleName: Role.ROOT, status: true, realm: 'admin' },
    { id: ROLE_ADMIN, roleName: Role.ADMIN, status: true, realm: 'admin' },
  ]

  it('快照全量 junction（root+admin）+ current=admin → roleNames 只保留当前角色', async () => {
    const ctx = createProvider({
      roles,
      snapshot: {
        av: 3,
        roleIds: [ROLE_ROOT, ROLE_ADMIN],
        roleNames: [Role.ROOT, Role.ADMIN],
        roleMode: WalnutAdminConstRoleMode.SWITCH,
        effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
        currentRole: ROLE_ADMIN,
        currentRoleName: Role.ADMIN,
        mfaSetup: false,
        realm: 'admin',
      },
    })

    const snapshot = await ctx.provider.getRoles(USER_ID, 'admin', 'admin-web')

    expect(snapshot.roleIds).toEqual([ROLE_ADMIN])
    expect(snapshot.roleNames).toEqual([Role.ADMIN])
    expect(snapshot.currentRole).toBe(ROLE_ADMIN)
    expect(snapshot.currentRoleName).toBe(Role.ADMIN)
    expect(ctx.roleRepo.findByIds).not.toHaveBeenCalled()
  })

  it('快照残留「全量 junction 派生」的 permissions → SWITCH 下不复用，按有效角色重算（不拿 root 全量）', async () => {
    const ctx = createProvider({
      roles,
      snapshot: {
        av: 3,
        roleIds: [ROLE_ROOT, ROLE_ADMIN],
        roleNames: [Role.ROOT, Role.ADMIN],
        roleMode: WalnutAdminConstRoleMode.SWITCH,
        effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
        currentRole: ROLE_ADMIN,
        currentRoleName: Role.ADMIN,
        mfaSetup: false,
        realm: 'admin',
        permissions: ['system:user:list', 'system:user:create', 'system:user:delete'],
      },
    })

    const permissions = await ctx.provider.getPermissions(USER_ID, 'admin', 'admin-web')

    expect(permissions).toEqual(['menu:admin:read', 'menu:admin:write'])
    expect(ctx.cachePermissions.getRealmPermissions).not.toHaveBeenCalled()
    expect(permissions).not.toContain('system:user:list')
  })

  it('effective COMBINE + current=admin + junction 有 root → 仍按 root 取 realm 全量', async () => {
    const ctx = createProvider({
      roles,
      snapshot: {
        av: 3,
        roleIds: [ROLE_ROOT, ROLE_ADMIN],
        roleNames: [Role.ROOT, Role.ADMIN],
        roleMode: WalnutAdminConstRoleMode.SWITCH,
        effectiveRoleMode: WalnutAdminConstRoleMode.COMBINE,
        currentRole: ROLE_ADMIN,
        currentRoleName: Role.ADMIN,
        mfaSetup: false,
        realm: 'admin',
      },
    })

    const permissions = await ctx.provider.getPermissions(USER_ID, 'admin', 'admin-web')

    expect(permissions).toEqual(['system:user:list', 'system:user:create'])
    expect(ctx.cachePermissions.setRealmPermissions).toHaveBeenCalledWith('admin', [
      'system:user:list',
      'system:user:create',
    ])
  })
})

describe('rbacAuthorizationProvider：AUTHZ-03 账号域过滤', () => {
  it('角色菜单带 app realm 时，admin 域权限串不包含它', async () => {
    const ctx = createProvider({
      roles: [{ id: ROLE_ADMIN, roleName: Role.ADMIN, status: true, realm: 'admin' }],
      boundRoleIds: [ROLE_ADMIN],
      menuRealm: 'app',
    })

    await expect(ctx.provider.getPermissions(USER_ID, 'admin', 'admin-web')).resolves.toEqual([])
    expect(ctx.cachePermissions.setRolePermissions).toHaveBeenCalledWith(ROLE_ADMIN, [])
  })
})

describe('rbacAuthorizationProvider：visitor 只读语义（2026-12-11）', () => {
  const roles = [
    { id: ROLE_ROOT, roleName: Role.ROOT, status: true, realm: 'admin' },
    { id: ROLE_ADMIN, roleName: Role.ADMIN, status: true, realm: 'admin' },
  ]
  const visibleMenus = [
    { permission: 'system:user:list' },
    { permission: 'system:user:read' },
    { permission: 'system:user:create' },
    { permission: 'system:user:delete' },
  ]

  it('visitor-only（effective COMBINE 但集合只有 visitor）⇒ 全部可见菜单派生只读串 + ALI STS，绝不带写权限', async () => {
    const ctx = createProvider({
      roles,
      visibleMenus,
      snapshot: {
        av: 3,
        roleIds: [ROLE_ADMIN], // 用 admin 行模拟 visitor 角色的 role_menu（测试过滤）
        roleNames: [Role.VISITOR],
        roleMode: WalnutAdminConstRoleMode.SWITCH,
        effectiveRoleMode: WalnutAdminConstRoleMode.COMBINE,
        currentRole: ROLE_ADMIN,
        currentRoleName: Role.VISITOR,
        mfaSetup: true,
        realm: 'admin',
      },
    })

    const permissions = await ctx.provider.getPermissions(USER_ID, 'admin', 'admin-web')

    expect(permissions).toEqual(
      expect.arrayContaining([
        'system:user:list',
        'system:user:read',
        'app:shared:ali:sts',
        'menu:admin:read',
      ]),
    )
    expect(permissions).not.toContain('system:user:create')
    expect(permissions).not.toContain('system:user:delete')
    expect(permissions).not.toContain('menu:admin:write')
    expect(ctx.menuRepo.findVisibleMenusByRealm).toHaveBeenCalledWith('admin')
  })

  it('visitor + admin COMBINE ⇒ 并集：业务角色写权限保留，visitor 只额外贡献只读', async () => {
    const ctx = createProvider({
      roles,
      visibleMenus,
      snapshot: {
        av: 3,
        roleIds: [ROLE_ROOT, ROLE_ADMIN],
        roleNames: [Role.VISITOR, Role.ADMIN],
        roleMode: WalnutAdminConstRoleMode.COMBINE,
        effectiveRoleMode: WalnutAdminConstRoleMode.COMBINE,
        currentRole: ROLE_ADMIN,
        currentRoleName: Role.ADMIN,
        mfaSetup: true,
        realm: 'admin',
      },
    })

    const permissions = await ctx.provider.getPermissions(USER_ID, 'admin', 'admin-web')

    expect(permissions).toEqual(
      expect.arrayContaining([
        'menu:admin:write', // 业务角色写权限保留
        'system:user:list', // visitor 额外只读
        'app:shared:ali:sts',
      ]),
    )
    // 全量可见菜单里的写权限不会被 visitor 带进来
    expect(permissions).not.toContain('system:user:create')
    expect(permissions).not.toContain('system:user:delete')
  })

  it('switch current=业务角色（junction 含 visitor）⇒ 不派生 visitor 只读/页面', async () => {
    const ctx = createProvider({
      roles,
      visibleMenus,
      snapshot: {
        av: 3,
        roleIds: [ROLE_ADMIN],
        roleNames: [Role.ADMIN],
        roleMode: WalnutAdminConstRoleMode.SWITCH,
        effectiveRoleMode: WalnutAdminConstRoleMode.SWITCH,
        currentRole: ROLE_ADMIN,
        currentRoleName: Role.ADMIN,
        mfaSetup: true,
        realm: 'admin',
      },
    })

    const permissions = await ctx.provider.getPermissions(USER_ID, 'admin', 'admin-web')

    expect(permissions).toEqual(['menu:admin:read', 'menu:admin:write'])
    expect(ctx.menuRepo.findVisibleMenusByRealm).not.toHaveBeenCalled()
  })

  it('app realm 的 visitor 不自动获得 ALI STS（shared 端点跨 realm 后必须显式授权）', async () => {
    const ctx = createProvider({
      roles,
      menuRealm: 'app',
      visibleMenus: [
        { permission: 'system:user:list' },
        { permission: 'system:user:create' },
        // 即便 app realm 存在可见的 STS 菜单（角色显式授予用），visitor 也不得自动派生它。
        { permission: 'app:shared:ali:sts' },
      ],
      snapshot: {
        av: 3,
        roleIds: [ROLE_ADMIN], // 由 menuRealm='app' 模拟 app realm 的 role_menu
        roleNames: [Role.VISITOR],
        roleMode: WalnutAdminConstRoleMode.SWITCH,
        effectiveRoleMode: WalnutAdminConstRoleMode.COMBINE,
        currentRole: ROLE_ADMIN,
        currentRoleName: Role.VISITOR,
        mfaSetup: true,
        realm: 'app',
      },
    })

    const permissions = await ctx.provider.getPermissions(USER_ID, 'app', 'miniapp')

    // visitor 只读后缀仍从 app realm 可见菜单派生，但 ALI STS 的自动授权只属于 admin realm。
    expect(permissions).toEqual(expect.arrayContaining(['system:user:list']))
    expect(permissions).not.toContain('system:user:create')
    expect(permissions).not.toContain('app:shared:ali:sts')
    expect(ctx.menuRepo.findVisibleMenusByRealm).toHaveBeenCalledWith('app')
  })
})

/**
 * R2 批次 B3：`getDataScope` 的 realm / clientType 一致性门。
 * 描述符本身由 DataScopeService 解析；这里只钉「跨 realm 调用必须拒绝」，
 * 防止 app 域请求拿到 admin 用户的部门面（或反过来）。
 */
describe('rbacAuthorizationProvider：getDataScope realm 一致性', () => {
  let ctx: ReturnType<typeof createProvider>

  beforeEach(() => {
    ctx = createProvider({
      roles: [{ id: ROLE_ADMIN, roleName: Role.ADMIN, status: true, realm: 'admin' }],
    })
  })

  it('未传 realm / clientType → 走 resolveForUser', async () => {
    await expect(ctx.provider.getDataScope(USER_ID)).resolves.toEqual({ mode: 'ALL' })
    expect(ctx.dataScopeService.resolveForUser).toHaveBeenCalledWith(USER_ID)
  })

  it('realm / clientType 与用户行一致 → 走 resolveForUser', async () => {
    await expect(ctx.provider.getDataScope(USER_ID, 'admin', 'admin-web')).resolves.toEqual({
      mode: 'ALL',
    })
    await expect(ctx.provider.getDataScope(USER_ID, 'admin', 'admin-desktop')).resolves.toEqual({
      mode: 'ALL',
    })
  })

  it('realm 不一致 → CUSTOM 空集（不泄露 admin 部门面给 app 域）', async () => {
    await expect(ctx.provider.getDataScope(USER_ID, 'app')).resolves.toEqual({
      mode: 'CUSTOM',
      deptIds: [],
    })
    expect(ctx.dataScopeService.resolveForUser).not.toHaveBeenCalled()
  })

  it('k7a：不再由 clientType 推导 realm 否决数据权限（admin × miniapp 仍走实时解析）', async () => {
    await expect(ctx.provider.getDataScope(USER_ID, 'admin', 'miniapp')).resolves.toEqual({
      mode: 'ALL',
    })
    await expect(ctx.provider.getDataScope(USER_ID, undefined, 'mobile-app')).resolves.toEqual({
      mode: 'ALL',
    })
    expect(ctx.dataScopeService.resolveForUser).toHaveBeenCalledTimes(2)
  })

  it('用户不存在 / 停用 → CUSTOM 空集（不调用数据权限解析）', async () => {
    ctx.userRepo.findUserByUserId.mockResolvedValueOnce(null)
    await expect(ctx.provider.getDataScope(USER_ID)).resolves.toEqual({
      mode: 'CUSTOM',
      deptIds: [],
    })

    ctx.userRepo.findUserByUserId.mockResolvedValueOnce({
      id: USER_ID,
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRole: ROLE_ADMIN,
      realm: 'admin',
      status: false,
    })
    await expect(ctx.provider.getDataScope(USER_ID)).resolves.toEqual({
      mode: 'CUSTOM',
      deptIds: [],
    })
    expect(ctx.dataScopeService.resolveForUser).not.toHaveBeenCalled()
  })
})

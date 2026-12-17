import type { IWalnutAdminConstAppSettingFunctionalRoleKeys } from '@walnut-server/const/app/setting'
import type { IWalnutAdminConstRoleMode } from '@walnut-server/const/role'
import type { EntityManager } from 'typeorm'
import { EventEmitter } from 'node:events'
import { ALSRequestService } from '@walnut-server/als'
import { WalnutAdminConstAppEvent } from '@walnut-server/const/app/event'
import { WalnutAdminConstAppSettingScopeType } from '@walnut-server/const/app/setting'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { SharedScopeResolverService } from '@walnut-server/scope-resolver'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EffectiveRoleLoaderService } from '../effective-role-loader.service'

/**
 * 统一有效角色 loader 的判据（AU-03 / REV-ARCH-07）：
 * - 一次加载统一给出 user / junction 绑定顺序 / realm 过滤 / 启用角色；
 * - 有效角色（SWITCH/COMBINE）与目标绑定角色（COMBINE override）同源；
 * - 请求级 memo：同一 ALS 请求内重复解析只打库一次、结果共享；请求结束即失效；
 * - 失败不写入 memo；`em` 不同不共享结果；无 ALS 上下文时退化为直读。
 */

const USER = '11111111-1111-4111-8111-111111111111'

interface IFakeUser {
  id: string
  roleMode: string
  currentRole: string | null
  realm?: string
  status?: boolean
  mfaSetup?: boolean
}

interface IFakeRole {
  id: string
  roleName: string
  status: boolean
  realm?: string
}

function createFixture(roleMode: IWalnutAdminConstRoleMode = WalnutAdminConstRoleMode.SWITCH) {
  const userRepo = {
    findUserByUserId: vi.fn(async (): Promise<IFakeUser | null> => ({
      id: USER,
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRole: 'role-low',
      realm: 'admin',
      status: true,
    })),
  }
  const roleRepo = {
    findRoleIdsByUserId: vi.fn(async () => ['role-root', 'role-low', 'role-disabled', 'role-app']),
    findByIds: vi.fn(async (ids: string[]) =>
      ids
        .map((id) => roleRepo.roles.get(id))
        .filter((role): role is IFakeRole => role !== undefined),
    ),
    roles: new Map<string, IFakeRole>([
      ['role-root', { id: 'role-root', roleName: 'root', status: true, realm: 'admin' }],
      ['role-low', { id: 'role-low', roleName: 'business', status: true, realm: 'admin' }],
      [
        'role-disabled',
        { id: 'role-disabled', roleName: 'disabled', status: false, realm: 'admin' },
      ],
      ['role-app', { id: 'role-app', roleName: 'app-root', status: true, realm: 'app' }],
    ]),
  }
  const functionalRole: IWalnutAdminConstAppSettingFunctionalRoleKeys<IWalnutAdminConstRoleMode> = {
    scope: WalnutAdminConstAppSettingScopeType.GLOBAL,
    globalValue: roleMode,
    localKey: 'roleMode',
    defaultRole: 'role-low',
  }
  const appSettings = {
    getFunctionalRole: vi.fn(async () => functionalRole),
  }
  const als = new ALSRequestService()

  const loader = new EffectiveRoleLoaderService(
    userRepo as never,
    roleRepo as never,
    appSettings as never,
    new SharedScopeResolverService(),
    als,
  )

  return { loader, userRepo, roleRepo, appSettings, als }
}

describe('effectiveRoleLoaderService：统一加载与选择', () => {
  it('loadUserRoleContext：按 junction 顺序过滤 realm/status，统一给出三类角色集合', async () => {
    const { loader } = createFixture()

    const context = await loader.loadUserRoleContext(USER, { requestedRealm: 'admin' })

    expect(context.realm).toBe('admin')
    expect(context.realmMismatch).toBe(false)
    expect(context.boundRoleIds).toEqual(['role-root', 'role-low', 'role-disabled', 'role-app'])
    expect(context.realmRoles.map((role) => role.id)).toEqual([
      'role-root',
      'role-low',
      'role-disabled',
    ])
    expect(context.enabledRoles.map((role) => role.id)).toEqual(['role-root', 'role-low'])
  })

  it('resolveEffectiveRoles：SWITCH 看 currentRole；COMBINE 看全部启用；目标保护 override=COMBINE', async () => {
    const switchFixture = createFixture(WalnutAdminConstRoleMode.SWITCH)
    const switchResolution = await switchFixture.loader.resolveEffectiveRoles(USER)
    expect(switchResolution?.effectiveRoleMode).toBe(WalnutAdminConstRoleMode.SWITCH)
    expect(switchResolution?.selection.roleNames).toEqual(['business'])
    expect(switchResolution?.selection.currentRoleName).toBe('business')

    const combineFixture = createFixture(WalnutAdminConstRoleMode.COMBINE)
    const combineResolution = await combineFixture.loader.resolveEffectiveRoles(USER)
    expect(combineResolution?.effectiveRoleMode).toBe(WalnutAdminConstRoleMode.COMBINE)
    expect(combineResolution?.selection.roleNames).toEqual(['root', 'business'])

    const targetResolution = await switchFixture.loader.resolveEffectiveRoles(USER, {
      effectiveRoleModeOverride: WalnutAdminConstRoleMode.COMBINE,
    })
    expect(targetResolution?.effectiveRoleModeSource).toBe('forced')
    expect(targetResolution?.selection.roleNames).toEqual(['root', 'business'])
  })

  it('requireEnabledUser=true：用户缺失/停用返回 null；错误 realm 标记 mismatch', async () => {
    const fixture = createFixture()
    fixture.userRepo.findUserByUserId.mockResolvedValueOnce(null)
    await expect(
      fixture.loader.resolveEffectiveRoles(USER, { requireEnabledUser: true }),
    ).resolves.toBeNull()

    fixture.userRepo.findUserByUserId.mockResolvedValueOnce({
      id: USER,
      roleMode: WalnutAdminConstRoleMode.SWITCH,
      currentRole: 'role-low',
      realm: 'admin',
      status: false,
    })
    await expect(
      fixture.loader.resolveEffectiveRoles(USER, { requireEnabledUser: true }),
    ).resolves.toBeNull()

    const context = await fixture.loader.loadUserRoleContext(USER, { requestedRealm: 'app' })
    expect(context.realmMismatch).toBe(true)
  })

  it('用户缺失的容错路径：effectiveRoleMode 回落 COMBINE，绑定角色按 admin 域保守判定', async () => {
    const fixture = createFixture()
    fixture.userRepo.findUserByUserId.mockResolvedValue(null)

    const resolution = await fixture.loader.resolveEffectiveRoles(USER)
    expect(resolution).not.toBeNull()
    expect(resolution?.effectiveRoleMode).toBe(WalnutAdminConstRoleMode.COMBINE)
    expect(resolution?.effectiveRoleModeSource).toBe('fallback')
    expect(resolution?.selection.roleNames).toEqual(['root', 'business'])
  })
})

describe('effectiveRoleLoaderService：请求级 memo 与失效边界', () => {
  let fixture: ReturnType<typeof createFixture>

  beforeEach(() => {
    fixture = createFixture()
  })

  it('同一 ALS 请求内重复解析：user/junction/roles/设置各只读一次', async () => {
    const first = await fixture.als.run(async () =>
      (async () => {
        const a = await fixture.loader.resolveEffectiveRoles(USER)
        const b = await fixture.loader.resolveEffectiveRoles(USER)
        return { a, b }
      })(),
    )

    expect(first.a).not.toBeNull()
    expect(first.b).not.toBeNull()
    expect(fixture.userRepo.findUserByUserId).toHaveBeenCalledTimes(1)
    expect(fixture.roleRepo.findRoleIdsByUserId).toHaveBeenCalledTimes(1)
    expect(fixture.roleRepo.findByIds).toHaveBeenCalledTimes(1)
    expect(fixture.appSettings.getFunctionalRole).toHaveBeenCalledTimes(1)
  })

  it('请求结束后缓存不跨请求：新 ALS store 重新加载（不产生跨请求陈旧权限）', async () => {
    await fixture.als.run(async () => fixture.loader.resolveEffectiveRoles(USER))
    await fixture.als.run(async () => fixture.loader.resolveEffectiveRoles(USER))

    expect(fixture.userRepo.findUserByUserId).toHaveBeenCalledTimes(2)
    expect(fixture.roleRepo.findRoleIdsByUserId).toHaveBeenCalledTimes(2)
    expect(fixture.roleRepo.findByIds).toHaveBeenCalledTimes(2)
  })

  it('同请求内角色模式/角色绑定变化后，新请求重新读取（配置/版本失效由上层保证）', async () => {
    const before = await fixture.als.run(async () => fixture.loader.resolveEffectiveRoles(USER))
    expect(before?.selection.roleNames).toEqual(['business'])

    // 模拟 Policy Center 更新 app.functional.role → 清快照 + 数据权限 epoch（新请求新 ALS）
    fixture.appSettings.getFunctionalRole.mockResolvedValue({
      scope: WalnutAdminConstAppSettingScopeType.GLOBAL,
      globalValue: WalnutAdminConstRoleMode.COMBINE,
      localKey: 'roleMode',
      defaultRole: 'role-low',
    })
    fixture.roleRepo.findRoleIdsByUserId.mockResolvedValue(['role-low'])

    const after = await fixture.als.run(async () => fixture.loader.resolveEffectiveRoles(USER))
    expect(after?.effectiveRoleMode).toBe(WalnutAdminConstRoleMode.COMBINE)
    expect(after?.selection.roleNames).toEqual(['business'])
    expect(fixture.userRepo.findUserByUserId).toHaveBeenCalledTimes(2)
  })

  it('失败不缓存：同请求内下一次调用重新尝试', async () => {
    await fixture.als.run(async () => {
      fixture.userRepo.findUserByUserId.mockRejectedValueOnce(new Error('db down'))
      await expect(fixture.loader.resolveEffectiveRoles(USER)).rejects.toThrow('db down')
      await expect(fixture.loader.resolveEffectiveRoles(USER)).resolves.not.toBeNull()
    })
    expect(fixture.userRepo.findUserByUserId).toHaveBeenCalledTimes(2)
  })

  it('不同 EntityManager 不共享 memo；bypassRequestCache 强制重算', async () => {
    const emA = {} as EntityManager
    const emB = {} as EntityManager

    await fixture.als.run(async () => {
      await fixture.loader.loadUserRoleContext(USER, { em: emA })
      await fixture.loader.loadUserRoleContext(USER, { em: emA })
      await fixture.loader.loadUserRoleContext(USER, { em: emB })
      await fixture.loader.loadUserRoleContext(USER, { em: emB, bypassRequestCache: true })
    })

    expect(fixture.userRepo.findUserByUserId).toHaveBeenCalledTimes(3)
    expect(fixture.roleRepo.findRoleIdsByUserId).toHaveBeenCalledTimes(3)
  })

  it('无 ALS 上下文：不缓存（纯单测/脚本/guard 阶段每次直读）', async () => {
    await fixture.loader.resolveEffectiveRoles(USER)
    await fixture.loader.resolveEffectiveRoles(USER)
    expect(fixture.userRepo.findUserByUserId).toHaveBeenCalledTimes(2)
  })

  it('并发同一 key 单飞：同请求内并行 resolve 只打库一次', async () => {
    await fixture.als.run(async () => {
      const [a, b, c] = await Promise.all([
        fixture.loader.resolveEffectiveRoles(USER),
        fixture.loader.resolveEffectiveRoles(USER),
        fixture.loader.loadUserRoleContext(USER),
      ])
      expect(a).not.toBeNull()
      expect(b).not.toBeNull()
      expect(c.realm).toBe('admin')
    })
    expect(fixture.userRepo.findUserByUserId).toHaveBeenCalledTimes(1)
    expect(fixture.roleRepo.findRoleIdsByUserId).toHaveBeenCalledTimes(1)
    expect(fixture.roleRepo.findByIds).toHaveBeenCalledTimes(1)
  })

  it('bypassRequestCache 重算后更新 memo：后续默认调用看到新值，不再回旧缓存', async () => {
    await fixture.als.run(async () => {
      const first = await fixture.loader.loadUserRoleContext(USER)
      expect(first.boundRoleIds).toEqual(['role-root', 'role-low', 'role-disabled', 'role-app'])

      fixture.roleRepo.findRoleIdsByUserId.mockResolvedValue(['role-root'])
      const bypassed = await fixture.loader.loadUserRoleContext(USER, {
        bypassRequestCache: true,
      })
      expect(bypassed.boundRoleIds).toEqual(['role-root'])

      // 不绕过也必须命中 bypass 写入的新 memo（修复前仍是旧的 4 个角色）
      const after = await fixture.loader.loadUserRoleContext(USER)
      expect(after.boundRoleIds).toEqual(['role-root'])
    })
    expect(fixture.userRepo.findUserByUserId).toHaveBeenCalledTimes(2)
    expect(fixture.roleRepo.findRoleIdsByUserId).toHaveBeenCalledTimes(2)
  })

  it('同请求写路径失效：invalidateRequestMemo(userId) 后重新读取角色与设置', async () => {
    await fixture.als.run(async () => {
      const before = await fixture.loader.resolveEffectiveRoles(USER)
      expect(before?.selection.roleNames).toEqual(['business'])

      fixture.roleRepo.findRoleIdsByUserId.mockResolvedValue(['role-low'])
      fixture.appSettings.getFunctionalRole.mockResolvedValue({
        scope: WalnutAdminConstAppSettingScopeType.GLOBAL,
        globalValue: WalnutAdminConstRoleMode.COMBINE,
        localKey: 'roleMode',
        defaultRole: 'role-low',
      })
      fixture.loader.invalidateRequestMemo(USER)

      const after = await fixture.loader.resolveEffectiveRoles(USER)
      expect(after?.effectiveRoleMode).toBe(WalnutAdminConstRoleMode.COMBINE)
      expect(after?.selection.roleNames).toEqual(['business'])
      expect(fixture.userRepo.findUserByUserId).toHaveBeenCalledTimes(2)
      expect(fixture.roleRepo.findRoleIdsByUserId).toHaveBeenCalledTimes(2)
      expect(fixture.appSettings.getFunctionalRole).toHaveBeenCalledTimes(2)
    })
  })

  it('同请求策略/设置事件失效：auth.policy.changed(app.functional.role) 清空 memo', async () => {
    const emitter = new EventEmitter()
    const loaderWithEmitter = new EffectiveRoleLoaderService(
      fixture.userRepo as never,
      fixture.roleRepo as never,
      fixture.appSettings as never,
      new SharedScopeResolverService(),
      fixture.als,
      emitter as never,
    )
    loaderWithEmitter.onModuleInit()

    await fixture.als.run(async () => {
      const before = await loaderWithEmitter.resolveEffectiveRoles(USER)
      expect(before?.selection.roleNames).toEqual(['business'])

      fixture.roleRepo.findRoleIdsByUserId.mockResolvedValue(['role-root'])
      emitter.emit(WalnutAdminConstAppEvent.AUTH_POLICY_CHANGED, {
        key: 'app.functional.role',
      })

      const after = await loaderWithEmitter.resolveEffectiveRoles(USER)
      expect(after?.selection.roleNames).toEqual(['root'])
    })
    expect(fixture.roleRepo.findRoleIdsByUserId).toHaveBeenCalledTimes(2)

    loaderWithEmitter.onModuleDestroy()
  })

  it('realm 维度隔离：同一用户不同 requestedRealm 的 memo 互不覆盖', async () => {
    await fixture.als.run(async () => {
      const admin = await fixture.loader.loadUserRoleContext(USER, { requestedRealm: 'admin' })
      const app = await fixture.loader.loadUserRoleContext(USER, { requestedRealm: 'app' })
      const againAdmin = await fixture.loader.loadUserRoleContext(USER, {
        requestedRealm: 'admin',
      })

      expect(admin.realm).toBe('admin')
      expect(admin.realmMismatch).toBe(false)
      expect(app.realm).toBe('admin')
      expect(app.realmMismatch).toBe(true)
      expect(againAdmin.realmMismatch).toBe(false)
      // 不同 realm 的 context 分开缓存，但底层 user/junction 仍共享同一条请求级 memo
      expect(fixture.roleRepo.findRoleIdsByUserId).toHaveBeenCalledTimes(1)
    })
  })
})

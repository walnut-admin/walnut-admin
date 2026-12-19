import type { EntityManager } from 'typeorm'
import {
  WalnutAdminConstAppRealmDefaultRole,
  WalnutAdminConstSafeRoleId,
} from '@walnut-server/const/role'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { describe, expect, it, vi } from 'vitest'
import { SysUserSharedService } from '../user.shared.service'

/**
 * 复审：
 * 登录 payload 的 `av` 必须在角色组装**之前**读取（防「新 av + 旧 root 角色」）；
 * switchRole / switchRoleMode 先 bump 再写库（bump 失败不得留下 fail-open）。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const EM = { marker: 'em' } as unknown as EntityManager

function makeService(options: { bumpError?: Error; defaultRole?: string } = {}) {
  const order: string[] = []

  const cacheAuthzService = {
    getVersion: vi.fn(async () => {
      order.push('version')
      return 1
    }),
    bumpVersion: vi.fn(async () => {
      order.push('bump')
      if (options.bumpError !== undefined) throw options.bumpError
      return 2
    }),
  }
  const cacheAppSettingsService = {
    getFunctionalRole: vi.fn(async () => ({
      defaultRole: options.defaultRole ?? 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6',
    })),
  }
  const sysUserRepoService = {
    attachPopulatedRoles: vi.fn(async (user: Record<string, unknown>) => {
      order.push('roles')
      return {
        ...user,
        roles_list: [{ id: 'role-1', roleName: 'admin', status: true }],
        roles_count: 1,
      }
    }),
    populatedRolesList: vi.fn(async () => [{ id: 'role-1', roleName: 'admin', status: true }]),
    findUserByUserId: vi.fn(async () => ({ id: USER_ID, roleMode: 'switchable' })),
    findUserByIdAndUpdate: vi.fn(async () => {
      order.push('update')
      return { id: USER_ID }
    }),
    createUser: vi.fn(async (payload: Record<string, unknown>) => {
      order.push('create')
      return {
        id: USER_ID,
        userName: payload.userName ?? 'generated',
        currentRole: payload.currentRole ?? null,
        roleMode: payload.roleMode,
        status: true,
        mfaSetup: false,
        realm: payload.realm,
      }
    }),
  }
  const tokenService = {
    getJwtAccessTokenPayload: vi.fn(async () => {
      order.push('token')
      return {
        userId: USER_ID,
        userName: 'spec',
        roleIds: ['role-1'],
        roleNames: ['admin'],
        currentRole: 'role-1',
        roleMode: 'switchable',
        currentRoleName: 'admin',
        mfaSetup: false,
        mfaVerified: false,
      }
    }),
  }
  const userDevice = {
    getUserDeviceTrusted: vi.fn(async () => {
      order.push('trusted')
      return false
    }),
  }
  const cachePermissions = { delPermissionsForUser: vi.fn(async () => undefined) }
  const dataScopeInvalidator = { invalidateForUser: vi.fn(async () => undefined) }

  const service = new SysUserSharedService(
    cacheAppSettingsService as never,
    tokenService as never,
    userDevice as never,
    sysUserRepoService as never,
    cachePermissions as never,
    cacheAuthzService as never,
    dataScopeInvalidator,
  )

  return { service, order, cacheAuthzService, sysUserRepoService, userDevice }
}

describe('sysUserSharedService：av 读取顺序', () => {
  it('getVersion 先于角色组装，payload 携带组装前的 av', async () => {
    const mocks = makeService()

    const payload = await mocks.service.getAccessTokenPayloadWhenUserExisted(
      {
        id: USER_ID,
        userName: 'spec',
        currentRole: 'role-1',
        roleMode: 'switchable',
        status: true,
        mfaSetup: false,
      } as never,
      'device-1',
      EM,
    )

    expect(mocks.order).toEqual(['version', 'roles', 'trusted', 'token'])
    expect(payload.av).toBe(1)
    // trust 读取必须走调用方事务：QR exchange 在同一事务里先 touch last_active_at，
    // 不传 em（池级 manager）看不到未提交写，会把刚活跃的已信任设备判回不可信。
    expect(mocks.userDevice.getUserDeviceTrusted).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      'device-1',
      EM,
    )
  })
})

describe('sysUserSharedService：匿名注册的 realm 闸（小程序首登）', () => {
  it('app realm 自助注册：建号并授予 app-user（SELF、零菜单），不再 40108', async () => {
    const mocks = makeService()

    const payload = await mocks.service.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser(
      {},
      'device-1',
      EM,
      'miniapp',
    )

    expect(mocks.sysUserRepoService.createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        realm: 'app',
        roles: [WalnutAdminConstAppRealmDefaultRole.ID],
        currentRole: WalnutAdminConstAppRealmDefaultRole.ID,
      }),
      EM,
    )
    expect(payload.userId).toBe(USER_ID)
  })

  it('app realm 建号不套用 admin 的 defaultRole 设置（app 用户不进入后台角色轴）', async () => {
    const mocks = makeService({ defaultRole: 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6' })

    await mocks.service.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser(
      {},
      'device-1',
      EM,
      'miniapp',
    )

    const payload = mocks.sysUserRepoService.createUser.mock.calls[0]?.[0] as Record<
      string,
      unknown
    >
    expect(payload.roles).toEqual([WalnutAdminConstAppRealmDefaultRole.ID])
    expect(payload.roles).not.toContain('d6e8ca57-1faf-56d7-b090-9ff0c0b78ce6')
  })

  it('p0：未显式传 realm 时默认注册 app 域（REGISTRATION_POLICY 取代载体推导）', async () => {
    const mocks = makeService()

    const payload = await mocks.service.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser(
      {},
      'device-1',
      EM,
      'admin-web',
    )

    expect(mocks.sysUserRepoService.createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        realm: 'app',
        roles: [WalnutAdminConstAppRealmDefaultRole.ID],
      }),
      EM,
    )
    expect(payload.userId).toBe(USER_ID)
  })

  it('显式 realm=admin 时保持原行为：建号并走正常 payload 组装', async () => {
    const mocks = makeService()

    const payload = await mocks.service.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser(
      { realm: 'admin' },
      'device-1',
      EM,
      'admin-web',
    )

    expect(mocks.sysUserRepoService.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ realm: 'admin' }),
      EM,
    )
    expect(payload.userId).toBe(USER_ID)
  })

  it('脏 defaultRole=safe role 时 admin realm 注册在建用户之前拒绝（不产出 root junction）', async () => {
    const safeRoleId = WalnutAdminConstSafeRoleId[0]
    if (safeRoleId === undefined) throw new Error('WalnutAdminConstSafeRoleId 不应为空')
    // 大小写变体也不能绕过
    const mocks = makeService({ defaultRole: safeRoleId.toUpperCase() })

    await expect(
      mocks.service.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser(
        { realm: 'admin' },
        'device-1',
        EM,
        'admin-web',
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)

    expect(mocks.sysUserRepoService.createUser).not.toHaveBeenCalled()
  })
})

describe('sysUserSharedService：switchRole 先 bump 后写', () => {
  it('bump 成功后才写 currentRole', async () => {
    const mocks = makeService()

    await mocks.service.switchRole(USER_ID, 'role-1')

    expect(mocks.order).toEqual(['bump', 'update'])
  })

  it('bump 失败 → 5xx 且不写库（不 fail-open）', async () => {
    const boom = new Error('redis down')
    const mocks = makeService({ bumpError: boom })

    await expect(mocks.service.switchRole(USER_ID, 'role-1')).rejects.toThrow('redis down')

    expect(mocks.sysUserRepoService.findUserByIdAndUpdate).not.toHaveBeenCalled()
  })

  it('switchRoleMode 同样先 bump 后写；bump 失败不写库', async () => {
    const ok = makeService()
    await ok.service.switchRoleMode(USER_ID, 'combinable')
    expect(ok.order).toEqual(['bump', 'update'])

    const fail = makeService({ bumpError: new Error('redis down') })
    await expect(fail.service.switchRoleMode(USER_ID, 'combinable')).rejects.toThrow('redis down')
    expect(fail.sysUserRepoService.findUserByIdAndUpdate).not.toHaveBeenCalled()
  })
})

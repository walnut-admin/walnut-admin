import type { EntityManager } from 'typeorm'
import {
  WalnutAdminConstAppDefaultRole,
  WalnutAdminConstSafeRoleId,
} from '@walnut-server/const/role'
import { describe, expect, it, vi } from 'vitest'
import { SysUserSharedService } from '../user.shared.service'

/**
 * 复审：
 * 登录 payload 的 `av` 必须在角色组装**之前**读取（防「新 av + 旧 root 角色」）；
 * switchRole / switchRoleMode 先 bump 再写库（bump 失败不得留下 fail-open）。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const EM = { marker: 'em' } as unknown as EntityManager

function makeService(options: { bumpError?: Error } = {}) {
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

describe('sysUserSharedService：公共自助注册默认角色', () => {
  it('公共自助注册（任意 clientType）：建号并授予最低权限 app-user（SELF、零菜单）', async () => {
    const mocks = makeService()

    const payload = await mocks.service.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser(
      {},
      'device-1',
      EM,
      'miniapp',
    )

    expect(mocks.sysUserRepoService.createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        roles: [WalnutAdminConstAppDefaultRole.ID],
        currentRole: WalnutAdminConstAppDefaultRole.ID,
      }),
      EM,
    )
    expect(payload.userId).toBe(USER_ID)
  })

  it('admin-web 入口同样只授予 app-user（不再有账号维度分支）', async () => {
    const mocks = makeService()

    const payload = await mocks.service.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser(
      {},
      'device-1',
      EM,
      'admin-web',
    )

    expect(mocks.sysUserRepoService.createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        roles: [WalnutAdminConstAppDefaultRole.ID],
      }),
      EM,
    )
    expect(payload.userId).toBe(USER_ID)
  })

  it('payload 里的 roles_list 不能带入新用户默认角色（安全角色不公开注册）', async () => {
    const mocks = makeService()
    const safeRoleId = WalnutAdminConstSafeRoleId[0]
    if (safeRoleId === undefined) throw new Error('WalnutAdminConstSafeRoleId 不应为空')

    await mocks.service.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser(
      { roles_list: [{ id: safeRoleId }] } as never,
      'device-1',
      EM,
      'admin-web',
    )

    const created = mocks.sysUserRepoService.createUser.mock.calls[0]?.[0] as Record<
      string,
      unknown
    >
    expect(created.roles).toEqual([WalnutAdminConstAppDefaultRole.ID])
    expect(created.roles).not.toContain(safeRoleId)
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

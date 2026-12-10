import type { EntityManager } from 'typeorm'
import { describe, expect, it, vi } from 'vitest'
import { SysUserSharedService } from '../user.shared.service'

/**
 * 第二轮复审（2026-12-11）：
 * - P0：登录 payload 的 `av` 必须在角色组装**之前**读取（防「新 av + 旧 root 角色」）；
 * - P1-6：switchRole / switchRoleMode 先 bump 再写库（bump 失败不得留下 fail-open）。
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
    {} as never,
    tokenService as never,
    userDevice as never,
    sysUserRepoService as never,
    cachePermissions as never,
    cacheAuthzService as never,
    dataScopeInvalidator,
  )

  return { service, order, cacheAuthzService, sysUserRepoService }
}

describe('sysUserSharedService：av 读取顺序（P0）', () => {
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
  })
})

describe('sysUserSharedService：switchRole 先 bump 后写（P1-6）', () => {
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

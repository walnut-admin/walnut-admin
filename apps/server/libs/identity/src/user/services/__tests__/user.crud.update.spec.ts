import type { EntityManager } from 'typeorm'
import { WalnutAdminConstSafeRoleId } from '@walnut-server/const/role'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { describe, expect, it, vi } from 'vitest'
import { SysUserCrudService } from '../user.crud.service'

/**
 * update 的 roles 写入必须与 create 同口径 ——
 * root / developer（safe role）不可由普通管理员授予。
 * 同时钉 的失效点：roles / status / roleMode 变化 ⇒ 权限缓存清理 + 授权版本 INCR；
 * 只改资料（nickName 等）不 bump（避免无意义的全员掉线）。
 */

const TARGET_ID = '11111111-1111-4111-8111-111111111111'
const EM = { marker: 'entity-manager' } as unknown as EntityManager
const SAFE_ROLE = WalnutAdminConstSafeRoleId[0]

function makeService() {
  const update = vi.fn(async () => ({ id: TARGET_ID }))
  const delPermissionsForUser = vi.fn(async () => undefined)
  const bumpVersion = vi.fn(async () => 1)
  const invalidateForUser = vi.fn(async () => undefined)

  const service = new SysUserCrudService(
    { update } as never,
    {} as never,
    {} as never,
    { delPermissionsForUser } as never,
    {} as never,
    { bumpVersion } as never,
    { invalidateForUser },
  )

  return { service, update, delPermissionsForUser, bumpVersion, invalidateForUser }
}

function makeCreateService(defaultRole = 'role-default') {
  const create = vi.fn(async () => ({ id: TARGET_ID }))

  const service = new SysUserCrudService(
    { create } as never,
    {} as never,
    { getFunctionalRole: async () => ({ defaultRole }) } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  )

  return { service, create }
}

describe('userCrudService.update：AUTHZ-07 safe role 写路径', () => {
  it('rejects-safe-role-on-update：roles 含 root/developer → 40000，且不落库', async () => {
    if (SAFE_ROLE === undefined) throw new Error('WalnutAdminConstSafeRoleId 不应为空')
    const mocks = makeService()

    await expect(
      mocks.service.update(TARGET_ID, { roles: [SAFE_ROLE] }, EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)

    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.bumpVersion).not.toHaveBeenCalled()
  })

  it('普通角色整组替换 → 清权限缓存 + 授权版本 INCR + data-scope 失效', async () => {
    const mocks = makeService()
    const BUSINESS_ROLE = '22222222-2222-4222-8222-222222222222'

    await mocks.service.update(TARGET_ID, { roles: [BUSINESS_ROLE] }, EM)

    expect(mocks.update).toHaveBeenCalledOnce()
    expect(mocks.delPermissionsForUser).toHaveBeenCalledExactlyOnceWith(TARGET_ID)
    expect(mocks.bumpVersion).toHaveBeenCalledExactlyOnceWith(TARGET_ID)
    expect(mocks.invalidateForUser).toHaveBeenCalledExactlyOnceWith(TARGET_ID)
  })

  it('status 变更（禁用/启用）→ 授权版本 INCR（旧 AT 下一次请求即 40120）', async () => {
    const mocks = makeService()

    await mocks.service.update(TARGET_ID, { status: false }, EM)

    expect(mocks.bumpVersion).toHaveBeenCalledExactlyOnceWith(TARGET_ID)
    expect(mocks.delPermissionsForUser).not.toHaveBeenCalled()
  })

  it('roleMode 变更 → 授权版本 INCR', async () => {
    const mocks = makeService()

    await mocks.service.update(TARGET_ID, { roleMode: 'combinable' }, EM)

    expect(mocks.bumpVersion).toHaveBeenCalledExactlyOnceWith(TARGET_ID)
  })

  it('userName 变更 → 授权版本 INCR（旧 AT 的旧名立即失效，旧名可安全复用）', async () => {
    const mocks = makeService()

    await mocks.service.update(TARGET_ID, { userName: 'renamed-user' }, EM)

    expect(mocks.update).toHaveBeenCalledOnce()
    expect(mocks.bumpVersion).toHaveBeenCalledExactlyOnceWith(TARGET_ID)
    // 旧 AT 的 userName 是登录 / 口令写腿的展示值；版本 INCR 即令其失效（旧名可复用）
    expect(mocks.invalidateForUser).toHaveBeenCalledExactlyOnceWith(TARGET_ID)
  })

  it('只改资料（nickName）→ 不 bump（不制造无意义掉线）', async () => {
    const mocks = makeService()

    await mocks.service.update(TARGET_ID, { nickName: 'newname' }, EM)

    expect(mocks.update).toHaveBeenCalledOnce()
    expect(mocks.bumpVersion).not.toHaveBeenCalled()
    expect(mocks.delPermissionsForUser).not.toHaveBeenCalled()
  })

  it('p0-b：大写 safe role id 不能绕过 update 校验（UUID 归一比较）', async () => {
    if (SAFE_ROLE === undefined) throw new Error('WalnutAdminConstSafeRoleId 不应为空')
    const mocks = makeService()

    await expect(
      mocks.service.update(TARGET_ID, { roles: [SAFE_ROLE.toUpperCase()] }, EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)

    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('p0-b：混合大小写 safe role id 不能绕过 create 校验（UUID 归一比较）', async () => {
    if (SAFE_ROLE === undefined) throw new Error('WalnutAdminConstSafeRoleId 不应为空')
    const mixedCaseRole = SAFE_ROLE.split('')
      .map((char, index) => (index % 2 === 0 ? char.toUpperCase() : char))
      .join('')
    const mocks = makeCreateService()

    await expect(mocks.service.create({ roles: [mixedCaseRole] }, EM)).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )

    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('roles 缺省回落到 defaultRole 后必须再校验 safe role（脏 defaultRole=root）', async () => {
    if (SAFE_ROLE === undefined) throw new Error('WalnutAdminConstSafeRoleId 不应为空')
    const mocks = makeCreateService(SAFE_ROLE)

    await expect(mocks.service.create({ userName: 'fallback-probe' }, EM)).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )

    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('正常 defaultRole 仍可回落（visitor）', async () => {
    const mocks = makeCreateService('d6e8ca57-1faf-56d7-b090-9ff0c0b78ce6')

    await mocks.service.create({ userName: 'normal-fallback' }, EM)

    expect(mocks.create).toHaveBeenCalledOnce()
  })
})

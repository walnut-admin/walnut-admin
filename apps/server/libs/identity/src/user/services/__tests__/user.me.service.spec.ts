import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { describe, expect, it, vi } from 'vitest'
import { SysUserMeService } from '../user.me.service'

/**
 * BE-07：自助资料更新的字段白名单。
 * DTO 已摘除 `userName`（全局 whitelist 会拒掉），服务层再做一层：直接调用方
 * 传入 userName / status / roles / roleMode 等授权输入一律 40000 且不落库；
 * 只允许 nickName / avatar / description / gender 四个展示字段。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'

function makeService() {
  const findUserByIdAndUpdate = vi.fn(async (_id: string, payload: object) => payload)
  const service = new SysUserMeService({ findUserByIdAndUpdate } as never, {} as never, {} as never)
  return { service, findUserByIdAndUpdate }
}

describe('sysUserMeService.updateProfile：BE-07 字段白名单', () => {
  it('允许的展示字段（nickName/avatar/description/gender）原样更新', async () => {
    const { service, findUserByIdAndUpdate } = makeService()

    await service.updateProfile(USER_ID, {
      nickName: 'nick',
      avatar: 'https://a/b.png',
      description: 'desc',
      gender: 1,
      // DTO 未提供的字段保持 undefined 不进入 update
      userName: undefined,
    })

    expect(findUserByIdAndUpdate).toHaveBeenCalledExactlyOnceWith(USER_ID, {
      nickName: 'nick',
      avatar: 'https://a/b.png',
      description: 'desc',
      gender: 1,
    })
  })

  it('userName → 40000 且不落库（用户名变更必须走管理员 / 再认证流程）', async () => {
    const { service, findUserByIdAndUpdate } = makeService()

    const error = await service
      .updateProfile(USER_ID, { userName: 'renamed', nickName: 'nick' })
      .then(() => null)
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionBadRequest)
    expect((error as WalnutAdminExceptionBadRequest).getResponse()).toMatchObject({
      errCode: 40000,
      errMsg: 'business.auth.profileFieldNotEditable',
      _devMsg: 'profile field(s) not editable: userName',
    })
    expect(findUserByIdAndUpdate).not.toHaveBeenCalled()
  })

  it.each([
    ['status', { status: false }],
    ['roleMode', { roleMode: 'combinable' }],
    ['roles', { roles: [] }],
    ['deptId', { deptId: null }],
    ['realm', { realm: 'admin' }],
  ] as const)('授权/内部字段 %s → 40000 且不落库', async (_field, patch) => {
    const { service, findUserByIdAndUpdate } = makeService()

    await expect(service.updateProfile(USER_ID, patch as never)).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )
    expect(findUserByIdAndUpdate).not.toHaveBeenCalled()
  })
})

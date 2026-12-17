import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import { USER_AGE_MAX, USER_AGE_MIN, USER_NICKNAME_MAX_LENGTH } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { SysUserMeService } from '../user.me.service'

/**
 * BE-07 / AU-19：自助资料更新的字段白名单与值域兜底。
 * DTO 已摘除 `userName`（全局 whitelist 会拒掉），服务层再做一层：直接调用方
 * 传入 userName / status / roles / roleMode 等授权输入一律 40000 且不落库；
 * 只允许 nickName / avatar / description / gender / age 五个展示字段，
 * 并对长度 / 控制字符 / 头像协议 / age 范围做绕过 DTO 时的兜底校验（40099）。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'

function makeService() {
  const findUserByIdAndUpdate = vi.fn(async (_id: string, payload: object) => payload)
  const service = new SysUserMeService({ findUserByIdAndUpdate } as never, {} as never, {} as never)
  return { service, findUserByIdAndUpdate }
}

describe('sysUserMeService.updateProfile：字段白名单', () => {
  it('允许的展示字段（nickName/avatar/description/gender/age）原样更新', async () => {
    const { service, findUserByIdAndUpdate } = makeService()

    await service.updateProfile(USER_ID, {
      nickName: 'nick',
      avatar: 'https://a/b.png',
      description: 'desc',
      gender: 1,
      age: 28,
      // DTO 未提供的字段保持 undefined 不进入 update
      userName: undefined,
    })

    expect(findUserByIdAndUpdate).toHaveBeenCalledExactlyOnceWith(USER_ID, {
      nickName: 'nick',
      avatar: 'https://a/b.png',
      description: 'desc',
      gender: 1,
      age: 28,
    })
  })

  it('age 边界 1 / 150 与显式 null 清空允许；可选字段缺失不进入 update', async () => {
    const { service, findUserByIdAndUpdate } = makeService()

    await service.updateProfile(USER_ID, { nickName: null, age: USER_AGE_MIN })
    await service.updateProfile(USER_ID, { nickName: 'x', age: USER_AGE_MAX })
    await service.updateProfile(USER_ID, {
      nickName: 'x',
      description: null,
      avatar: null,
      age: null,
    })

    expect(findUserByIdAndUpdate).toHaveBeenNthCalledWith(1, USER_ID, {
      nickName: null,
      age: USER_AGE_MIN,
    })
    expect(findUserByIdAndUpdate).toHaveBeenNthCalledWith(2, USER_ID, {
      nickName: 'x',
      age: USER_AGE_MAX,
    })
    expect(findUserByIdAndUpdate).toHaveBeenNthCalledWith(3, USER_ID, {
      nickName: 'x',
      description: null,
      avatar: null,
      age: null,
    })
  })

  it('gender 是 NOT NULL 列：显式 null → 受控 40000 且不落库', async () => {
    const { service, findUserByIdAndUpdate } = makeService()

    const error = await service
      .updateProfile(USER_ID, { nickName: 'x', gender: null as never })
      .then(() => null)
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionBadRequest)
    expect((error as WalnutAdminExceptionBadRequest).getResponse()).toMatchObject({
      errCode: 40000,
      errMsg: 'business.auth.profileFieldCannotBeNull',
    })
    expect(findUserByIdAndUpdate).not.toHaveBeenCalled()
  })

  it.each([
    ['age 下界-1', { age: USER_AGE_MIN - 1 }],
    ['age 上界+1', { age: USER_AGE_MAX + 1 }],
    ['age 小数', { age: 1.5 }],
    ['age 字符串', { age: '30' }],
    ['nickName 超长', { nickName: 'n'.repeat(USER_NICKNAME_MAX_LENGTH + 1) }],
    ['nickName 控制字符', { nickName: 'bad\u0000name' }],
    ['avatar javascript 协议', { avatar: 'javascript:alert(1)' }],
    ['avatar 协议相对 URL', { avatar: '//evil.example/x.png' }],
    ['avatar 超长', { avatar: `https://x/${'a'.repeat(1100)}` }],
  ] as const)('绕过 DTO 的非法值 %s → 40099 且不落库', async (_label, patch) => {
    const { service, findUserByIdAndUpdate } = makeService()

    await expect(
      service.updateProfile(USER_ID, { nickName: 'ok', ...patch } as never),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
    expect(findUserByIdAndUpdate).not.toHaveBeenCalled()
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

import type { EntityManager } from 'typeorm'
import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { AuthOpaqueAdminService } from '../opaque.admin.service'

/**
 * 管理端按 id 操作用户的部门天花板收口。
 * 背景：清密 / 改密操作的是 RLS 豁免表（`sys_user_identity`），行级策略
 * 拦不住；服务层必须在写路径之前调用 `DataScopeService.assertUserInScope`。
 * 本用例钉住三条写入口（start / finish / clear）都在**任何数据写之前**做判定，
 * 受限管理员越出部门天花板时直接 40105。
 */

const ACTOR = '11111111-1111-4111-8111-111111111111'
const TARGET = '22222222-2222-4222-8222-222222222222'
const EM = { marker: 'em' } as unknown as EntityManager

function makeService(options: { allowed: boolean }) {
  const assertUserInScope = options.allowed
    ? vi.fn(async () => undefined)
    : vi.fn(async () => {
        throw new WalnutAdminExceptionNoAccessPermission()
      })
  const findUserByUserId = vi.fn(async () => ({
    id: TARGET,
    userName: 'target',
  }))
  const startChangePassword = vi.fn(async () => 'res')
  const finishChangePassword = vi.fn(async () => true)
  const deleteByUserIdTypeAndPurpose = vi.fn(async () => undefined)
  const findByUserIdTypeAndPurpose = vi.fn(async () => ({ id: 'identity-1' }))
  const doSignout = vi.fn(async () => undefined)
  const emit = vi.fn()

  const service = new AuthOpaqueAdminService(
    { startChangePassword, finishChangePassword } as never,
    { findUserByUserId } as never,
    { findByUserIdTypeAndPurpose, deleteByUserIdTypeAndPurpose } as never,
    { doSignout } as never,
    { assertUserInScope } as never,
    { emit } as never,
    {
      assertIdentifierNotLocked: async () => undefined,
      clearIdentifierFailures: async () => undefined,
    },
  )

  return {
    service,
    assertUserInScope,
    deleteByUserIdTypeAndPurpose,
    startChangePassword,
    finishChangePassword,
    doSignout,
    emit,
  }
}

describe('authOpaqueAdminService：P2-4 部门天花板', () => {
  it('start：越界 → 40105，且不读用户 / 不启动改密', async () => {
    const mocks = makeService({ allowed: false })

    await expect(
      mocks.service.startChangePassword({ id: TARGET, start: 'x' }, ACTOR),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionNoAccessPermission)
    expect(mocks.assertUserInScope).toHaveBeenCalledWith(ACTOR, TARGET)
    expect(mocks.startChangePassword).not.toHaveBeenCalled()
  })

  it('finish：越界 → 40105，且不写 identity / 不登出', async () => {
    const mocks = makeService({ allowed: false })

    await expect(
      mocks.service.finishChangePassword({ id: TARGET, finish: 'x' }, EM, ACTOR),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionNoAccessPermission)
    expect(mocks.finishChangePassword).not.toHaveBeenCalled()
    expect(mocks.doSignout).not.toHaveBeenCalled()
  })

  it('clear：越界 → 40105，且不删 password identity', async () => {
    const mocks = makeService({ allowed: false })

    await expect(mocks.service.clearPassword(TARGET, EM, ACTOR)).rejects.toBeInstanceOf(
      WalnutAdminExceptionNoAccessPermission,
    )
    expect(mocks.deleteByUserIdTypeAndPurpose).not.toHaveBeenCalled()
  })

  it('范围内 → 正常执行清密（判定在写之前，放行后照常撤销会话）', async () => {
    const mocks = makeService({ allowed: true })

    await expect(mocks.service.clearPassword(TARGET, EM, ACTOR)).resolves.toBe(true)
    expect(mocks.assertUserInScope).toHaveBeenCalledWith(ACTOR, TARGET, EM)
    expect(mocks.deleteByUserIdTypeAndPurpose).toHaveBeenCalledOnce()
    expect(mocks.doSignout).toHaveBeenCalledOnce()
    // 2B：成功路径审计（actor / target / reason / operation），不含 secret
    expect(mocks.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'admin_sensitive',
        outcome: 'success',
        actorId: ACTOR,
        targetUserId: TARGET,
        reason: 'admin-password-clear',
        meta: { operation: 'password-clear' },
      }),
    )
  })

  it('范围内 + 显式 reason → 审计使用调用方原因', async () => {
    const mocks = makeService({ allowed: true })

    await mocks.service.clearPassword(TARGET, EM, ACTOR, ' 工单 OPS-42 ')

    expect(mocks.emit).toHaveBeenCalledWith(expect.objectContaining({ reason: '工单 OPS-42' }))
  })
})

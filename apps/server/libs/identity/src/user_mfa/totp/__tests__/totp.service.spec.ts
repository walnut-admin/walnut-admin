import type { EntityManager } from 'typeorm'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { describe, expect, it, vi } from 'vitest'
import { SysUserMfaTotpService } from '../totp.service'

/**
 * ②：TOTP unbind 同步回落 `sys_user.mfa_setup`。
 * 判据两条：
 * 1) 删行成功 ⇒ 同一个 em 上再写一次 `mfaSetup: false`（账号级标志不留给 cron）；
 * 2) 没有 totp 行 ⇒ 仍 40401，且**不碰**账号级标志（避免「没解绑成功却把 MFA 标记清掉」）。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const EM = { marker: 'entity-manager' } as unknown as EntityManager

function createService(deleteCount: number) {
  const deleteByUserIdAndType = vi.fn(async () => deleteCount)
  const findUserByIdAndUpdate = vi.fn(async () => ({ id: USER_ID }))

  const service = new SysUserMfaTotpService(
    { deleteByUserIdAndType } as never,
    { get: () => 'spec-app' } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { findUserByIdAndUpdate } as never,
    { assertCanManageFactors: async () => ({ firstSetup: true }) } as never,
    {
      assertEnrollTicket: async () => undefined,
      consumeEnrollTicket: async () => undefined,
    },
  )

  return { service, deleteByUserIdAndType, findUserByIdAndUpdate }
}

/**
 * （微修复）：40119 的 mfa 下发判据只认「启用中且 secret 非空」的 totp 行。
 * status=true 但 secret 为空的坏行会让 40119 下发 mfa，而校验核心（读 secret 时报
 * 40401 / 解密失败）永远验不过 —— 用户被卡在验证弹窗里。判据与 verify 读取口径同源：
 * 走 `findTotpWithSecretByUserId`（status=true + addSelect secret），secret 为空即视为未启用。
 */
describe('isTotpEnabled：status=true 且 secret 非空才算启用（P3-3）', () => {
  function createTotpEnabledService(row: { totpSecretCiphertext: string | null } | null) {
    const findTotpWithSecretByUserId = vi.fn(async () => row)

    const service = new SysUserMfaTotpService(
      { findTotpWithSecretByUserId } as never,
      { get: () => 'spec-app' } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { assertCanManageFactors: async () => ({ firstSetup: true }) } as never,
      {
        assertEnrollTicket: async () => undefined,
        consumeEnrollTicket: async () => undefined,
      },
    )

    return { service, findTotpWithSecretByUserId }
  }

  it('启用中且 secret 非空 ⇒ true（读口径走带 secret 的通道）', async () => {
    const { service, findTotpWithSecretByUserId } = createTotpEnabledService({
      totpSecretCiphertext: 'encrypted-secret',
    })

    await expect(service.isTotpEnabled(USER_ID, EM)).resolves.toBe(true)
    expect(findTotpWithSecretByUserId).toHaveBeenCalledExactlyOnceWith(USER_ID, EM)
  })

  it('status=true 但 secret=null（坏行）⇒ false（不向用户下发永远验不过的 mfa）', async () => {
    const { service } = createTotpEnabledService({ totpSecretCiphertext: null })

    await expect(service.isTotpEnabled(USER_ID, EM)).resolves.toBe(false)
  })

  it('secret 为空串（坏行）⇒ false', async () => {
    const { service } = createTotpEnabledService({ totpSecretCiphertext: '' })

    await expect(service.isTotpEnabled(USER_ID, EM)).resolves.toBe(false)
  })

  it('无启用行（status=false / 未绑定）⇒ false', async () => {
    const { service } = createTotpEnabledService(null)

    await expect(service.isTotpEnabled(USER_ID, EM)).resolves.toBe(false)
  })
})

/**
 * Auth 内核审计：备用码耗尽 / 最后一个因子被停用 ⇒ `sys_user.mfa_setup`
 * 在**同一事务**立即回落 false，不等日 cron。
 *
 * 背景：备用码用完会把 totp 行 `status=false`，而 `mfa_setup` 仍是 true —— 形成
 * 「mfa_setup=true + 零启用因子」的脏状态；审计要求账号级标志与因子状态同事务收敛。
 */
describe('备用码耗尽 / 停用最后一个因子：同步 mfa_setup ', () => {
  function createVerifyService(options: { enabledTypeCount: number }) {
    const totpRow = {
      id: 'mfa-1',
      userId: USER_ID,
      type: 'totp' as const,
      status: true,
      totpSecretCiphertext: 'encrypted-secret',
      backupCodesCiphertext: ['encrypted-backup-code'],
      lastUsedAt: null as Date | null,
    }
    const findTotpWithSecretAndBackupCodesByUserId = vi.fn(async () => totpRow)
    const saveMfa = vi.fn(async () => totpRow)
    const countEnabledMfaTypesByUserId = vi.fn(async () => options.enabledTypeCount)
    const findUserByIdAndUpdate = vi.fn(async () => ({ id: USER_ID }))

    const service = new SysUserMfaTotpService(
      {
        findTotpWithSecretAndBackupCodesByUserId,
        saveMfa,
        countEnabledMfaTypesByUserId,
      } as never,
      { get: () => 'spec-app' } as never,
      {} as never,
      {
        formatBackupCode: (code: string) => code.toUpperCase(),
        validateBackupCodeFormat: () => true,
        verifyBackupCodeHash: () => true,
      } as never,
      {
        decrypt: (value: string) => (value === 'encrypted-backup-code' ? 'stored-hash' : 'secret'),
      } as never,
      {} as never,
      { findUserByIdAndUpdate } as never,
      { assertCanManageFactors: async () => ({ firstSetup: false }) } as never,
      {
        assertEnrollTicket: async () => undefined,
        consumeEnrollTicket: async () => undefined,
      },
    )

    return {
      service,
      totpRow,
      findTotpWithSecretAndBackupCodesByUserId,
      saveMfa,
      countEnabledMfaTypesByUserId,
      findUserByIdAndUpdate,
    }
  }

  it('最后一枚备用码被消费 ⇒ totp 行停用 + mfa_setup=false（同 em）', async () => {
    const { service, totpRow, countEnabledMfaTypesByUserId, findUserByIdAndUpdate } =
      createVerifyService({ enabledTypeCount: 0 })

    await expect(service.verifyTotpOrBackupCode(USER_ID, 'ABCD-EFGH-IJKL', EM)).resolves.toBe(
      undefined,
    )

    expect(totpRow.status).toBe(false)
    expect(countEnabledMfaTypesByUserId).toHaveBeenCalledExactlyOnceWith(USER_ID, EM)
    expect(findUserByIdAndUpdate).toHaveBeenCalledExactlyOnceWith(USER_ID, { mfaSetup: false }, EM)
  })

  it('备用码耗尽但仍有 webauthn 因子 ⇒ 不清 mfa_setup（账号仍有第二因子）', async () => {
    const { service, countEnabledMfaTypesByUserId, findUserByIdAndUpdate } = createVerifyService({
      enabledTypeCount: 1,
    })

    await service.verifyTotpOrBackupCode(USER_ID, 'ABCD-EFGH-IJKL', EM)

    expect(countEnabledMfaTypesByUserId).toHaveBeenCalledExactlyOnceWith(USER_ID, EM)
    expect(findUserByIdAndUpdate).not.toHaveBeenCalled()
  })

  it('updateStatus(false) 停用最后一个因子 ⇒ mfa_setup=false（不等 cron）', async () => {
    const updateStatusByUserIdAndType = vi.fn(async () => ({ status: false }))
    const countEnabledMfaTypesByUserId = vi.fn(async () => 0)
    const findUserByIdAndUpdate = vi.fn(async () => ({ id: USER_ID }))

    const service = new SysUserMfaTotpService(
      { updateStatusByUserIdAndType, countEnabledMfaTypesByUserId } as never,
      { get: () => 'spec-app' } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { findUserByIdAndUpdate } as never,
      { assertCanManageFactors: async () => ({ firstSetup: false }) } as never,
      {
        assertEnrollTicket: async () => undefined,
        consumeEnrollTicket: async () => undefined,
      },
    )

    await expect(service.updateStatus(USER_ID, 'device-1', 'sid-1', false, EM)).resolves.toBe(true)

    expect(updateStatusByUserIdAndType).toHaveBeenCalledExactlyOnceWith(USER_ID, 'totp', false, EM)
    expect(countEnabledMfaTypesByUserId).toHaveBeenCalledExactlyOnceWith(USER_ID, EM)
    expect(findUserByIdAndUpdate).toHaveBeenCalledExactlyOnceWith(USER_ID, { mfaSetup: false }, EM)
  })

  it('updateStatus(true) 不回落 mfa_setup（启用方向由 cron/verify 收口）', async () => {
    const updateStatusByUserIdAndType = vi.fn(async () => ({ status: true }))
    const countEnabledMfaTypesByUserId = vi.fn(async () => 1)
    const findUserByIdAndUpdate = vi.fn(async () => ({ id: USER_ID }))

    const service = new SysUserMfaTotpService(
      { updateStatusByUserIdAndType, countEnabledMfaTypesByUserId } as never,
      { get: () => 'spec-app' } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { findUserByIdAndUpdate } as never,
      { assertCanManageFactors: async () => ({ firstSetup: false }) } as never,
      {
        assertEnrollTicket: async () => undefined,
        consumeEnrollTicket: async () => undefined,
      },
    )

    await service.updateStatus(USER_ID, 'device-1', 'sid-1', true, EM)

    expect(findUserByIdAndUpdate).not.toHaveBeenCalled()
  })
})

describe('unbindTotp：同步 mfa_setup（②）', () => {
  it('删行成功 ⇒ 同事务把 mfa_setup 置 false', async () => {
    const { service, deleteByUserIdAndType, findUserByIdAndUpdate } = createService(1)

    await expect(service.unbindTotp(USER_ID, 'device-1', 'sid-1', EM)).resolves.toBe(true)

    expect(deleteByUserIdAndType).toHaveBeenCalledExactlyOnceWith(USER_ID, 'totp', EM)
    expect(findUserByIdAndUpdate).toHaveBeenCalledExactlyOnceWith(USER_ID, { mfaSetup: false }, EM)
  })

  it('没有 totp 行 ⇒ 40401，且不写账号级标志', async () => {
    const { service, findUserByIdAndUpdate } = createService(0)

    await expect(service.unbindTotp(USER_ID, 'device-1', 'sid-1', EM)).rejects.toBeInstanceOf(
      WalnutAdminExceptionDataNotFound,
    )
    expect(findUserByIdAndUpdate).not.toHaveBeenCalled()
  })
})

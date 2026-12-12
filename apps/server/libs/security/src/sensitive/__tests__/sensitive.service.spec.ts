import type { EntityManager } from 'typeorm'
import { Logger } from '@nestjs/common'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { describe, expect, it, vi } from 'vitest'

import { SecuritySensitiveService } from '../sensitive.service'

/**
 * C10-1：敏感操作的 TOTP 通道。
 * 这里钉 `SecuritySensitiveService` 的**接线语义**（真正的 TOTP 窗口 / 备用码归一化 /一次性消费在 `SysUserMfaTotpService.verifyTotpOrBackupCode`，由 identity 侧单测与 user-mfa 全链覆盖）：
 * 1. `getUserAvailableMethods` 只在「策略支持 mfa + 用户已绑定启用中 TOTP」时下发；
 * 2. `verifyMfaCode` 把登录链校验核心的失败（未绑定 / 错码）收成 false（不抛 500），成功才 true；
 * 3. 备用码与 TOTP 走同一入口 —— 服务层原样透传 credential（归一化在共用核心内部），不在这里造第二份归一逻辑；
 * 4. `verifyAndGrantPermission` 的既有失败语义不变：校验 false → 40000 `business.auth.verificationFailed`，且不写 Redis 授权键。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const DEVICE_ID = 'd1_00000000000000000000000000000000'
const EM = { marker: 'entity-manager' } as unknown as EntityManager

function createService(options?: { totpEnabled?: boolean }) {
  const setEx = vi.fn(async (_key: string, _ttl: number, _value: string) => 'OK')
  const exists = vi.fn(async () => 0)

  const redisService = {
    getClient: () => ({ setEx, exists }),
  }

  const userIdentitySharedService = {
    // 本组单测聚焦 mfa：security phone/email 均不存在（探测腿跳过）
    findIdentity: vi.fn(async () => null),
  }

  const otpSharedService = {
    verifyCode: vi.fn(async () => false),
  }

  const userMfaTotpService = {
    isTotpEnabled: vi.fn(async () => options?.totpEnabled ?? false),
    verifyTotpOrBackupCode: vi.fn(async () => undefined),
  }

  const service = new SecuritySensitiveService(
    redisService as never,
    userIdentitySharedService as never,
    otpSharedService as never,
    userMfaTotpService as never,
  )

  return { service, setEx, userMfaTotpService }
}

describe('getUserAvailableMethods：mfa 按 TOTP 绑定状态下发（C10-1）', () => {
  it('策略含 mfa + 已绑定启用中 TOTP ⇒ 追加 mfa', async () => {
    const { service, userMfaTotpService } = createService({ totpEnabled: true })

    const methods = await service.getUserAvailableMethods(USER_ID, ['sms', 'email', 'mfa'], EM)

    expect(methods).toEqual(['mfa'])
    expect(userMfaTotpService.isTotpEnabled).toHaveBeenCalledExactlyOnceWith(USER_ID, EM)
  })

  it('未绑定 TOTP ⇒ 不下发（不强迫用户去绑）', async () => {
    const { service } = createService({ totpEnabled: false })

    const methods = await service.getUserAvailableMethods(USER_ID, ['sms', 'email', 'mfa'])

    expect(methods).toEqual([])
  })

  it('策略不支持 mfa（如 basic 的 sms/email 面）⇒ 即使已绑定也不下发', async () => {
    const { service, userMfaTotpService } = createService({ totpEnabled: true })

    const methods = await service.getUserAvailableMethods(USER_ID, ['sms', 'email'])

    expect(methods).toEqual([])
    // 策略闸在前：不支持时连绑定探测都不必发
    expect(userMfaTotpService.isTotpEnabled).not.toHaveBeenCalled()
  })
})

describe('performVerification mfa 分支（verifyMfaCode）：失败收成 false，不抛 500（C10-1）', () => {
  it('对码 ⇒ true，事务句柄与 credential 原样透传给登录链校验核心', async () => {
    const { service, userMfaTotpService } = createService()

    const result = await service.performVerification(USER_ID, 'mfa', '123456', EM)

    expect(result).toBe(true)
    expect(userMfaTotpService.verifyTotpOrBackupCode).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      '123456',
      EM,
    )
  })

  it('错码（核心抛 verifyCodeError）⇒ false', async () => {
    const { service, userMfaTotpService } = createService()
    userMfaTotpService.verifyTotpOrBackupCode.mockRejectedValue(
      new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.verifyCodeError' }),
    )

    await expect(service.performVerification(USER_ID, 'mfa', '000000')).resolves.toBe(false)
  })

  it('未绑定（核心抛 DataNotFound）⇒ false（正常路径已被 availableMethods 闸拦下）', async () => {
    const { service, userMfaTotpService } = createService()
    userMfaTotpService.verifyTotpOrBackupCode.mockRejectedValue(
      new WalnutAdminExceptionDataNotFound(),
    )

    await expect(service.performVerification(USER_ID, 'mfa', '123456')).resolves.toBe(false)
  })

  it('基础设施异常 ⇒ 仍 false（不抛 500），但记 warn：含 userId、不含 credential（P3-2）', async () => {
    const { service, userMfaTotpService } = createService()
    userMfaTotpService.verifyTotpOrBackupCode.mockRejectedValue(new Error('db connection lost'))
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    try {
      await expect(service.performVerification(USER_ID, 'mfa', '654321')).resolves.toBe(false)

      expect(warn).toHaveBeenCalledTimes(1)
      const message = String(warn.mock.calls[0]?.[0] ?? '')
      // 失败留痕：userId 与异常摘要可定位基础设施故障
      expect(message).toContain(USER_ID)
      expect(message).toContain('db connection lost')
      // 安全：用户提交的 TOTP / 备用码绝不进日志
      expect(message).not.toContain('654321')
    } finally {
      warn.mockRestore()
    }
  })

  it('备用码走同一入口：带分隔符 / 大小写混杂的 credential 原样透传（归一化在共用核心）', async () => {
    const { service, userMfaTotpService } = createService()

    const result = await service.performVerification(USER_ID, 'mfa', 'abcd efgh ijkl')

    expect(result).toBe(true)
    expect(userMfaTotpService.verifyTotpOrBackupCode).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      'abcd efgh ijkl',
      undefined,
    )
  })
})

describe('verifyAndGrantPermission mfa：既有 40000 重试语义（C10-1）', () => {
  it('对码 ⇒ 授权键写入（15 分钟 Redis 键）', async () => {
    const { service, setEx } = createService({ totpEnabled: true })

    await service.verifyAndGrantPermission(
      USER_ID,
      DEVICE_ID,
      'account_critical',
      'identity_manage',
      'mfa',
      '123456',
      ['email', 'sms', 'mfa'],
      EM,
    )

    expect(setEx).toHaveBeenCalledTimes(1)
    expect(setEx.mock.calls[0]?.[0]).toBe(`sensitive_op:${USER_ID}:${DEVICE_ID}:account_critical`)
    expect(setEx.mock.calls[0]?.[1]).toBe(15 * 60)
  })

  it('错码 ⇒ 抛 40000（verificationFailed），不写授权键，可重试', async () => {
    const { service, setEx, userMfaTotpService } = createService({ totpEnabled: true })
    userMfaTotpService.verifyTotpOrBackupCode.mockRejectedValue(
      new WalnutAdminExceptionBadRequest({ errMsg: 'business.auth.verifyCodeError' }),
    )

    await expect(
      service.verifyAndGrantPermission(
        USER_ID,
        DEVICE_ID,
        'account_critical',
        'identity_manage',
        'mfa',
        '000000',
        ['email', 'sms', 'mfa'],
        EM,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)

    expect(setEx).not.toHaveBeenCalled()
  })
})

/**
 * 2B：高角色目标 step-up 的 operationType 绑定。
 * 现有 `sensitive_op:<user>:<device>:<level>` 不区分 operationType —— 一次验证解锁同
 * level 的所有操作。新守卫只对**高角色目标**额外要求 operationType 匹配，不改既有
 * 端点的既有语义（既有 guard 仍只按 level 判）。
 */
function createServiceWithGrant(data: Record<string, unknown> | null) {
  const exists = vi.fn(async () => (data === null ? 0 : 1))
  const get = vi.fn(async () => (data === null ? null : JSON.stringify(data)))
  const redisService = { getClient: () => ({ setEx: vi.fn(), exists, get, ttl: async () => 60 }) }
  const userIdentitySharedService = {
    findIdentity: vi.fn(async (_userId: string, type: string) =>
      type === 'emailAddress' ? { verified: true, status: true } : null,
    ),
  }
  const service = new SecuritySensitiveService(
    redisService as never,
    userIdentitySharedService as never,
    { verifyCode: vi.fn() } as never,
    { isTotpEnabled: vi.fn(async () => false), verifyTotpOrBackupCode: vi.fn() } as never,
  )

  return { service, exists }
}

describe('2B：hasPermissionForOperation / checkVerificationStatus 的 operationType 绑定', () => {
  const granted = {
    operationType: 'user_admin_manage',
    verifyMethod: 'email',
    grantedAt: Date.now(),
    expiresAt: Date.now() + 60_000,
  }

  it('hasPermissionForOperation：operationType 匹配 → true', async () => {
    const { service } = createServiceWithGrant(granted)

    await expect(
      service.hasPermissionForOperation(USER_ID, DEVICE_ID, 'admin_critical', 'user_admin_manage'),
    ).resolves.toBe(true)
  })

  it('hasPermissionForOperation：operationType 不匹配 → false（高角色目标额外收紧）', async () => {
    const { service } = createServiceWithGrant(granted)

    await expect(
      service.hasPermissionForOperation(USER_ID, DEVICE_ID, 'admin_critical', 'password_change'),
    ).resolves.toBe(false)
  })

  it('hasPermissionForOperation：无授权键 → false', async () => {
    const { service } = createServiceWithGrant(null)

    await expect(
      service.hasPermissionForOperation(USER_ID, DEVICE_ID, 'admin_critical', 'user_admin_manage'),
    ).resolves.toBe(false)
  })

  it('checkVerificationStatus(requiredOperationType)：匹配 → needsVerification=false', async () => {
    const { service } = createServiceWithGrant(granted)

    await expect(
      service.checkVerificationStatus(
        USER_ID,
        DEVICE_ID,
        'admin_critical',
        ['email', 'mfa'],
        'user_admin_manage',
      ),
    ).resolves.toMatchObject({ needsVerification: false })
  })

  it('checkVerificationStatus(requiredOperationType)：授权存在但 operationType 不符 → 重新挑战且带可用方式', async () => {
    const { service } = createServiceWithGrant(granted)

    await expect(
      service.checkVerificationStatus(
        USER_ID,
        DEVICE_ID,
        'admin_critical',
        ['email', 'mfa'],
        'password_change',
      ),
    ).resolves.toMatchObject({
      needsVerification: true,
      availableMethods: ['email'],
      preferredMethod: 'email',
    })
  })
})

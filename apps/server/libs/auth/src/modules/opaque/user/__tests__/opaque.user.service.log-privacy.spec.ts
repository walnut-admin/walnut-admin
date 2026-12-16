import { Logger } from '@nestjs/common'
import { WalnutAdminExceptionInvalidCredential } from '@walnut-server/exceptions/business/auth'
import { digestLogIdentifier } from '@walnut-server/utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthOpaqueUserService } from '../opaque.user.service'

/**
 * Auth 内核审计（登录标识脱敏）：OPAQUE finish 失败日志不得打印 userName 原文。
 * 失败路径是暴力猜测的最热路径，旧实现把 userName 整串写进 error 日志。
 */

const USER_NAME = 'opaque-sentinel@example.com'
const DEVICE_ID = 'device-1'

function createService() {
  const takeOpaqueServerStateCache = vi.fn(async () => 'server-login-state')
  const opaqueCacheService = {
    takeOpaqueServerStateCache,
    getOpaqueServerStateCache: takeOpaqueServerStateCache,
    setOpaqueSessionKeyCache: vi.fn(async () => undefined),
    delOpaqueServerStateCache: vi.fn(async () => undefined),
  }
  const service = new AuthOpaqueUserService(
    opaqueCacheService as never,
    { getAccessTokenPayloadWhenUserExisted: vi.fn() } as never,
    { getAppName: () => 'spec-app' } as never,
    { findUserByUserName: vi.fn(async () => ({ id: 'user-1', userName: USER_NAME })) } as never,
    {
      assertIdentifierNotLocked: vi.fn(async () => undefined),
      clearIdentifierFailures: vi.fn(async () => undefined),
    },
    { assertLoginEntryAllowed: vi.fn(async () => undefined) } as never,
  )

  return { service, opaqueCacheService }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('authOpaqueUserService：finish 失败日志只留 userName 摘要', () => {
  it('非法 finish 的 error 日志不含 userName 原文', async () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error')
    const { service } = createService()

    await expect(
      service.validateOpaqueUser(USER_NAME, '%%%not-an-opaque-finish%%%', DEVICE_ID),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionInvalidCredential)

    const logs = errorSpy.mock.calls
      .flat()
      .map((arg) => String(arg))
      .join('\n')

    expect(logs).not.toContain(USER_NAME)
    expect(logs).toContain(digestLogIdentifier(USER_NAME))
  })
})

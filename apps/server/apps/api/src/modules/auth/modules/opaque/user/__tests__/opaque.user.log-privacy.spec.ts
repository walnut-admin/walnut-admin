import type {
  AuthCookieService,
  AuthOpaqueCoreService,
  AuthPasswordService,
  AuthSignoutService,
} from '@walnut-server/auth'
import { Logger } from '@nestjs/common'
import { digestLogIdentifier } from '@walnut-server/utils/mask'
import { OpaqueClientError } from '@walnut/contract/identity'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthOpaqueUserController } from '../opaque.user.controller'

/**
 * S3 复验：OPAQUE 的 MITM 告警（serverStaticKeyMismatch）是 info/warn 日志面，
 * userName 是可直接联系到人的登录标识，只能留 digest，不能写原文。
 */

const USER_NAME = 'victim@example.com'
const DEVICE_ID = 'device-1'

function createHarness() {
  const controller = new AuthOpaqueUserController(
    { setRTJtiCookie: vi.fn() } as unknown as AuthCookieService,
    {} as AuthOpaqueCoreService,
    {} as AuthPasswordService,
    {} as AuthSignoutService,
    { recordAuth: vi.fn(async () => undefined) } as never,
  )

  return { controller }
}

function request(): IWalnutAdminExpressRequest {
  return {
    headers: {},
    realIp: '203.0.113.7',
    body: { userName: USER_NAME },
  } as unknown as IWalnutAdminExpressRequest
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('opaque MITM 告警日志：userName 只留摘要', () => {
  it('serverStaticKeyMismatch 的 warn 不含 userName 原文', async () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const { controller } = createHarness()

    await expect(
      controller.reportClientError(DEVICE_ID, request(), {
        userName: USER_NAME,
        clientError: OpaqueClientError.SERVER_STATIC_KEY_MISMATCH,
      }),
    ).rejects.toThrow()

    const logs = warnSpy.mock.calls
      .flat()
      .map((arg) => String(arg))
      .join('\n')

    expect(logs).not.toContain(USER_NAME)
    expect(logs).toContain(digestLogIdentifier(USER_NAME))
  })
})

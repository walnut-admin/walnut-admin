import type { AuthClientPolicyService } from '../../client/client-policy.service'
import type { AuthRefreshRepositoryService } from '../../refresh/repo/refresh.repo.service'
import { WalnutAdminExceptionDuplicateSignIn } from '@walnut-server/exceptions/business/auth'
import { ClientPolicyOnNewLogin } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { LoginIntentPreflightService } from '../login-intent.preflight'

/**
 * Q3 · 40109 预检单测（exchange 与 device claim 共用同一服务）。
 * 判据：reject + 同 user × device × clientType 现役 RT → 40109；replace / allow 直接放行，
 * 不复制既有 applyNewLoginPolicy 语义。
 */
function makeService(onNewLogin: string) {
  const resolve = vi.fn(async () => ({ onNewLogin }))
  const findActive = vi.fn(async (): Promise<{ jti: string } | null> => ({ jti: 'jti-1' }))

  const clientPolicyService = { resolve } as unknown as AuthClientPolicyService
  const refreshRepo = {
    findActiveByDeviceIdAndUserId: findActive,
  } as unknown as AuthRefreshRepositoryService

  return {
    service: new LoginIntentPreflightService(clientPolicyService, refreshRepo),
    resolve,
    findActive,
  }
}

const INPUT = {
  userId: 'user-1',
  realm: 'admin' as const,
  deviceId: 'device-1',
  clientType: 'admin-web' as const,
}

describe('login intent preflight：40109', () => {
  it('reject + 现役 RT → DuplicateSignIn（不消费票由调用方保证）', async () => {
    const { service, findActive } = makeService(ClientPolicyOnNewLogin.REJECT)

    await expect(service.assertExchangeAllowed(INPUT)).rejects.toBeInstanceOf(
      WalnutAdminExceptionDuplicateSignIn,
    )
    expect(findActive).toHaveBeenCalledWith(
      'device-1',
      'user-1',
      undefined,
      { lock: true },
      'admin-web',
    )
  })

  it('reject + 无现役 RT → 放行', async () => {
    const { service, findActive } = makeService(ClientPolicyOnNewLogin.REJECT)
    findActive.mockResolvedValueOnce(null)

    await expect(service.assertExchangeAllowed(INPUT)).resolves.toBeUndefined()
  })

  it('replace / allow 直接放行，且不额外读 RT 行', async () => {
    for (const policy of [ClientPolicyOnNewLogin.REPLACE, ClientPolicyOnNewLogin.ALLOW]) {
      const { service, findActive } = makeService(policy)

      await expect(service.assertExchangeAllowed(INPUT)).resolves.toBeUndefined()
      expect(findActive).not.toHaveBeenCalled()
    }
  })
})

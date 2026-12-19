import type { EntityManager } from 'typeorm'
import { DBTransactionHooksStore } from '@walnut-server/db'
import { describe, expect, it, vi } from 'vitest'
import { AuthMfaPostVerificationService } from '../mfa.post.service'

/**
 * `trusted` 的语义拆分。
 * - `trusted=false` **不写设备信任**（旧实现无条件写，false 还会把既有信任清掉）；
 * - 两种取值都写短 TTL 的 verified 缓存（TTL 在 cache 服务里固定为 AT 有效期）；
 * - post-verification 仍返回轮换后的新 AT/RT。
 */

const EM = { marker: 'entity-manager' } as unknown as EntityManager
const USER_ID = '11111111-1111-4111-8111-111111111111'
const DEVICE_ID = 'device-1'
const SESSION_ID = 'session-1'

function makeService() {
  const updateTrustedStatusForUserDevice = vi.fn(async () => true)
  const setVerifiedCache = vi.fn(async () => undefined)
  const getNewAccessToken = vi.fn(async () => ({
    accessToken: 'new-at',
    jti: 'new-jti',
  }))
  const emit = vi.fn()

  const service = new AuthMfaPostVerificationService(
    { updateTrustedStatusForUserDevice } as never,
    { setVerifiedCache } as never,
    { getNewAccessToken } as never,
    { emit } as never,
  )

  return { service, updateTrustedStatusForUserDevice, setVerifiedCache, getNewAccessToken, emit }
}

async function runWithHooks<T>(fn: () => Promise<T>): Promise<T> {
  return DBTransactionHooksStore.run([], async () => {
    const result = await fn()
    const hooks = DBTransactionHooksStore.getStore() ?? []
    for (const hook of hooks) {
      await hook()
    }
    return result
  })
}

describe('authMfaPostVerification：trusted 语义', () => {
  it('trusted=false → 不写设备信任，但写 verified 缓存（rejects-device-trust-on-untrusted）', async () => {
    const mocks = makeService()

    const result = await runWithHooks(async () =>
      mocks.service.handlePostVerification(false, 'jti-old', SESSION_ID, USER_ID, DEVICE_ID, EM),
    )

    expect(result).toEqual({ accessToken: 'new-at', jti: 'new-jti' })
    expect(mocks.updateTrustedStatusForUserDevice).not.toHaveBeenCalled()
    expect(mocks.setVerifiedCache).toHaveBeenCalledExactlyOnceWith(USER_ID, DEVICE_ID, SESSION_ID)
    expect(mocks.getNewAccessToken).toHaveBeenCalledExactlyOnceWith(
      'jti-old',
      DEVICE_ID,
      SESSION_ID,
      EM,
      // MFA 链只有 AT —— 轮换必须绑定 AT 的 userId
      { userId: USER_ID },
    )
    expect(mocks.emit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: 'mfa_verify',
        outcome: 'success',
        userId: USER_ID,
        deviceId: DEVICE_ID,
        sessionId: SESSION_ID,
        reason: 'session-verified',
        factor: 'unknown',
        meta: { factor: 'unknown' },
      }),
    )
  })

  it('trusted=true → 设备信任写 true（三参数，不再传客户端 raw 值）', async () => {
    const mocks = makeService()

    await runWithHooks(async () =>
      mocks.service.handlePostVerification(true, 'jti-old', SESSION_ID, USER_ID, DEVICE_ID, EM),
    )

    expect(mocks.updateTrustedStatusForUserDevice).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      DEVICE_ID,
      true,
      EM,
    )
    expect(mocks.setVerifiedCache).toHaveBeenCalledOnce()
  })

  it('factor 透传到 mfa_verify 审计（TOTP / 备用码 / WebAuthn 可区分，字段无敏感值）', async () => {
    const mocks = makeService()

    await runWithHooks(async () =>
      mocks.service.handlePostVerification(
        false,
        'jti-old',
        SESSION_ID,
        USER_ID,
        DEVICE_ID,
        EM,
        'backup_code',
      ),
    )

    expect(mocks.emit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: 'mfa_verify',
        outcome: 'success',
        factor: 'backup_code',
        meta: { factor: 'backup_code' },
      }),
    )
    const serialized = JSON.stringify(mocks.emit.mock.calls)
    expect(serialized).not.toMatch(/jti-old|new-at|new-jti/)
  })
})

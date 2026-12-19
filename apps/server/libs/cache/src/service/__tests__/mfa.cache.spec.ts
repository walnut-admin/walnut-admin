import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { describe, expect, it, vi } from 'vitest'
import { AppTechCacheMfaService } from '../mfa.cache'

/**
 * `AUTH:MFA:VERIFIED` 的键空间（问题 3）：
 * - 写入/读取必须带 `sid` —— 同设备两个会话互不放行；缺 sid 读 fail-closed 返回 null；
 * - 不带 sid 的删是设备级 pattern 清（登出 / 踢人）；带 sid 的删只清该会话。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const DEVICE_ID = 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SID_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SID_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

function makeService() {
  const store = new Map<string, unknown>()
  const setCalls: Array<{ key: string; value: unknown; options: unknown }> = []
  const delCalls: string[] = []
  const patternCalls: string[] = []
  let scanResult: string[] = []

  const cacheService = {
    set: vi.fn(async (key: string, value: unknown, options: unknown) => {
      setCalls.push({ key, value, options })
      store.set(key, value)
    }),
    get: vi.fn(async (key: string) => (store.has(key) ? store.get(key) : null)),
    del: vi.fn(async (key: string) => {
      delCalls.push(key)
      const existed = store.has(key)
      store.delete(key)
      return existed ? true : null
    }),
    keysByPattern: vi.fn(async (pattern: string) => {
      patternCalls.push(pattern)
      return scanResult
    }),
    delByPattern: vi.fn(async (pattern: string) => {
      patternCalls.push(pattern)
      return [...store.keys()]
    }),
    claimIncreasingCounter: vi.fn(async () => true),
  }

  const service = new AppTechCacheMfaService(cacheService as never, {
    getAccessTokenExpireSeconds: () => 900,
    // verified 缓存 TTL 绑 AT；RT TTL 只是端口契约的完整性，本文件不使用（与生产 1h 口径对齐）
    getRefreshTokenExpireSeconds: () => 3600,
  })

  return {
    service,
    store,
    setCalls,
    delCalls,
    patternCalls,
    cacheService,
    setScanResult: (keys: string[]) => {
      scanResult = keys
    },
  }
}

describe('appTechCacheMfaService：verified 缓存按 sid 分键', () => {
  it('set 的键含 user + device + sid，TTL 取 AT；get 精确命中同一键', async () => {
    const rig = makeService()

    await rig.service.setVerifiedCache(USER_ID, DEVICE_ID, SID_A)

    expect(rig.setCalls[0]?.key).toBe(
      `${WalnutAdminConstAppCacheKeys.AUTH_MFA_VERIFIED}:${USER_ID}:${DEVICE_ID}:${SID_A}`,
    )
    expect(rig.setCalls[0]?.options).toMatchObject({ ttl: 900 })

    await expect(rig.service.getVerifiedCache(USER_ID, DEVICE_ID, SID_A)).resolves.toBe(true)
    // 同设备另一会话读不到 A 的验证结果
    await expect(rig.service.getVerifiedCache(USER_ID, DEVICE_ID, SID_B)).resolves.toBeNull()
  })

  it('缺 sid 的读 fail-closed 返回 null（即使同设备其它会话已写缓存，也不做设备级聚合）', async () => {
    const rig = makeService()
    await rig.service.setVerifiedCache(USER_ID, DEVICE_ID, SID_A)

    await expect(rig.service.getVerifiedCache(USER_ID, DEVICE_ID)).resolves.toBeNull()
    await expect(rig.service.getVerifiedCache(USER_ID, DEVICE_ID, '')).resolves.toBeNull()
    // 不再按设备前缀扫描聚合
    expect(rig.patternCalls).toEqual([])
  })

  it('del 带 sid 只删该会话键；不带 sid 按设备前缀 pattern 清', async () => {
    const rig = makeService()

    await rig.service.delVerifiedCache(USER_ID, DEVICE_ID, SID_A)
    expect(rig.delCalls).toEqual([
      `${WalnutAdminConstAppCacheKeys.AUTH_MFA_VERIFIED}:${USER_ID}:${DEVICE_ID}:${SID_A}`,
    ])

    await rig.service.delVerifiedCache(USER_ID, DEVICE_ID)
    expect(rig.patternCalls).toContain(
      `${WalnutAdminConstAppCacheKeys.AUTH_MFA_VERIFIED}:${USER_ID}:${DEVICE_ID}:*`,
    )
  })
})

describe('appTechCacheMfaService：TOTP 时间步防重放认领', () => {
  it('键按 user + mfa 行 id 分键，透传 timeStep / TTL，返回底层 CAS 结果', async () => {
    const rig = makeService()
    rig.cacheService.claimIncreasingCounter.mockResolvedValueOnce(false)

    await expect(rig.service.claimTotpTimeStep(USER_ID, 'mfa-row-1', 12345, 180)).resolves.toBe(
      false,
    )

    expect(rig.cacheService.claimIncreasingCounter).toHaveBeenCalledExactlyOnceWith(
      `${WalnutAdminConstAppCacheKeys.AUTH_MFA_TOTP_STEP}:${USER_ID}:mfa-row-1`,
      12345,
      180,
    )
  })

  it('底层 Redis 异常向上抛出（调用方按 fail-closed 转 50302）', async () => {
    const rig = makeService()
    rig.cacheService.claimIncreasingCounter.mockRejectedValueOnce(new Error('redis down'))

    await expect(rig.service.claimTotpTimeStep(USER_ID, 'mfa-row-1', 1, 180)).rejects.toThrow(
      'redis down',
    )
  })
})

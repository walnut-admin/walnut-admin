import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { describe, expect, it, vi } from 'vitest'
import { AppTechCacheMfaService } from '../mfa.cache'

/**
 * `AUTH:MFA:VERIFIED` 的键空间（问题 3）：
 * - 写入/精确读取带 `sid` —— 同设备两个 clientType 会话互不放行；
 * - 不带 sid 的读是「本设备任一会话验证过」的兼容口径（因子管理策略用）；
 * - 不带 sid 的删是设备级 pattern 清（登出/踢人）；带 sid 的删只清该会话。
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

  it('不带 sid 的读 = 本设备任一会话验证过（设备级兼容口径，供因子管理策略）', async () => {
    const rig = makeService()
    rig.setScanResult([`WALNUT_CACHE_${WalnutAdminConstAppCacheKeys.AUTH_MFA_VERIFIED}:x`])

    await expect(rig.service.getVerifiedCache(USER_ID, DEVICE_ID)).resolves.toBe(true)
    expect(rig.patternCalls).toEqual([
      `${WalnutAdminConstAppCacheKeys.AUTH_MFA_VERIFIED}:${USER_ID}:${DEVICE_ID}:*`,
    ])

    const empty = makeService()
    empty.setScanResult([])
    await expect(empty.service.getVerifiedCache(USER_ID, DEVICE_ID)).resolves.toBeNull()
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

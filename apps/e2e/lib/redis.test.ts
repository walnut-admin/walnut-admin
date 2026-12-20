/**
 * `lib/redis.ts` 的**纯函数部分**：fixture 自清理的键模式表。
 *
 * 这里钉的不是 redis.ts 自己（它只是拼字符串），而是两张表的一致性：
 * `deviceScopedKeyPatterns` / `riskDeviceStatePatterns` 必须覆盖 `scripts/redis-gc.ts` 的
 * `DEVICE_KEY_FAMILIES` **每一条** —— 少一条就意味着「一轮绿之后还有设备键残留」，
 * 而那正是 -B 实测到的现象（旧表漏了 `risk:rate:device` 与 `risk:challenge:user-device`）。
 *
 * 用**构造的键名**做交叉验证，不连 Redis / PG：GC 那边解析、fixture 这边模式匹配，
 */
import type { DeviceKeyFamily } from '../scripts/redis-gc.ts'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { DEVICE_KEY_FAMILIES, parseDeviceKey } from '../scripts/redis-gc.ts'
import {
  authIntentRateDeviceKeys,
  deviceScopedKeyPatterns,
  digestLogIdentifier,
  lockCacheKey,
  mfaVerifiedDevicePattern,
  mfaVerifiedKey,
  otpAbuseIdentifierKeys,
  realmPermissionsKey,
  riskDeviceStatePatterns,
  riskFailedLoginKey,
  rolePermissionsKey,
  userAuthzAllPattern,
  userAuthzGenerationKey,
  userAuthzPattern,
  userAuthzVersionKey,
} from './redis.ts'

/** 构造一个形态合法的设备 id（d1_ + 32 hex） */
function did(n: number): string {
  return `d1_${n.toString(16).padStart(32, '0')}`
}

const DID = did(1)
const OTHER_DID = did(2)
const USER = 'aefa0706-4102-5438-99f3-85e0683335b8'
const OTHER_USER = 'b7ba1817-5213-6549-aa04-96f1794446c9'
const ROLE = '33333333-3333-4333-8333-333333333333'

/** 每个键族一条**真实拼法**的样本（与 redis-gc.test.ts 的用例同形，故意重复以交叉校验两处表） */
const FAMILY_SAMPLES: Array<{ family: DeviceKeyFamily; key: string }> = [
  { family: 'cache:system:device', key: `WALNUT_CACHE_SYSTEM:DEVICE:${DID}` },
  {
    family: 'cache:system:device-cookie-renew',
    key: `WALNUT_CACHE_SYSTEM:DEVICE:COOKIE_RENEW:${DID}`,
  },
  { family: 'cache:auth:sessions', key: `WALNUT_CACHE_AUTH:SESSIONS:${USER}:${DID}:sid-1` },
  { family: 'cache:auth:permissions', key: `WALNUT_CACHE_AUTH:PERMISSIONS:${USER}:${DID}` },
  { family: 'cache:auth:mfa:verified', key: `WALNUT_CACHE_AUTH:MFA:VERIFIED:${USER}:${DID}` },
  { family: 'cache:auth:mfa:totp', key: `WALNUT_CACHE_AUTH:MFA:TOTP:${USER}:${DID}` },
  {
    family: 'cache:auth:mfa:webauthn',
    key: `WALNUT_CACHE_AUTH:MFA:WEBAUTN:${USER}:${DID}:registration`,
  },
  { family: 'cache:auth:intent-web', key: `WALNUT_CACHE_AUTH:INTENT:WEB:${DID}` },
  {
    family: 'cache:auth:opaque-state',
    key: `WALNUT_CACHE_AUTH:OPAQUE_STATE:admin:${DID}:SERVER_STATE`,
  },
  { family: 'cache:security:sign-ticket', key: `WALNUT_CACHE_SECURITY:SIGN:TICKET:${DID}` },
  { family: 'cache:security:sign-aes-key', key: `WALNUT_CACHE_SECURITY:SIGN:AES_KEY:${DID}` },
  { family: 'cache:security:cap-token', key: `WALNUT_CACHE_SECURITY:CAP_TOKEN:${DID}:fingerprint` },
  { family: 'cache:security:rsa-pub-key', key: `WALNUT_CACHE_SECURITY:RSA:PUB_KEY:${DID}` },
  { family: 'cache:security:lock', key: `WALNUT_CACHE_SECURITY:LOCK:${USER}:${DID}` },
  { family: 'risk:device', key: `risk:device:${DID}` },
  { family: 'risk:user-device', key: `risk:user_device:${USER}:${DID}` },
  { family: 'risk:failed-login', key: `risk:failed_login:admin@example.com:${DID}` },
  { family: 'risk:rate:device', key: `risk:rate:device:${DID}:202611252015` },
  { family: 'risk:challenge:device', key: `risk:challenge:device:${DID}:DEVICE_NEW` },
  {
    family: 'risk:challenge:user-device',
    key: `risk:challenge:user-device:${USER}:${DID}:USER_DEVICE_UNTRUSTED`,
  },
  { family: 'murlock:cap', key: `APP:MURLOCK:CAP:${DID}` },
  { family: 'murlock:device-ip-change', key: `APP:MURLOCK:DEVICE:IP_CHANGE:${DID}` },
  { family: 'murlock:lock-guard', key: `APP:MURLOCK:LOCK_GUARD:${USER}:${DID}` },
  { family: 'murlock:sign', key: `APP:MURLOCK:SIGN:${DID}` },
  {
    family: 'murlock:risk-failed-login',
    key: `APP:MURLOCK:RISK:FAILED_LOGIN:${DID}:admin@example.com`,
  },
  { family: 'murlock:risk-device', key: `APP:MURLOCK:RISK:DEVICE:${DID}` },
  { family: 'murlock:risk-user-device', key: `APP:MURLOCK:RISK:USER_DEVICE:${USER}:${DID}` },
]

/** Redis 的 SCAN MATCH 语义子集：`*` 是唯一的通配符，其余字符按字面匹配 */
function matchesPattern(key: string, pattern: string): boolean {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`).test(key)
}

function allPatterns(deviceId: string): string[] {
  return [...deviceScopedKeyPatterns(deviceId), ...riskDeviceStatePatterns(deviceId)]
}

describe('fixture 清理键模式表', () => {
  it('覆盖 redis-gc 的每个设备键族（少一条 = 一轮绿之后仍有残留）', () => {
    expect(new Set(FAMILY_SAMPLES.map((sample) => sample.family))).toEqual(
      new Set(DEVICE_KEY_FAMILIES.map((rule) => rule.family)),
    )
  })

  const patterns = allPatterns(DID)

  for (const { family, key } of FAMILY_SAMPLES) {
    it(`${family}：样本键被清理模式命中`, () => {
      const parsed = parseDeviceKey(key)
      expect(parsed?.family, `样本键与 GC 键形表不一致：${key}`).toBe(family)
      expect(parsed?.deviceId, `样本键的设备槽位不是 ${DID}：${key}`).toBe(DID)
      expect(
        patterns.filter((pattern) => matchesPattern(key, pattern)),
        `${key} 没有任何 fixture 清理模式命中`,
      ).not.toHaveLength(0)
    })

    it(`${family}：清理模式只钉本设备（换成另一台设备不命中）`, () => {
      const otherKey = key.replace(DID, OTHER_DID)
      expect(otherKey).not.toBe(key)
      for (const pattern of patterns) {
        expect(
          matchesPattern(otherKey, pattern),
          `${otherKey} 被本设备的模式错误命中：${pattern}`,
        ).toBe(false)
      }
    })
  }

  it('锁屏缓存键：global / 设备两种形态与 redis-gc 键族同形', () => {
    expect(lockCacheKey(USER)).toBe(`WALNUT_CACHE_SECURITY:LOCK:${USER}:global`)
    expect(lockCacheKey(USER, DID)).toBe(`WALNUT_CACHE_SECURITY:LOCK:${USER}:${DID}`)
    // 设备形态必须被 fixture 的清理模式命中（global 键按 userId 精确清，见 deleteUserLockCache）
    expect(
      deviceScopedKeyPatterns(DID).some((pattern) =>
        matchesPattern(lockCacheKey(USER, DID), pattern),
      ),
    ).toBe(true)
  })

  it('mfa verified 会话维度键：sessionId 形态与设备级模式同口径', () => {
    expect(mfaVerifiedKey(USER, DID)).toBe(`WALNUT_CACHE_AUTH:MFA:VERIFIED:${USER}:${DID}`)
    expect(mfaVerifiedKey(USER, DID, 'sid-1')).toBe(
      `WALNUT_CACHE_AUTH:MFA:VERIFIED:${USER}:${DID}:sid-1`,
    )
    expect(
      matchesPattern(mfaVerifiedKey(USER, DID, 'sid-1'), mfaVerifiedDevicePattern(USER, DID)),
    ).toBe(true)
    expect(
      matchesPattern(mfaVerifiedKey(USER, OTHER_DID, 'sid-1'), mfaVerifiedDevicePattern(USER, DID)),
    ).toBe(false)
    expect(
      deviceScopedKeyPatterns(DID).some((pattern) =>
        matchesPattern(mfaVerifiedKey(USER, DID, 'sid-1'), pattern),
      ),
      '会话维度 MFA verified 键必须被 fixture 清理模式命中',
    ).toBe(true)
  })

  it('两条新增键族：user-device challenge 与 rate:device 都被覆盖', () => {
    expect(riskDeviceStatePatterns(DID)).toContain(`risk:challenge:user-device:*:${DID}:*`)
    expect(riskDeviceStatePatterns(DID)).toContain(`risk:rate:device:${DID}:*`)
  })

  it('登录 intent 设备维度限流键：5 个 device 维度、摘要形态与 server 同口径', () => {
    const keys = authIntentRateDeviceKeys(DID)
    expect(keys).toHaveLength(5)
    expect(new Set(keys).size).toBe(5)
    for (const key of keys) {
      expect(key).toMatch(/^WALNUT_CACHE_AUTH:INTENT:RATE:[a-z]+:device:[0-9a-f]{32}$/)
    }
  })

  it('模式里永远带本设备 id（没有整库通配）', () => {
    for (const pattern of allPatterns(DID)) {
      expect(pattern).toContain(DID)
      expect(pattern).not.toBe('*')
      expect(pattern).not.toBe('*:*')
    }
  })
})

describe('失败登录计数键（BE-17 摘要）与 OTP abuse 清理键', () => {
  it('digestLogIdentifier 与 server 日志摘要同口径（round9 实测 admin = len=5,sha256:8c6976e5b541）', () => {
    expect(digestLogIdentifier('admin')).toBe('len=5,sha256:8c6976e5b541')
    expect(digestLogIdentifier('')).toBe('len=0')
  })

  it('riskFailedLoginKey 用摘要段而非标识原文，且仍被设备清理模式命中', () => {
    const key = riskFailedLoginKey('admin', DID)
    expect(key).toBe(`risk:failed_login:len=5,sha256:8c6976e5b541:${DID}`)
    expect(key).not.toContain('admin')
    expect(
      riskDeviceStatePatterns(DID).some((pattern) => matchesPattern(key, pattern)),
      '摘要键必须仍被设备清理模式（risk:failed_login:*:<deviceId>）命中',
    ).toBe(true)
  })

  it('otpAbuseIdentifierKeys：4 个键按标识摘要 + 通道，email 归一化后同键', () => {
    const digest = createHash('sha256')
      .update('e2e-sensitive@example.com', 'utf8')
      .digest('hex')
      .slice(0, 16)
    const keys = otpAbuseIdentifierKeys('email', '  E2E-Sensitive@Example.com  ')
    expect(keys).toEqual([
      `WALNUT_CACHE_AUTH:OTP:COOLDOWN:email:${digest}`,
      `WALNUT_CACHE_AUTH:OTP:SEND:ID:email:${digest}`,
      `WALNUT_CACHE_AUTH:OTP:SEND:IDD:email:${digest}`,
      `WALNUT_CACHE_AUTH:OTP:VERIFY_FAIL:email:${digest}`,
    ])
    expect(keys.join(' ')).not.toContain('e2e-sensitive')
  })
})

describe('权限缓存分层键（AUTH:ROLE / REALM / USER:AUTHZ / 世代 / 版本）', () => {
  it('键形与 server 真源逐字对齐', () => {
    expect(rolePermissionsKey(ROLE)).toBe(`WALNUT_CACHE_AUTH:ROLE:PERMISSIONS:${ROLE}`)
    expect(realmPermissionsKey()).toBe('WALNUT_CACHE_AUTH:REALM:PERMISSIONS:admin')
    expect(realmPermissionsKey('app')).toBe('WALNUT_CACHE_AUTH:REALM:PERMISSIONS:app')
    expect(userAuthzPattern(USER)).toBe(`WALNUT_CACHE_AUTH:USER:AUTHZ:${USER}:*`)
    expect(userAuthzAllPattern()).toBe('WALNUT_CACHE_AUTH:USER:AUTHZ:*')
    expect(userAuthzGenerationKey()).toBe('WALNUT_CACHE_AUTH:USER:AUTHZ_GEN')
    expect(userAuthzVersionKey(USER)).toBe(`WALNUT_CACHE_AUTH:USER:VERSION:${USER}`)
  })

  it('用户快照模式只命中自己的键（别的用户不命中）', () => {
    const pattern = userAuthzPattern(USER)
    expect(matchesPattern(`WALNUT_CACHE_AUTH:USER:AUTHZ:${USER}:0`, pattern)).toBe(true)
    expect(matchesPattern(`WALNUT_CACHE_AUTH:USER:AUTHZ:${USER}:12`, pattern)).toBe(true)
    expect(matchesPattern(`WALNUT_CACHE_AUTH:USER:AUTHZ:${OTHER_USER}:0`, pattern)).toBe(false)
    expect(matchesPattern(userAuthzVersionKey(USER), pattern)).toBe(false)
    expect(matchesPattern(userAuthzGenerationKey(), pattern)).toBe(false)
  })

  it('全清前缀 AUTH:USER:AUTHZ:* 不误伤世代键（下划线区隔，与 server 单测同口径）', () => {
    const pattern = userAuthzAllPattern()
    expect(matchesPattern(`WALNUT_CACHE_AUTH:USER:AUTHZ:${USER}:1`, pattern)).toBe(true)
    expect(matchesPattern(userAuthzGenerationKey(), pattern)).toBe(false)
    expect(matchesPattern(userAuthzVersionKey(USER), pattern)).toBe(false)
    expect(matchesPattern(rolePermissionsKey(ROLE), pattern)).toBe(false)
    expect(matchesPattern(realmPermissionsKey(), pattern)).toBe(false)
  })

  it('新分层键不含 deviceId：不会进入按设备 id 的清理面（误删共享派生缓存）', () => {
    const patterns = allPatterns(DID)
    const layeredKeys = [
      rolePermissionsKey(ROLE),
      realmPermissionsKey('admin'),
      `WALNUT_CACHE_AUTH:USER:AUTHZ:${USER}:0`,
      userAuthzGenerationKey(),
      userAuthzVersionKey(USER),
    ]
    for (const key of layeredKeys) {
      expect(
        patterns.filter((pattern) => matchesPattern(key, pattern)),
        `${key} 不应被设备清理模式命中`,
      ).toEqual([])
    }
  })
})

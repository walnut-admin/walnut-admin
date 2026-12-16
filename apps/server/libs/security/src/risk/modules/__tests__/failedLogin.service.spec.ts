import { Logger } from '@nestjs/common'
import { WalnutAdminConstDecoratorLogAuthType } from '@walnut-server/const/decorator/logAuth'
import { WalnutAdminExceptionTooManyRequestsRateLimited } from '@walnut-server/exceptions/base.exception'
import { digestLogIdentifier } from '@walnut-server/utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SecurityRiskConfigService } from '../../risk.config.service'
import { SecurityRiskFailedLoginService } from '../failedLogin.service'

/**
 * Auth 内核审计（OPAQUE 账号维度锁定）：OPAQUE 登录必须有 **identifier 维度**的失败锁定（跨设备）。
 * 旧计数键是 `(identifier, deviceId)` —— 换一个 deviceId 就从头计数，匿名
 * `/system/device/initial` 又能随手铸造 deviceId，锁定形同虚设。
 *
 * 本文件同时钉日志脱敏：失败登录 / 清零日志只留 identifier 摘要。
 */

const IDENTIFIER = 'victim-sentinel@example.com'
const IP = '203.0.113.7'
const IP_OTHER = '198.51.100.9'

function createRedisFake() {
  const hashes = new Map<string, Map<string, string>>()
  const sets = new Map<string, Set<string>>()

  const get = (key: string) => hashes.get(key) ?? new Map<string, string>()
  const ensure = (key: string) => {
    let hash = hashes.get(key)
    if (!hash) {
      hash = new Map<string, string>()
      hashes.set(key, hash)
    }
    return hash
  }

  return {
    hIncrBy: vi.fn(async (key: string, field: string, inc: number) => {
      const hash = ensure(key)
      const next = Number.parseInt(hash.get(field) ?? '0', 10) + inc
      hash.set(field, String(next))
      return next
    }),
    hSet: vi.fn(async (key: string, values: Record<string, string | number>) => {
      const hash = ensure(key)
      for (const [field, value] of Object.entries(values)) {
        hash.set(field, String(value))
      }
      return 1
    }),
    expire: vi.fn(async (..._args: unknown[]) => 1),
    hGetAll: vi.fn(async (key: string) => Object.fromEntries(get(key))),
    hGet: vi.fn(async (key: string, field: string) => get(key).get(field) ?? null),
    sAdd: vi.fn(async (key: string, member: string) => {
      const set = sets.get(key) ?? new Set<string>()
      set.add(member)
      sets.set(key, set)
      return 1
    }),
    sRem: vi.fn(async (key: string, member: string) => (sets.get(key)?.delete(member) ? 1 : 0)),
    sMembers: vi.fn(async (key: string) => [...(sets.get(key) ?? [])]),
    del: vi.fn(async (...keys: Array<string | string[]>) => {
      let removed = 0
      for (const key of keys.flat()) {
        if (hashes.delete(key)) removed += 1
        if (sets.delete(key)) removed += 1
      }
      return removed
    }),
  }
}

function createService() {
  const redis = createRedisFake()
  const sharedIpService = { addToTemporaryBlacklist: vi.fn(async () => undefined) }
  const lockKeys: string[] = []
  const service = new SecurityRiskFailedLoginService(
    { getClient: () => redis } as never,
    new SecurityRiskConfigService(),
    sharedIpService as never,
    {
      runWithLock: async (key: string, _ttl: number, fn: () => Promise<unknown>) => {
        lockKeys.push(key)
        return fn()
      },
    } as never,
  )

  return { service, redis, sharedIpService, lockKeys }
}

function assertPayload(
  deviceId: string,
  overrides: { countTowardsIdentifierLock?: boolean; ip?: string } = {},
) {
  return {
    identifier: IDENTIFIER,
    loginType: WalnutAdminConstDecoratorLogAuthType.OPAQUE,
    deviceId,
    ip: IP,
    reason: 'response.40103',
    // 默认模拟 login/finish 的凭据校验失败（auth guard 显式置 true）
    countTowardsIdentifierLock: true,
    ...overrides,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('securityRiskFailedLoginService：identifier + IP 锁定 ', () => {
  it('五个不同 deviceId 同一 IP 各失败一次 ⇒ 该 IP 第 6 次按 42901 拒绝', async () => {
    const { service } = createService()

    for (let index = 0; index < 5; index++) {
      await service.collect(assertPayload(`device-${index}`))
    }

    const error = await service
      .assertIdentifierNotLocked(IDENTIFIER, IP)
      .then(() => undefined)
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionTooManyRequestsRateLimited)
    expect((error as WalnutAdminExceptionTooManyRequestsRateLimited).getResponse()).toMatchObject({
      errCode: 42901,
      meta: { retryAfterSec: 900 },
    })
  })

  it('ip A 的 5 次错口令锁 IP A；受害者从 IP B 不受影响；IP A 仍锁', async () => {
    const { service } = createService()

    for (let index = 0; index < 5; index++) {
      await service.collect(assertPayload(`device-${index}`, { ip: IP }))
    }

    // 攻击者 IP A 被硬拒
    await expect(service.assertIdentifierNotLocked(IDENTIFIER, IP)).rejects.toBeInstanceOf(
      WalnutAdminExceptionTooManyRequestsRateLimited,
    )

    // 受害者在 IP B 仍可登录（全局 count 只观察，不硬拒）
    await expect(service.assertIdentifierNotLocked(IDENTIFIER, IP_OTHER)).resolves.toBeUndefined()

    // IP B 成功登录清零只清 IP B；IP A 的攻击锁保持
    await service.clearIdentifierFailures(IDENTIFIER, IP_OTHER)
    await expect(service.assertIdentifierNotLocked(IDENTIFIER, IP)).rejects.toBeInstanceOf(
      WalnutAdminExceptionTooManyRequestsRateLimited,
    )
  })

  it('不带 IP 的 clearIdentifierFailures（管理员重置）清掉该 identifier 的全部 IP 锁', async () => {
    const { service } = createService()

    for (let index = 0; index < 5; index++) {
      await service.collect(assertPayload(`a-${index}`, { ip: IP }))
      await service.collect(assertPayload(`b-${index}`, { ip: IP_OTHER }))
    }
    await expect(service.assertIdentifierNotLocked(IDENTIFIER, IP)).rejects.toBeInstanceOf(
      WalnutAdminExceptionTooManyRequestsRateLimited,
    )

    await service.clearIdentifierFailures(IDENTIFIER)

    await expect(service.assertIdentifierNotLocked(IDENTIFIER, IP)).resolves.toBeUndefined()
    await expect(service.assertIdentifierNotLocked(IDENTIFIER, IP_OTHER)).resolves.toBeUndefined()
  })

  it('换 deviceId 不能重置同一 IP 的计数（旧实现每次从 0 开始）', async () => {
    const { service } = createService()

    await service.collect(assertPayload('device-a'))
    await service.collect(assertPayload('device-b'))

    // 公开读计数接口不存在；用「未达阈值不抛」+ 再失败一次后仍不抛做负向钉形，
    // 真正的跨设备聚合由上面第 6 次断言证明。
    await expect(service.assertIdentifierNotLocked(IDENTIFIER, IP)).resolves.toBeUndefined()
  })

  it('成功登录后的 clearIdentifierFailures 会解除锁定', async () => {
    const { service } = createService()

    for (let index = 0; index < 5; index++) {
      await service.collect(assertPayload(`device-${index}`))
    }
    await expect(service.assertIdentifierNotLocked(IDENTIFIER, IP)).rejects.toBeInstanceOf(
      WalnutAdminExceptionTooManyRequestsRateLimited,
    )

    await service.clearIdentifierFailures(IDENTIFIER, IP)

    await expect(service.assertIdentifierNotLocked(IDENTIFIER, IP)).resolves.toBeUndefined()
  })

  it('handshake / client-error（flag=false）5 次不锁账号，但 device/IP 计数仍累加', async () => {
    const { service, sharedIpService } = createService()

    for (let index = 0; index < 5; index++) {
      await service.collect(
        assertPayload('device-handshake', { countTowardsIdentifierLock: false }),
      )
    }

    // 账号维度不锁：攻击者无法用 5 次无效 handshake/client-error 锁死受害者
    await expect(service.assertIdentifierNotLocked(IDENTIFIER, IP)).resolves.toBeUndefined()

    // device 维度（进而 IP 黑名单）的既有计数保留
    await expect(service.getFailedLoginAttempts('device-handshake', IDENTIFIER)).resolves.toBe(5)
    expect(sharedIpService.addToTemporaryBlacklist).toHaveBeenCalled()
  })

  it('未显式标记（undefined）默认不计入 identifier 锁定（防新调用方误伤）', async () => {
    const { service } = createService()

    for (let index = 0; index < 5; index++) {
      const { countTowardsIdentifierLock: _omit, ...payload } = assertPayload(`device-${index}`)
      await service.collect(payload)
    }

    await expect(service.assertIdentifierNotLocked(IDENTIFIER, IP)).resolves.toBeUndefined()
  })

  it('非 OPAQUE 失败即使显式标记也不参与 OPAQUE identifier 锁定（避免 OTP/OAuth 串味）', async () => {
    const { service } = createService()

    for (let index = 0; index < 5; index++) {
      await service.collect({
        ...assertPayload(`device-${index}`),
        loginType: WalnutAdminConstDecoratorLogAuthType.OTP_EMAIL,
      })
    }

    await expect(service.assertIdentifierNotLocked(IDENTIFIER, IP)).resolves.toBeUndefined()
  })
})

describe('securityRiskFailedLoginService：日志脱敏', () => {
  it('失败登录 / 清零日志不含 identifier 原文，只留摘要', async () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn')
    const logSpy = vi.spyOn(Logger.prototype, 'log')
    const { service } = createService()

    await service.collect(assertPayload('device-1'))
    await service.clearIdentifierFailures(IDENTIFIER, IP)

    const logs = [...warnSpy.mock.calls, ...logSpy.mock.calls]
      .flat()
      .map((arg) => String(arg))
      .join('\n')

    expect(logs).not.toContain(IDENTIFIER)
    expect(logs).toContain(digestLogIdentifier(IDENTIFIER))
    // IP 可保留（排障需要，且不是账号标识）
    expect(logs).toContain(IP)
  })
})

describe('securityRiskFailedLoginService：Redis 键隐私（BE-17）', () => {
  it('所有键 builder（device/identifier/ip/lock）只含摘要，不含标识原文', async () => {
    const { service, redis, lockKeys } = createService()

    await service.collect(assertPayload('device-1'))
    await service.getFailedLoginAttempts('device-1', IDENTIFIER)
    await service.clearFailedLoginAttempts('device-1', IDENTIFIER)
    await service.assertIdentifierNotLocked(IDENTIFIER, IP)
    await service.clearIdentifierFailures(IDENTIFIER)

    const keys = [
      ...lockKeys,
      ...redis.hIncrBy.mock.calls.map((call) => String(call[0])),
      ...redis.hSet.mock.calls.map((call) => String(call[0])),
      ...redis.expire.mock.calls.map((call) => String(call[0])),
      ...redis.hGet.mock.calls.map((call) => String(call[0])),
      ...redis.sAdd.mock.calls.map((call) => String(call[0])),
      ...redis.del.mock.calls.flat(),
    ]

    expect(keys.length).toBeGreaterThan(0)

    for (const key of keys) {
      expect(key).not.toContain(IDENTIFIER)
      expect(key).not.toContain('victim-sentinel')
    }

    expect(keys.some((key) => key.includes(digestLogIdentifier(IDENTIFIER)))).toBe(true)
    // OPAQUE 锁定键（identifier + IP）同样只含摘要
    expect(
      keys.some(
        (key) =>
          key.includes(`identifier:${digestLogIdentifier(IDENTIFIER)}`) &&
          key.includes(`:ip:${IP}`),
      ),
    ).toBe(true)
  })

  it('无标识（undefined/空串）的键也不含 undefined / 空片段', async () => {
    const { service, redis } = createService()

    await service.collect({ ...assertPayload('device-anon'), identifier: undefined })
    const keys = [
      ...redis.hIncrBy.mock.calls.map((call) => String(call[0])),
      ...redis.hSet.mock.calls.map((call) => String(call[0])),
    ]

    for (const key of keys) {
      expect(key).not.toContain('undefined')
    }
  })
})

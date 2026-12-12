import { Logger } from '@nestjs/common'
import { digestLogIdentifier } from '@walnut-server/utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppTechCacheVerifyCodeService } from '../verifyCode.cache'

/**
 * 验证码缓存日志不落 identifier（邮箱 / 手机号）原文。
 * 判据：所有 debug / log / warn 行只允许摘要；验证码本身早已不进日志，
 * 这里补齐标识维度。
 */

const IDENTIFIER = 'alice@example.com'
const USER_ID = '11111111-1111-4111-8111-111111111111'

function createService(options: { attempts?: number } = {}) {
  const cacheService = {
    set: vi.fn(async () => undefined),
    get: vi.fn(async () => null),
    del: vi.fn(async () => undefined),
    takeIfValueWithAttempts: vi.fn(async () => 'ok'),
    incr: vi.fn(async () => options.attempts ?? 1),
    delByPattern: vi.fn(async () => []),
  }

  return {
    service: new AppTechCacheVerifyCodeService(cacheService as never),
    cacheService,
  }
}

function joined(calls: unknown[][]): string {
  return calls
    .flat()
    .map((arg) => String(arg))
    .join('\n')
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('verifyCodeCache：日志脱敏', () => {
  it('set / get / del（auth user / visitor / bizId）日志只含 identifier 摘要', async () => {
    const debugSpy = vi.spyOn(Logger.prototype, 'debug')
    const { service } = createService()

    await service.setVerifyCodeForAuthUserCache(USER_ID, IDENTIFIER, 123456, 300)
    await service.getVerifyCodeForAuthUserCache(USER_ID, IDENTIFIER)
    await service.delVerifyCodeForAuthUserCache(USER_ID, IDENTIFIER)

    await service.setVerifyCodeForVisitorCache(IDENTIFIER, 123456, 300)
    await service.getVerifyCodeForVisitorCache(IDENTIFIER)
    await service.delVerifyCodeForVisitorCache(IDENTIFIER)

    await service.setAliyunSmsBizIdForVisitorCache(IDENTIFIER, 'biz-1', 300)
    await service.getAliyunSmsBizIdForVisitorCache(IDENTIFIER)
    await service.delAliyunSmsBizIdForVisitorCache(IDENTIFIER)

    const logs = joined(debugSpy.mock.calls)
    expect(logs).toContain(digestLogIdentifier(IDENTIFIER))
    expect(logs).not.toContain(IDENTIFIER)
    expect(logs).not.toContain('alice')
  })

  it('consumeVerifyCode 的 log 日志不含 identifier 原文', async () => {
    const logSpy = vi.spyOn(Logger.prototype, 'log')
    const { service } = createService()

    await service.consumeVerifyCode(undefined, IDENTIFIER, '123456', 300)

    const logs = joined(logSpy.mock.calls)
    expect(logs).toContain(digestLogIdentifier(IDENTIFIER))
    expect(logs).not.toContain(IDENTIFIER)
  })

  it('recordVerifyCodeFailure 锁定 warn 不含 identifier 原文', async () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn')
    const { service } = createService({ attempts: 5 })

    await expect(service.recordVerifyCodeFailure(undefined, IDENTIFIER, 300)).resolves.toBe(
      'locked',
    )

    const logs = joined(warnSpy.mock.calls)
    expect(logs).toContain(digestLogIdentifier(IDENTIFIER))
    expect(logs).not.toContain(IDENTIFIER)
  })
})

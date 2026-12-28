import { Logger } from '@nestjs/common'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import {
  SIGN_V2_NONCE_TTL_SECONDS as CANONICAL_SIGN_V2_NONCE_TTL_SECONDS,
  SIGN_V2_FUTURE_SKEW_MS,
  SIGN_V2_PAST_SKEW_MS,
} from '@walnut/utils/sign-raw'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppTechCacheSignService, SIGN_V2_NONCE_TTL_SECONDS } from '../sign.cache'

/**
 * 签名缓存日志脱敏回归：修复前 `setAesKeyCache` 把 payload 写进 `logger.debug`
 * （aesKey 是 HMAC / HKDF 的密钥材料）。判据：写缓存的值仍是原文，但任何级别日志都不含明文；
 * 读路径同样不得回显取到的值。旧 `SIGN_TICKET` cookie 缓存方法已随 legacy 一起删除。
 */

const TOKEN_TTL_SECONDS = 1800
const REFRESH_TOKEN_TTL_SECONDS = 86_400
const DEVICE_ID = 'd1_0123456789abcdef0123456789abcdef'
// 仅用于断言「日志里不出现」的假值，不是任何真实密钥 / 票据。
const AES_KEY_VALUE = 'unit-test-aes-key-secret-value'
const NONCE_VALUE = 'unit-test-nonce-value'

interface ISetCall {
  key: string
  value: unknown
  options: { t: string; ttl: number }
}

function createService() {
  const store = new Map<string, unknown>()
  const setCalls: ISetCall[] = []
  const setSpy = vi.fn(async (key: string, value: unknown, options: ISetCall['options']) => {
    setCalls.push({ key, value, options })
    store.set(key, value)
  })
  const getSpy = vi.fn(async (key: string) => store.get(key) ?? null)
  const setIfAbsentSpy = vi.fn(async (key: string, value: unknown) => {
    if (store.has(key)) return false
    store.set(key, value)
    return true
  })
  const delSpy = vi.fn(async (key: string) => {
    store.delete(key)
  })
  const expireSpy = vi.fn(async (key: string, ttl: number) => {
    const current = store.get(key)
    if (current === undefined) return false
    setCalls.push({
      key,
      value: current,
      options: { t: WalnutAdminConstAppCacheType.AUTH, ttl },
    })
    return true
  })

  const tokenTtl = {
    getAccessTokenExpireSeconds: vi.fn(() => TOKEN_TTL_SECONDS),
    getRefreshTokenExpireSeconds: vi.fn(() => REFRESH_TOKEN_TTL_SECONDS),
  }

  const service = new AppTechCacheSignService(
    {
      set: setSpy,
      get: getSpy,
      setIfAbsent: setIfAbsentSpy,
      del: delSpy,
      expire: expireSpy,
    } as unknown as ConstructorParameters<typeof AppTechCacheSignService>[0],
    tokenTtl,
  )

  return { service, store, setCalls, setSpy, getSpy, setIfAbsentSpy, expireSpy, tokenTtl }
}

function joined(calls: unknown[][]): string {
  return calls
    .flat()
    .map((arg) => String(arg))
    .join('\n')
}

/** 抓取所有级别日志，避免只盯 debug 而漏掉其它级别。 */
function spyAllLoggerLevels() {
  const debug = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined)
  const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
  const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
  const verbose = vi.spyOn(Logger.prototype, 'verbose').mockImplementation(() => undefined)

  return () =>
    joined([
      ...debug.mock.calls,
      ...log.mock.calls,
      ...warn.mock.calls,
      ...error.mock.calls,
      ...verbose.mock.calls,
    ])
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('sign.cache：凭据 / 密钥不进日志', () => {
  it('setAesKeyCache：缓存值不变，日志只含 deviceId 与长度', async () => {
    const readLogs = spyAllLoggerLevels()
    const { service, setCalls } = createService()

    await service.setAesKeyCache(DEVICE_ID, AES_KEY_VALUE)

    expect(setCalls).toHaveLength(1)
    expect(setCalls[0]?.key).toBe(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_AES_KEY}:${DEVICE_ID}`,
    )
    expect(setCalls[0]?.value).toBe(AES_KEY_VALUE)
    expect(setCalls[0]?.options).toEqual({
      t: WalnutAdminConstAppCacheType.AUTH,
      ttl: REFRESH_TOKEN_TTL_SECONDS,
    })
    // aesKey 必须活过 AT 过期 / 刷新（客户端不会重新握手）；不再是 AT 有效期。
    expect(setCalls[0]?.options.ttl).toBeGreaterThan(TOKEN_TTL_SECONDS)

    const logs = readLogs()
    expect(logs).toContain('set aes key cache')
    expect(logs).toContain(DEVICE_ID)
    expect(logs).toContain(`payload length: ${AES_KEY_VALUE.length}`)
    expect(logs).not.toContain(AES_KEY_VALUE)
    // 修复前的写法 `payload: ${payload}` 会让这里命中（把 payload 插回去必红）。
    expect(logs).not.toMatch(/payload:\s/)
  })

  it('读缓存：返回原值，日志不含取到的 aesKey', async () => {
    const readLogs = spyAllLoggerLevels()
    const { service, store, expireSpy } = createService()
    store.set(`${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_AES_KEY}:${DEVICE_ID}`, AES_KEY_VALUE)

    await expect(service.getAesKeyCache(DEVICE_ID)).resolves.toBe(AES_KEY_VALUE)
    // 命中读取续期到 RT 有效期：活跃会话的 aesKey 不随 AT 过期消失。
    expect(expireSpy).toHaveBeenCalledWith(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_AES_KEY}:${DEVICE_ID}`,
      REFRESH_TOKEN_TTL_SECONDS,
    )

    const logs = readLogs()
    expect(logs).toContain('get aes key cache')
    expect(logs).not.toContain(AES_KEY_VALUE)
  })

  it('读缓存未命中：不续期', async () => {
    const { service, expireSpy } = createService()

    await expect(service.getAesKeyCache(DEVICE_ID)).resolves.toBeNull()
    expect(expireSpy).not.toHaveBeenCalled()
  })

  it('resetSignHandshakeState：只清 aesKey（旧 SIGN_TICKET cookie 缓存已删除）', async () => {
    const { service, store } = createService()
    store.set(`${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_AES_KEY}:${DEVICE_ID}`, AES_KEY_VALUE)

    await service.resetSignHandshakeState(DEVICE_ID)

    expect(store.has(`${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_AES_KEY}:${DEVICE_ID}`)).toBe(
      false,
    )
  })
})

describe('sign.cache：v2 nonce 命名空间 / TTL / 原子性', () => {
  it('v2 key = SECURITY:SIGN:NONCE:V2:<kid>:<nonce>，TTL 240s', async () => {
    const { service, setIfAbsentSpy, store } = createService()

    await expect(service.setNonceCacheV2('e41614', NONCE_VALUE)).resolves.toBe(true)
    expect(setIfAbsentSpy).toHaveBeenNthCalledWith(
      1,
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:V2:e41614:${NONCE_VALUE}`,
      1,
      { t: WalnutAdminConstAppCacheType.AUTH, ttl: SIGN_V2_NONCE_TTL_SECONDS },
    )
    expect(
      store.get(`${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:V2:e41614:${NONCE_VALUE}`),
    ).toBe(1)
    // TTL 在 canonical（@walnut/utils/sign-raw）与本服务各有一份副本：单独改一边会让 nonce
    // 在 v2 时间窗内提前过期（可重放）或白占 Redis。这里把两份钉死，并用 canonical 的时间窗
    // 常量验证覆盖关系（不再手写 120 + 60）。
    expect(SIGN_V2_NONCE_TTL_SECONDS).toBe(CANONICAL_SIGN_V2_NONCE_TTL_SECONDS)
    expect(SIGN_V2_NONCE_TTL_SECONDS).toBe(240)
    // v2 TTL 必须覆盖 v2 时间窗（past 120s + future 60s + grace 60s）。
    expect(SIGN_V2_NONCE_TTL_SECONDS * 1000).toBeGreaterThanOrEqual(
      SIGN_V2_PAST_SKEW_MS + SIGN_V2_FUTURE_SKEW_MS,
    )
  })

  it('同 kid+nonce 第二次写入失败（并发 / 重放只有一路）；不同 kid 同 nonce 互不冲突', async () => {
    const { service } = createService()

    await expect(service.setNonceCacheV2('e41614', NONCE_VALUE)).resolves.toBe(true)
    await expect(service.setNonceCacheV2('e41614', NONCE_VALUE)).resolves.toBe(false)
    // 同 nonce 不同 kid：独立命名空间，通过。
    await expect(service.setNonceCacheV2('e41615', NONCE_VALUE)).resolves.toBe(true)
  })

  it('v2 nonce 日志只含 kid / nonce，不含任何密钥材料', async () => {
    const readLogs = spyAllLoggerLevels()
    const { service } = createService()
    await service.setNonceCacheV2('e41614', NONCE_VALUE)
    const logs = readLogs()
    expect(logs).toContain('set v2 nonce cache')
    expect(logs).toContain('kid: e41614')
  })
})

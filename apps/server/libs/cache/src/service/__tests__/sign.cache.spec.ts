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

import {
  AppTechCacheSignService,
  SIGN_NONCE_TTL_SECONDS,
  SIGN_V2_NONCE_TTL_SECONDS,
} from '../sign.cache'

/**
 * 签名缓存日志脱敏回归：修复前 `setSignTicketCache` / `setAesKeyCache` 把 payload
 * 写进 `logger.debug`（ticket 是 Cookie 凭据，aesKey 是 HMAC 密钥 / HKDF salt）。
 * 判据：写缓存的值仍是原文，但任何级别日志都不含明文；读路径同样不得回显取到的值。
 */

const TOKEN_TTL_SECONDS = 1800
const DEVICE_ID = 'd1_0123456789abcdef0123456789abcdef'
// 仅用于断言「日志里不出现」的假值，不是任何真实密钥 / 票据。
const SIGN_TICKET_VALUE = 'unit-test-sign-ticket-secret-value'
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

  const tokenTtl = { getAccessTokenExpireSeconds: vi.fn(() => TOKEN_TTL_SECONDS) }

  const service = new AppTechCacheSignService(
    { set: setSpy, get: getSpy, setIfAbsent: setIfAbsentSpy } as unknown as ConstructorParameters<
      typeof AppTechCacheSignService
    >[0],
    tokenTtl as unknown as ConstructorParameters<typeof AppTechCacheSignService>[1],
  )

  return { service, store, setCalls, setSpy, getSpy, setIfAbsentSpy, tokenTtl }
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
  it('setSignTicketCache：缓存值不变，日志只含 deviceId 与长度', async () => {
    const readLogs = spyAllLoggerLevels()
    const { service, setCalls, tokenTtl } = createService()

    await service.setSignTicketCache(DEVICE_ID, SIGN_TICKET_VALUE)

    // 写入语义保持不变：同一缓存键、原文、AUTH 分类、AT TTL。
    expect(setCalls).toHaveLength(1)
    expect(setCalls[0]?.key).toBe(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_TICKET}:${DEVICE_ID}`,
    )
    expect(setCalls[0]?.value).toBe(SIGN_TICKET_VALUE)
    expect(setCalls[0]?.options).toEqual({
      t: WalnutAdminConstAppCacheType.AUTH,
      ttl: TOKEN_TTL_SECONDS,
    })
    expect(tokenTtl.getAccessTokenExpireSeconds).toHaveBeenCalledTimes(1)

    const logs = readLogs()
    expect(logs).toContain('set sign ticket cache')
    expect(logs).toContain(DEVICE_ID)
    expect(logs).toContain(`payload length: ${SIGN_TICKET_VALUE.length}`)
    expect(logs).not.toContain(SIGN_TICKET_VALUE)
  })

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
      ttl: TOKEN_TTL_SECONDS,
    })

    const logs = readLogs()
    expect(logs).toContain('set aes key cache')
    expect(logs).toContain(DEVICE_ID)
    expect(logs).toContain(`payload length: ${AES_KEY_VALUE.length}`)
    expect(logs).not.toContain(AES_KEY_VALUE)
  })

  it('两种写日志一起检查：ticket 与 aesKey 明文都不出现在任何级别日志', async () => {
    const readLogs = spyAllLoggerLevels()
    const { service } = createService()

    await service.setSignTicketCache(DEVICE_ID, SIGN_TICKET_VALUE)
    await service.setAesKeyCache(DEVICE_ID, AES_KEY_VALUE)

    const logs = readLogs()
    expect(logs).not.toContain(SIGN_TICKET_VALUE)
    expect(logs).not.toContain(AES_KEY_VALUE)
    // 修复前的写法 `payload: ${payload}` 会让这里命中（把 payload 插回去必红）。
    expect(logs).not.toMatch(/payload:\s/)
  })

  it('读缓存：返回原值，日志不含取到的 ticket / aesKey', async () => {
    const readLogs = spyAllLoggerLevels()
    const { service, store } = createService()
    store.set(
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_TICKET}:${DEVICE_ID}`,
      SIGN_TICKET_VALUE,
    )
    store.set(`${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_AES_KEY}:${DEVICE_ID}`, AES_KEY_VALUE)

    await expect(service.getSignTicketCache(DEVICE_ID)).resolves.toBe(SIGN_TICKET_VALUE)
    await expect(service.getAesKeyCache(DEVICE_ID)).resolves.toBe(AES_KEY_VALUE)

    const logs = readLogs()
    expect(logs).toContain('get sign ticket cache')
    expect(logs).toContain('get aes key cache')
    expect(logs).not.toContain(SIGN_TICKET_VALUE)
    expect(logs).not.toContain(AES_KEY_VALUE)
  })

  it('nonce 的一次性写入语义保持不变（SET NX EX 由 setIfAbsent 承担）', async () => {
    const readLogs = spyAllLoggerLevels()
    const { service, store, setIfAbsentSpy } = createService()

    await expect(service.setNonceCache(NONCE_VALUE)).resolves.toBe(true)
    await expect(service.setNonceCache(NONCE_VALUE)).resolves.toBe(false)

    expect(setIfAbsentSpy).toHaveBeenCalledTimes(2)
    expect(setIfAbsentSpy).toHaveBeenNthCalledWith(
      1,
      `${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:${NONCE_VALUE}`,
      1,
      { t: WalnutAdminConstAppCacheType.AUTH, ttl: SIGN_NONCE_TTL_SECONDS },
    )
    expect(store.get(`${WalnutAdminConstAppCacheKeys.SECURITY_SIGN_NONCE}:${NONCE_VALUE}`)).toBe(1)
    expect(readLogs()).toContain('set nonce cache')
  })

  it('nonce TTL 覆盖未来时间戳窗口：≥ 2×5min（时间戳容差），否则未来时钟可重放', () => {
    const TIMESTAMP_TOLERANCE_SECONDS = 5 * 60
    // 请求在 t1 到达：未来时间戳最晚接受至 ts+300s ≤ t1+600s → nonce 必须至少活到 t1+600s。
    expect(SIGN_NONCE_TTL_SECONDS).toBeGreaterThanOrEqual(2 * TIMESTAMP_TOLERANCE_SECONDS)
    expect(SIGN_NONCE_TTL_SECONDS).toBe(11 * 60)
  })
})

describe('sign.cache：v2 nonce 命名空间 / TTL / 原子性', () => {
  it('v2 key = SECURITY:SIGN:NONCE:V2:<kid>:<nonce>，TTL 240s（与 v1 660s 隔离）', async () => {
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

  it('同 kid+nonce 第二次写入失败（并发 / 重放只有一路）；不同 kid / v1 同 nonce 互不冲突', async () => {
    const { service } = createService()

    await expect(service.setNonceCacheV2('e41614', NONCE_VALUE)).resolves.toBe(true)
    await expect(service.setNonceCacheV2('e41614', NONCE_VALUE)).resolves.toBe(false)
    // 同 nonce 不同 kid：独立命名空间，通过。
    await expect(service.setNonceCacheV2('e41615', NONCE_VALUE)).resolves.toBe(true)
    // 同 nonce 在 v1 命名空间：独立，通过。
    await expect(service.setNonceCache(NONCE_VALUE)).resolves.toBe(true)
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

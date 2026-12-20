import { Logger } from '@nestjs/common'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminExceptionInvalidSignature } from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { SignTicketHelper } from '../sign-ticket'

/**
 * SIGN_TICKET 生命周期回归（v1/v2 browser 遗留）：缓存命中续签、失配 40112、
 * 缺失时分布式锁 + 双重检查生成；lock key / TTL / cookie maxAge / value 与拆分前一致。
 */

const DEVICE_ID = 'ticket-device'
const CACHED = 'cached-ticket'
const REQ = { method: 'GET' } as unknown as IWalnutAdminExpressRequest

function createHelper(options: {
  tickets: Array<string | null>
  lockThrows?: boolean
  tokenSeconds?: number
}) {
  const tickets = [...options.tickets]
  const getSignTicketCache = vi.fn(async () => (tickets.length > 0 ? tickets.shift() : null))
  const setSignTicketCache = vi.fn(async () => undefined)
  const setResponseCookie = vi.fn()
  const runWithLock = vi.fn(async (_key: string, _ttl: number, fn: () => Promise<unknown>) => {
    if (options.lockThrows === true) throw new Error('lock timeout')
    return fn()
  })
  const logger = {
    debug: vi.fn(),
    error: vi.fn(),
    log: vi.fn(),
    warn: vi.fn(),
  }
  const helper = new SignTicketHelper(
    logger as unknown as Logger,
    { getSignTicketCache, setSignTicketCache } as never,
    { setResponseCookie } as never,
    { runWithLock } as never,
    { getAccessTokenExpireSeconds: () => options.tokenSeconds ?? 3600 } as never,
  )
  return { helper, logger, getSignTicketCache, setSignTicketCache, setResponseCookie, runWithLock }
}

describe('signTicketHelper：缓存命中 / 失配', () => {
  it('缓存存在且 cookie 一致 / 缺失 → 续签 + 写 cookie，不加锁', async () => {
    for (const cookie of [CACHED, undefined]) {
      const { helper, setSignTicketCache, setResponseCookie, runWithLock } = createHelper({
        tickets: [CACHED],
      })
      await helper.validate(DEVICE_ID, cookie, REQ)
      expect(setSignTicketCache).toHaveBeenCalledWith(DEVICE_ID, CACHED)
      expect(setResponseCookie).toHaveBeenCalledWith(REQ, [
        {
          key: WalnutAdminConstCookieKeys.SIGN_TICKET,
          value: CACHED,
          options: { maxAge: 3600 * 1000 },
        },
      ])
      expect(runWithLock).not.toHaveBeenCalled()
    }
  })

  it('cookie 与缓存不一致 → 40112 摘要日志；不续签 / 不写 cookie / 不加锁', async () => {
    const { helper, logger, setSignTicketCache, setResponseCookie, runWithLock } = createHelper({
      tickets: [CACHED],
    })
    await expect(helper.validate(DEVICE_ID, 'forged-ticket', REQ)).rejects.toBeInstanceOf(
      WalnutAdminExceptionInvalidSignature,
    )
    expect(setSignTicketCache).not.toHaveBeenCalled()
    expect(setResponseCookie).not.toHaveBeenCalled()
    expect(runWithLock).not.toHaveBeenCalled()
    const [message] = logger.error.mock.calls[0] as [string]
    expect(message).toContain('Sign guard: sign ticket mismatch')
    // 日志只打摘要，不出现 cookie 原文
    expect(message).not.toContain('forged-ticket')
    expect(message).not.toContain(CACHED)
  })

  it('cookie maxAge 跟随 access token 过期秒数（tokenService 可注入）', async () => {
    const { helper, setResponseCookie } = createHelper({ tickets: [CACHED], tokenSeconds: 120 })
    await helper.validate(DEVICE_ID, CACHED, REQ)
    expect(setResponseCookie).toHaveBeenCalledWith(REQ, [
      {
        key: WalnutAdminConstCookieKeys.SIGN_TICKET,
        value: CACHED,
        options: { maxAge: 120 * 1000 },
      },
    ])
  })
})

describe('signTicketHelper：缓存缺失 → 分布式锁 + 双重检查', () => {
  it('锁内双重检查仍缺失 → 生成 16B base64url ticket，写缓存 + cookie；lock key/TTL 不变', async () => {
    const { helper, getSignTicketCache, setSignTicketCache, setResponseCookie, runWithLock } =
      createHelper({ tickets: [null, null] })

    await helper.validate(DEVICE_ID, undefined, REQ)

    expect(runWithLock).toHaveBeenCalledTimes(1)
    expect(runWithLock.mock.calls[0]?.[0]).toBe(
      `${WalnutAdminConstAppCacheKeys.APP_MURLOCK}:SIGN:${DEVICE_ID}`,
    )
    expect(runWithLock.mock.calls[0]?.[1]).toBe(3000)
    expect(getSignTicketCache).toHaveBeenCalledTimes(2)
    expect(setSignTicketCache).toHaveBeenCalledTimes(1)

    const [deviceId, created] = setSignTicketCache.mock.calls[0] as unknown as [string, string]
    expect(deviceId).toBe(DEVICE_ID)
    expect(created).toMatch(/^[\w-]{22}$/)
    expect(setResponseCookie).toHaveBeenCalledWith(REQ, [
      {
        key: WalnutAdminConstCookieKeys.SIGN_TICKET,
        value: created,
        options: { maxAge: 3600 * 1000 },
      },
    ])
  })

  it('锁内双重检查命中 → 复用已有 ticket（写 cookie，不重写缓存）', async () => {
    const { helper, logger, setSignTicketCache, setResponseCookie, runWithLock } = createHelper({
      tickets: [null, 'double-check-ticket'],
    })
    await helper.validate(DEVICE_ID, undefined, REQ)
    expect(runWithLock).toHaveBeenCalledTimes(1)
    expect(setSignTicketCache).not.toHaveBeenCalled()
    expect(setResponseCookie).toHaveBeenCalledWith(REQ, [
      {
        key: WalnutAdminConstCookieKeys.SIGN_TICKET,
        value: 'double-check-ticket',
        options: { maxAge: 3600 * 1000 },
      },
    ])
    expect(logger.log).toHaveBeenCalledWith(`Sign ticket double cache hit: ${DEVICE_ID}`)
  })

  it('锁获取失败向上抛出（不写缓存 / 不写 cookie）', async () => {
    const { helper, setSignTicketCache, setResponseCookie } = createHelper({
      tickets: [null],
      lockThrows: true,
    })
    await expect(helper.validate(DEVICE_ID, undefined, REQ)).rejects.toThrow('lock timeout')
    expect(setSignTicketCache).not.toHaveBeenCalled()
    expect(setResponseCookie).not.toHaveBeenCalled()
  })
})

import type { IWalnutAdminSseClientData } from '@walnut/contract/sse'
import { WalnutAdminConstAppCacheType } from '@walnut-server/const/app/cache'
import { hashSseClientId } from '@walnut-server/sse'
import { describe, expect, it, vi } from 'vitest'
import {
  OAUTH_SSE_RESULT_KEY_PREFIX,
  OAUTH_SSE_RESULT_TTL_SECONDS,
  OAuthSseBridgeService,
} from '../oauth-sse-bridge.service'

interface CacheEntry {
  value: unknown
  ttl: number
}

function makeHarness(withBus = true) {
  const store = new Map<string, CacheEntry>()
  const cache = {
    set: vi.fn(async (key: string, value: unknown, options: { ttl: number }) => {
      store.set(key, { value, ttl: options.ttl })
    }),
    take: vi.fn(async (key: string) => {
      const entry = store.get(key)
      store.delete(key)
      return entry?.value ?? null
    }),
  }
  const sse = { hasClientByHash: vi.fn(() => true), sendToClientByHash: vi.fn(() => true) }
  const bus = { publishToPeers: vi.fn() }
  const service = new OAuthSseBridgeService(
    cache as never,
    sse as never,
    (withBus ? bus : undefined) as never,
  )

  return { service, cache, sse, bus, store }
}

const payload: IWalnutAdminSseClientData = {
  success: true,
  message: 'success',
  data: { event: 'token:github', accessToken: 'at-1', sessionKey: 'sk-1' },
}

describe('oAuthSseBridgeService：跨实例 OAuth 结果投递', () => {
  it('publishResult 写 30s 结果键 + 只广播 channelHash（不上总线令牌）', async () => {
    const { service, cache, bus } = makeHarness()
    const clientId = 'oauth/github/device/d1'

    await expect(service.publishResult(clientId, payload)).resolves.toBe(true)

    const hash = hashSseClientId(clientId)
    expect(hash).toMatch(/^[0-9a-f]{32}$/)
    expect(cache.set).toHaveBeenCalledWith(`${OAUTH_SSE_RESULT_KEY_PREFIX}${hash}`, payload, {
      t: WalnutAdminConstAppCacheType.AUTH,
      ttl: OAUTH_SSE_RESULT_TTL_SECONDS,
    })
    // 只发远端（本地已由控制器投递；本地 emit 会先 GETDEL 掉结果键）
    expect(bus.publishToPeers).toHaveBeenCalledWith('auth.oauth.sse.ready', { channelHash: hash })
    // 总线消息不含凭据
    expect(JSON.stringify(bus.publishToPeers.mock.calls)).not.toContain('at-1')
    expect(JSON.stringify(bus.publishToPeers.mock.calls)).not.toContain('sk-1')
  })

  it('持有频道：GETDEL 一次并本地投递；第二次消费为空', async () => {
    const { service, sse, store } = makeHarness()
    const clientId = 'oauth/github/device/d1'
    const hash = hashSseClientId(clientId)

    store.set(`${OAUTH_SSE_RESULT_KEY_PREFIX}${hash}`, {
      value: payload,
      ttl: OAUTH_SSE_RESULT_TTL_SECONDS,
    })

    await service.handleSseReady({ channelHash: hash })
    await service.handleSseReady({ channelHash: hash })

    expect(sse.hasClientByHash).toHaveBeenCalledWith(hash)
    expect(sse.sendToClientByHash).toHaveBeenCalledOnce()
    expect(sse.sendToClientByHash).toHaveBeenCalledWith(hash, payload)
  })

  it('本实例没有频道：不 GETDEL（结果键留给持有者），不发送、不抛错', async () => {
    const { service, cache, sse, store } = makeHarness()
    const hash = 'b'.repeat(32)

    sse.hasClientByHash.mockReturnValue(false)
    store.set(`${OAUTH_SSE_RESULT_KEY_PREFIX}${hash}`, {
      value: payload,
      ttl: OAUTH_SSE_RESULT_TTL_SECONDS,
    })

    await expect(service.handleSseReady({ channelHash: hash })).resolves.toBeUndefined()

    expect(cache.take).not.toHaveBeenCalled()
    expect(sse.sendToClientByHash).not.toHaveBeenCalled()
    // 一次性结果键仍在，持有频道的实例随后仍能取到
    expect(store.has(`${OAUTH_SSE_RESULT_KEY_PREFIX}${hash}`)).toBe(true)
  })

  it('持有频道但键已过期 / 已被消费：静默返回', async () => {
    const { service, cache, sse } = makeHarness()

    await expect(service.handleSseReady({ channelHash: 'c'.repeat(32) })).resolves.toBeUndefined()
    expect(cache.take).toHaveBeenCalledOnce()
    expect(sse.sendToClientByHash).not.toHaveBeenCalled()
  })

  it('bus 未装配时仍写结果键（纯单实例语义不变）', async () => {
    const { service, cache, bus } = makeHarness(false)

    await expect(service.publishResult('oauth/gitee/device/d1', payload)).resolves.toBe(true)
    expect(cache.set).toHaveBeenCalledOnce()
    expect(bus.publishToPeers).not.toHaveBeenCalled()
  })

  it('写结果键失败只返回 false，不抛错', async () => {
    const { service, cache } = makeHarness()
    cache.set.mockRejectedValueOnce(new Error('redis down'))

    await expect(service.publishResult('oauth/github/device/d1', payload)).resolves.toBe(false)
  })
})

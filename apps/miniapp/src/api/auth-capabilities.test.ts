import { AuthRoutes } from '@walnut/contract'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { httpClient } from '@/http/axios-client'
import {
  getAuthCapabilitiesAPI,
  loadAuthCapabilities,
  loadAuthCapabilitiesCached,
  normalizeAuthCapabilities,
  resetAuthCapabilitiesCache,
} from './auth-capabilities'

const VALID = {
  carrier: {
    clientType: 'miniapp',
    refreshToken: 'body',
    capSolver: null,
    sign: 'session',
    mfaFactorUi: true,
    qrConfirmUi: true,
    opaqueClient: false,
  },
  channels: {
    otp: {
      sms: { enabled: true, sendEnabled: true, configured: true },
      email: { enabled: false, sendEnabled: false, configured: false },
    },
    opaque: { enabled: false },
    qr: { enabled: true },
    oauth: {
      enabled: false,
      providers: { google: false, github: false, gitee: false },
    },
    wechat: { enabled: false, legacy: true },
  },
  registration: {
    allowed: false,
    targetRealm: null,
    allowedRealms: ['app'],
  },
}

afterEach(() => {
  vi.restoreAllMocks()
  resetAuthCapabilitiesCache()
})

describe('normalizeAuthCapabilities', () => {
  it('合法响应原样收窄', () => {
    expect(normalizeAuthCapabilities(VALID)).toEqual(VALID)
  })

  it('坏形状 / 缺 channels 返回 null，布尔严格判定', () => {
    expect(normalizeAuthCapabilities(null)).toBeNull()
    expect(normalizeAuthCapabilities([])).toBeNull()
    expect(normalizeAuthCapabilities({ carrier: {} })).toBeNull()
    expect(normalizeAuthCapabilities({ channels: null })).toBeNull()

    const normalized = normalizeAuthCapabilities({
      channels: {
        otp: { sms: { enabled: 'yes' } },
        qr: { enabled: 1 },
      },
    })
    expect(normalized?.channels.qr.enabled).toBe(false)
    expect(normalized?.channels.otp.sms).toEqual({
      enabled: false,
      sendEnabled: false,
      configured: false,
    })
    expect(normalized?.channels.oauth.providers).toEqual({
      google: false,
      github: false,
      gitee: false,
    })
  })
})

describe('loadAuthCapabilities', () => {
  it('成功走 GET /auth/capabilities 并返回收窄结果', async () => {
    const get = vi.spyOn(httpClient, 'get').mockResolvedValue(VALID)

    await expect(loadAuthCapabilities()).resolves.toEqual(VALID)
    expect(get).toHaveBeenCalledWith({ url: AuthRoutes.CAPABILITIES })
    expect(AuthRoutes.CAPABILITIES).toBe('/auth/capabilities')
  })

  it('网络失败 / 坏形状返回 null（不抛）', async () => {
    vi.spyOn(httpClient, 'get').mockRejectedValue(new Error('network down'))
    await expect(loadAuthCapabilities()).resolves.toBeNull()

    vi.spyOn(httpClient, 'get').mockResolvedValue({ channels: null })
    await expect(loadAuthCapabilities()).resolves.toBeNull()
  })

  it('缓存版只请求一次（同 AppService 生命周期复用）', async () => {
    const get = vi.spyOn(httpClient, 'get').mockResolvedValue(VALID)

    await expect(loadAuthCapabilitiesCached()).resolves.toEqual(VALID)
    await expect(loadAuthCapabilitiesCached()).resolves.toEqual(VALID)
    expect(get).toHaveBeenCalledTimes(1)
    expect(getAuthCapabilitiesAPI).toBeTypeOf('function')
  })
})

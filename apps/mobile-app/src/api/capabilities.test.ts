import type { MobileAuthCapabilities } from './capabilities'
import type { MobileHttpClient } from '@/http/fetch-client'
import { AuthRoutes } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { FetchHttpError } from '@/http/fetch-client'
import {
  isOpaqueLoginEnabled,
  loadMobileAuthCapabilities,
  normalizeMobileAuthCapabilities,
} from './capabilities'

const VALID: MobileAuthCapabilities = {
  carrier: {
    clientType: 'mobile-app',
    refreshToken: 'body',
    capSolver: 'cap-js',
    sign: 'session',
    mfaFactorUi: true,
    qrConfirmUi: true,
    opaqueClient: true,
  },
  channels: {
    otp: {
      sms: { enabled: true, sendEnabled: true, configured: true },
      email: { enabled: true, sendEnabled: true, configured: true },
    },
    opaque: { enabled: true },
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

function clientWith(get: (config: { url: string }) => Promise<unknown>) {
  return { get } as unknown as Pick<MobileHttpClient, 'get'>
}

describe('normalizeMobileAuthCapabilities', () => {
  it('合法响应逐字段收窄', () => {
    expect(normalizeMobileAuthCapabilities(VALID)).toEqual(VALID)
  })

  it('缺 channels / 非对象返回 null；布尔严格判定，非法 carrier 回落 mobile-app', () => {
    expect(normalizeMobileAuthCapabilities(null)).toBeNull()
    expect(normalizeMobileAuthCapabilities([])).toBeNull()
    expect(normalizeMobileAuthCapabilities({ carrier: {} })).toBeNull()

    const normalized = normalizeMobileAuthCapabilities({
      carrier: { clientType: 'miniapp', sign: 'browser', refreshToken: 'cookie' },
      channels: {
        otp: { sms: { enabled: 'yes' }, email: {} },
        opaque: {},
        qr: { enabled: 1 },
        oauth: {},
        wechat: {},
      },
    })

    expect(normalized?.carrier).toMatchObject({
      clientType: 'miniapp',
      refreshToken: 'cookie',
      opaqueClient: false,
    })
    expect(normalized?.channels.opaque.enabled).toBe(false)
    expect(normalized?.channels.qr.enabled).toBe(false)
    expect(normalized?.channels.otp.sms).toEqual({
      enabled: false,
      sendEnabled: false,
      configured: false,
    })
  })

  it('缺 clientType 时默认 mobile-app', () => {
    const normalized = normalizeMobileAuthCapabilities({ channels: {} })
    expect(normalized?.carrier.clientType).toBe('mobile-app')
    expect(normalized?.carrier.refreshToken).toBe('body')
  })
})

describe('loadMobileAuthCapabilities', () => {
  it('走 GET /auth/capabilities 并返回收窄结果', async () => {
    const get = vi.fn(async () => VALID)
    await expect(loadMobileAuthCapabilities(clientWith(get))).resolves.toEqual(VALID)
    expect(get).toHaveBeenCalledWith({ url: AuthRoutes.CAPABILITIES })
  })

  it('网络失败 / 业务错误 / 坏形状 → null（fail-closed 隐藏密码入口）', async () => {
    await expect(
      loadMobileAuthCapabilities(
        clientWith(async () => {
          throw new FetchHttpError(50301, 'down')
        }),
      ),
    ).resolves.toBeNull()

    await expect(
      loadMobileAuthCapabilities(clientWith(async () => ({ channels: null }))),
    ).resolves.toBeNull()
  })

  it('密码入口仅 capabilities.channels.opaque.enabled === true 时开启', () => {
    expect(isOpaqueLoginEnabled(VALID)).toBe(true)
    expect(
      isOpaqueLoginEnabled({
        ...VALID,
        channels: { ...VALID.channels, opaque: { enabled: false } },
      }),
    ).toBe(false)
    expect(isOpaqueLoginEnabled(null)).toBe(false)
    expect(isOpaqueLoginEnabled(undefined)).toBe(false)
  })
})

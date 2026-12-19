import type { IWalnutAdminClientType } from '@walnut/contract'
import type { IVerifiedRefreshSessionResolver } from '../verified-native-session'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstAuthHeaderKeys } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { isVerifiedNativeSessionRequest } from '../verified-native-session'

/**
 * 原生豁免证明：只认服务端 RT 行（未撤销 + clientType 原生 + deviceId 匹配）与
 * header/body RT 通道；`x-client-type` 自报头不参与。
 */

const DEVICE_ID = `d1_${'a'.repeat(32)}`
const OTHER_DEVICE_ID = `d1_${'b'.repeat(32)}`
const JTI = 'native-rt-jti-123'

function request(options: {
  headers?: Record<string, string>
  body?: unknown
  cookieJti?: string
}) {
  return {
    headers: options.headers ?? {},
    body: options.body ?? {},
    signedCookies:
      options.cookieJti === undefined
        ? {}
        : { [WalnutAdminConstCookieKeys.RT_JTI]: options.cookieJti },
  } as unknown as IWalnutAdminExpressRequest
}

function resolverOf(owner: {
  deviceId: string
  clientType: IWalnutAdminClientType
}): IVerifiedRefreshSessionResolver {
  return { getRefreshSessionOwner: vi.fn(async () => owner) }
}

describe('isVerifiedNativeSessionRequest', () => {
  it('header RT + 合法设备 + 原生 RT 行且 device 匹配 → true', async () => {
    await expect(
      isVerifiedNativeSessionRequest(
        request({
          headers: {
            [WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN]: JTI,
            [WalnutAdminConstAuthHeaderKeys.DEVICE_ID]: DEVICE_ID,
          },
        }),
        resolverOf({ deviceId: DEVICE_ID, clientType: 'miniapp' }),
      ),
    ).resolves.toBe(true)
  })

  it('body RT + 合法设备 + mobile-app RT 行 → true（原生无 cookie jar）', async () => {
    await expect(
      isVerifiedNativeSessionRequest(
        request({
          headers: { [WalnutAdminConstAuthHeaderKeys.DEVICE_ID]: DEVICE_ID },
          body: { refreshToken: JTI },
        }),
        resolverOf({ deviceId: DEVICE_ID, clientType: 'mobile-app' }),
      ),
    ).resolves.toBe(true)
  })

  it('cookie 通道 RT / 缺失 resolver / 缺失 RT → false（浏览器模型不走原生豁免）', async () => {
    const cookieReq = request({
      cookieJti: JTI,
      headers: { [WalnutAdminConstAuthHeaderKeys.DEVICE_ID]: DEVICE_ID },
    })
    expect(
      await isVerifiedNativeSessionRequest(
        cookieReq,
        resolverOf({ deviceId: DEVICE_ID, clientType: 'miniapp' }),
      ),
    ).toBe(false)
    expect(await isVerifiedNativeSessionRequest(cookieReq)).toBe(false)
    expect(
      await isVerifiedNativeSessionRequest(
        request({ headers: { [WalnutAdminConstAuthHeaderKeys.DEVICE_ID]: DEVICE_ID } }),
        resolverOf({ deviceId: DEVICE_ID, clientType: 'miniapp' }),
      ),
    ).toBe(false)
  })

  it('自报 x-client-type 不参与：只有 header 声明、无有效 RT 行 → false', async () => {
    const req = request({
      headers: {
        'x-client-type': 'miniapp',
        [WalnutAdminConstAuthHeaderKeys.DEVICE_ID]: DEVICE_ID,
        [WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN]: 'missing-rt',
      },
    })
    const resolver: IVerifiedRefreshSessionResolver = {
      getRefreshSessionOwner: vi.fn(async () => {
        throw new Error('not found')
      }),
    }

    expect(await isVerifiedNativeSessionRequest(req, resolver)).toBe(false)
  })

  it('浏览器端 RT 行（admin-web）→ false（伪造声明不能豁免）', async () => {
    await expect(
      isVerifiedNativeSessionRequest(
        request({
          headers: {
            'x-client-type': 'miniapp',
            [WalnutAdminConstAuthHeaderKeys.DEVICE_ID]: DEVICE_ID,
            [WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN]: JTI,
          },
        }),
        resolverOf({ deviceId: DEVICE_ID, clientType: 'admin-web' }),
      ),
    ).resolves.toBe(false)
  })

  it('设备不匹配 / 设备形态非法 → false', async () => {
    await expect(
      isVerifiedNativeSessionRequest(
        request({
          headers: {
            [WalnutAdminConstAuthHeaderKeys.DEVICE_ID]: OTHER_DEVICE_ID,
            [WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN]: JTI,
          },
        }),
        resolverOf({ deviceId: DEVICE_ID, clientType: 'miniapp' }),
      ),
    ).resolves.toBe(false)

    await expect(
      isVerifiedNativeSessionRequest(
        request({
          headers: {
            [WalnutAdminConstAuthHeaderKeys.DEVICE_ID]: 'not-valid-device',
            [WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN]: JTI,
          },
        }),
        resolverOf({ deviceId: DEVICE_ID, clientType: 'miniapp' }),
      ),
    ).resolves.toBe(false)
  })
})

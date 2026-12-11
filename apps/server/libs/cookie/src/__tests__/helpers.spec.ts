import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstAuthHeaderKeys } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { getWalnutAdminDeviceId, getWalnutAdminDeviceIdWithSource } from '../helpers'

/**
 * 认证层要区分设备 id 的来源（签名 cookie vs 裸 header）。
 * 本文件钉住 helper 的优先级与来源标记；「浏览器端 header 被拒」的判据在
 * `access-payload.validator` / jwt-access.strategy.spec。
 */

const COOKIE_DEVICE = `d1_${'c'.repeat(32)}`
const HEADER_DEVICE = `d1_${'h'.repeat(32)}`

function request(options: { cookie?: string; header?: string }): IWalnutAdminExpressRequest {
  return {
    signedCookies:
      options.cookie === undefined
        ? {}
        : { [WalnutAdminConstCookieKeys.DEVICE_ID]: options.cookie },
    headers:
      options.header === undefined
        ? {}
        : { [WalnutAdminConstAuthHeaderKeys.DEVICE_ID]: options.header },
  } as unknown as IWalnutAdminExpressRequest
}

describe('getWalnutAdminDeviceIdWithSource：cookie 优先并保留来源', () => {
  it('cookie + header 同时存在 → 取 cookie，source=cookie', () => {
    expect(
      getWalnutAdminDeviceIdWithSource(request({ cookie: COOKIE_DEVICE, header: HEADER_DEVICE })),
    ).toEqual({ deviceId: COOKIE_DEVICE, source: 'cookie' })
  })

  it('只有 header → source=header', () => {
    expect(getWalnutAdminDeviceIdWithSource(request({ header: HEADER_DEVICE }))).toEqual({
      deviceId: HEADER_DEVICE,
      source: 'header',
    })
  })

  it('都没有 → undefined', () => {
    expect(getWalnutAdminDeviceIdWithSource(request({}))).toBeUndefined()
  })

  it('getWalnutAdminDeviceId 仍只返回字符串（DeviceGuard 等旧消费方零改动）', () => {
    expect(getWalnutAdminDeviceId(request({ header: HEADER_DEVICE }))).toBe(HEADER_DEVICE)
  })
})

import type { IWalnutAdminClientType } from '@walnut/contract'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { describe, expect, it } from 'vitest'
import { resolveSignDeviceSource, resolveSignRequestProfile } from '../sign-device-source'

/**
 * Round6 签名 / 握手 deviceId 来源判定表（纯函数）：
 * - 已认证：AT ct 权威；浏览器只认签名 cookie；native 只认 header 且必须 = auth.subject.deviceId；
 * - 未认证：只允许浏览器 + 签名 cookie；native 匿名 / 仅 header / 错配一律拒绝；
 * - 验证选项：握手控制器 `validateDeviceId:true` 额外要求 `d1_` 形态；SignGuard 沿用浏览器旧口径。
 */

const VALID_DEVICE = 'd1_0123456789abcdef0123456789abcdef'
const OTHER_DEVICE = 'd1_ffffffffffffffffffffffffffffffff'
const COOKIE = { [WalnutAdminConstCookieKeys.DEVICE_ID]: VALID_DEVICE }

function nativeRequest(patch: {
  header?: string
  subject?: { deviceId?: string; clientType?: IWalnutAdminClientType } | null
  user?: { ct?: 'miniapp' | 'mobile-app' | 'admin-web' } | null
  cookies?: Record<string, string>
}) {
  return {
    headers:
      patch.header === undefined
        ? { 'x-device-id': VALID_DEVICE }
        : { 'x-device-id': patch.header },
    signedCookies: patch.cookies ?? {},
    user: patch.user === undefined ? { ct: 'miniapp' as const } : patch.user,
    auth: {
      declaration: {
        clientType: 'miniapp' as const,
        raw: 'miniapp',
        source: 'header' as const,
        valid: true,
      },
      subject:
        patch.subject === undefined
          ? { deviceId: VALID_DEVICE, clientType: 'miniapp' as const }
          : patch.subject,
    },
  }
}

function browserRequest(patch: {
  user?: { ct?: 'admin-web' | 'admin-desktop' } | null
  cookies?: Record<string, string>
  header?: string
}) {
  return {
    headers: patch.header === undefined ? {} : { 'x-device-id': patch.header },
    signedCookies: patch.cookies ?? {},
    user: patch.user === undefined ? null : patch.user,
    auth: {
      declaration: null,
      subject: null,
    },
  }
}

describe('resolveSignRequestProfile：四端载体画像', () => {
  it('已认证以 AT ct 为权威（即使声明头不同）', () => {
    expect(
      resolveSignRequestProfile({
        user: { ct: 'mobile-app' },
        auth: { declaration: { clientType: 'admin-web', valid: true } },
      }),
    ).toEqual({ clientType: 'mobile-app', native: true, source: 'access-token' })
    expect(resolveSignRequestProfile({ user: { ct: 'admin-web' } })).toEqual({
      clientType: 'admin-web',
      native: false,
      source: 'access-token',
    })
  })

  it('未认证按合法声明端；未声明 / 非法声明回落 admin-web', () => {
    expect(
      resolveSignRequestProfile({
        auth: { declaration: { clientType: 'miniapp', valid: true } },
      }),
    ).toEqual({ clientType: 'miniapp', native: true, source: 'declaration' })
    expect(
      resolveSignRequestProfile({
        auth: { declaration: { clientType: 'miniapp', valid: false } },
      }),
    ).toEqual({ clientType: 'admin-web', native: false, source: 'default' })
    expect(resolveSignRequestProfile({})).toEqual({
      clientType: 'admin-web',
      native: false,
      source: 'default',
    })
  })
})

describe('resolveSignDeviceSource：浏览器载体（admin-web / admin-desktop）', () => {
  it('匿名 + 签名 cookie → cookie 来源', () => {
    expect(resolveSignDeviceSource(browserRequest({ cookies: COOKIE }))).toMatchObject({
      ok: true,
      deviceId: VALID_DEVICE,
      source: 'cookie',
    })
  })

  it('匿名 + 只有 x-device-id header → 拒绝（绝不回落 header）', () => {
    expect(resolveSignDeviceSource(browserRequest({ header: VALID_DEVICE }))).toMatchObject({
      ok: false,
      reason: 'browser_device_id_missing',
    })
  })

  it('已认证浏览器 AT + 只有 header（无 signature cookie）→ 拒绝', () => {
    const result = resolveSignDeviceSource(
      browserRequest({ user: { ct: 'admin-web' }, header: VALID_DEVICE }),
    )
    expect(result).toMatchObject({ ok: false, reason: 'browser_device_id_missing' })
  })

  it('已认证浏览器 AT + cookie → cookie 来源', () => {
    const result = resolveSignDeviceSource(
      browserRequest({ user: { ct: 'admin-desktop' }, cookies: COOKIE }),
    )
    expect(result).toMatchObject({ ok: true, source: 'cookie', deviceId: VALID_DEVICE })
  })

  it('validateDeviceId:true 时非法形态 → browser_device_id_invalid；false 时保留旧口径', () => {
    const legacyId = 'b5'.repeat(32)
    const cookies = { [WalnutAdminConstCookieKeys.DEVICE_ID]: legacyId }
    expect(
      resolveSignDeviceSource(browserRequest({ cookies }), { validateDeviceId: true }),
    ).toMatchObject({ ok: false, reason: 'browser_device_id_invalid' })
    expect(resolveSignDeviceSource(browserRequest({ cookies }))).toMatchObject({
      ok: true,
      deviceId: legacyId,
    })
  })
})

describe('resolveSignDeviceSource：原生载体（miniapp / mobile-app）', () => {
  it('已登录 + 有效 AT 绑定（auth.subject.deviceId === header）→ header 来源', () => {
    expect(resolveSignDeviceSource(nativeRequest({}))).toMatchObject({
      ok: true,
      deviceId: VALID_DEVICE,
      source: 'header',
    })
  })

  it('匿名 native（无 AT）+ header → 拒绝，不做匿名 header-only 放行', () => {
    expect(resolveSignDeviceSource(nativeRequest({ user: null, subject: null }))).toMatchObject({
      ok: false,
      reason: 'native_access_token_required',
    })
  })

  it('有 AT 但 header 缺省 → native_device_id_missing', () => {
    expect(resolveSignDeviceSource(nativeRequest({ header: '' }))).toMatchObject({
      ok: false,
      reason: 'native_device_id_missing',
    })
  })

  it('header 与 AT 绑定设备不一致 → native_device_not_bound', () => {
    expect(
      resolveSignDeviceSource(
        nativeRequest({ subject: { deviceId: OTHER_DEVICE, clientType: 'miniapp' } }),
      ),
    ).toMatchObject({ ok: false, reason: 'native_device_not_bound' })
  })

  it('auth.subject 缺失（无法证明 AT ↔ header 绑定）→ native_device_not_bound', () => {
    expect(resolveSignDeviceSource(nativeRequest({ subject: null }))).toMatchObject({
      ok: false,
      reason: 'native_device_not_bound',
    })
  })

  it('native 只认 header：带别人的签名 cookie 也以 header 为准（cookie 不参与）', () => {
    expect(
      resolveSignDeviceSource(
        nativeRequest({ cookies: { [WalnutAdminConstCookieKeys.DEVICE_ID]: OTHER_DEVICE } }),
      ),
    ).toMatchObject({ ok: true, deviceId: VALID_DEVICE, source: 'header' })
  })

  it('native 缺 header 但带签名 cookie → 仍拒绝（cookie 不回落）', () => {
    expect(
      resolveSignDeviceSource(
        nativeRequest({
          header: '',
          cookies: { [WalnutAdminConstCookieKeys.DEVICE_ID]: VALID_DEVICE },
        }),
      ),
    ).toMatchObject({ ok: false, reason: 'native_device_id_missing' })
  })

  it('validateDeviceId:true 时畸形 header → native_device_id_missing', () => {
    expect(
      resolveSignDeviceSource(
        nativeRequest({
          header: 'bad-device',
          subject: { deviceId: 'bad-device', clientType: 'miniapp' },
        }),
        {
          validateDeviceId: true,
        },
      ),
    ).toMatchObject({ ok: false, reason: 'native_device_id_missing' })
  })

  it('声明 native 但未认证（即使带 cookie）→ 拒绝', () => {
    expect(
      resolveSignDeviceSource({
        headers: { 'x-device-id': VALID_DEVICE },
        signedCookies: COOKIE,
        user: null,
        auth: {
          declaration: {
            clientType: 'mobile-app',
            valid: true,
          },
          subject: null,
        },
      }),
    ).toMatchObject({ ok: false, reason: 'native_access_token_required' })
  })
})

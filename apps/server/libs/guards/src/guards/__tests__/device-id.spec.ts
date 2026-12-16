import type { IWalnutAdminClientType } from '@walnut/contract'
import type { IGuardDeviceIdRequest, IGuardDeviceIdResolutionOptions } from '../device-id'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { ClientType, WalnutAdminConstAuthHeaderKeys } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { resolveGuardDeviceId, resolveGuardDeviceIdWithSource } from '../device-id'

/**
 * Guard 侧统一设备解析（CAP / Lock 共用）：
 * - 浏览器 / 桌面壳只接受签名 cookie；header 仅服务端权威通道允许（AT ct 原生 /
 *   预认证端点 `@NativePreAuth` + verified device）；自报 clientType 不参与；
 * - `request.auth` 缺失 fail-closed；设备值必须是 `d1_` + 32 hex。
 */

const COOKIE_DEVICE = `d1_${'c'.repeat(32)}`
const HEADER_DEVICE = `d1_${'b'.repeat(32)}`
const INVALID_DEVICE = 'not-a-valid-device-id'

function request(options: {
  cookie?: unknown
  header?: unknown
  user?: IGuardDeviceIdRequest['user']
  auth?: IGuardDeviceIdRequest['auth']
  declaration?: { clientType?: IWalnutAdminClientType | null; valid?: boolean }
}): IGuardDeviceIdRequest {
  const auth =
    options.auth !== undefined
      ? options.auth
      : options.declaration === undefined
        ? undefined
        : { declaration: options.declaration }

  return {
    signedCookies:
      options.cookie === undefined
        ? {}
        : { [WalnutAdminConstCookieKeys.DEVICE_ID]: options.cookie },
    headers:
      options.header === undefined
        ? {}
        : { [WalnutAdminConstAuthHeaderKeys.DEVICE_ID]: options.header },
    user: options.user,
    ...(auth === undefined ? {} : { auth }),
  }
}

function resolvedAuthDevice(verified = true, source: 'cookie' | 'header' = 'header') {
  return {
    device: {
      deviceId: HEADER_DEVICE,
      source,
      verified,
    },
  }
}

describe('resolveGuardDeviceId（浏览器 / 桌面壳只认签名 cookie）', () => {
  it.each([ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP] as const)(
    '已登录 %s：签名 cookie 解析为 cookie 源（cookie 优先于 header）',
    (clientType) => {
      expect(
        resolveGuardDeviceIdWithSource(
          request({
            cookie: COOKIE_DEVICE,
            header: HEADER_DEVICE,
            user: { ct: clientType },
            auth: resolvedAuthDevice(),
          }),
        ),
      ).toEqual({ deviceId: COOKIE_DEVICE, source: 'cookie' })
    },
  )

  it('浏览器仅带裸 x-device-id header（无 cookie）→ 忽略 header', () => {
    expect(
      resolveGuardDeviceIdWithSource(
        request({
          header: HEADER_DEVICE,
          user: { ct: ClientType.ADMIN_WEB },
          auth: resolvedAuthDevice(),
        }),
      ),
    ).toBeUndefined()
    expect(resolveGuardDeviceId(request({ header: HEADER_DEVICE }))).toBeUndefined()
  })

  it('匿名且未声明端（缺省 admin-web）→ 裸 header 忽略', () => {
    expect(resolveGuardDeviceIdWithSource(request({ header: HEADER_DEVICE }))).toBeUndefined()
    expect(
      resolveGuardDeviceIdWithSource(
        request({ header: HEADER_DEVICE, declaration: { clientType: null, valid: true } }),
      ),
    ).toBeUndefined()
  })

  it('浏览器签名错 cookie（false）+ 裸 header → 仍忽略 header，归一为 undefined', () => {
    expect(
      resolveGuardDeviceIdWithSource(
        request({
          cookie: false,
          header: HEADER_DEVICE,
          user: { ct: ClientType.ADMIN_WEB },
          auth: resolvedAuthDevice(),
        }),
      ),
    ).toBeUndefined()
  })
})

describe('resolveGuardDeviceId（原生端 header 仅服务端权威通道允许）', () => {
  it.each([ClientType.MINIAPP, ClientType.MOBILE_APP] as const)(
    '已登录 %s：AT ct 权威 + auth 上下文存在 → 无 cookie 时回落 header 并保留 header 源',
    (clientType) => {
      expect(
        resolveGuardDeviceIdWithSource(
          request({
            header: HEADER_DEVICE,
            user: { ct: clientType },
            auth: resolvedAuthDevice(),
          }),
        ),
      ).toEqual({ deviceId: HEADER_DEVICE, source: 'header' })
    },
  )

  it('已登录原生端：签名 cookie 仍优先于 header', () => {
    expect(
      resolveGuardDeviceIdWithSource(
        request({
          cookie: COOKIE_DEVICE,
          header: HEADER_DEVICE,
          user: { ct: ClientType.MINIAPP },
          auth: resolvedAuthDevice(),
        }),
      ),
    ).toEqual({ deviceId: COOKIE_DEVICE, source: 'cookie' })
  })

  it('已登录原生端：签名错 cookie（false）归一后回落 header', () => {
    expect(
      resolveGuardDeviceIdWithSource(
        request({
          cookie: false,
          header: HEADER_DEVICE,
          user: { ct: ClientType.MOBILE_APP },
          auth: resolvedAuthDevice(),
        }),
      ),
    ).toEqual({ deviceId: HEADER_DEVICE, source: 'header' })
  })

  it('已登录原生端但 request.auth 缺失 → raw header fail-closed', () => {
    expect(
      resolveGuardDeviceIdWithSource(
        request({ header: HEADER_DEVICE, user: { ct: ClientType.MINIAPP } }),
      ),
    ).toBeUndefined()
  })

  it('已登录浏览器 AT 不能用自报声明降档成原生通道', () => {
    const req = request({
      header: HEADER_DEVICE,
      user: { ct: ClientType.ADMIN_WEB },
      declaration: { clientType: ClientType.MINIAPP, valid: true },
      auth: {
        ...resolvedAuthDevice(),
        declaration: { clientType: ClientType.MINIAPP, valid: true },
      },
    })
    req.headers = { ...req.headers, 'x-client-type': ClientType.MINIAPP }

    expect(resolveGuardDeviceIdWithSource(req)).toBeUndefined()
  })

  it('未登录：自报声明端为原生不再放行 header（header / body / query 一律不参与通道判定）', () => {
    expect(
      resolveGuardDeviceIdWithSource(
        request({
          header: HEADER_DEVICE,
          declaration: { clientType: ClientType.MINIAPP, valid: true },
        }),
      ),
    ).toBeUndefined()
    expect(
      resolveGuardDeviceIdWithSource({
        signedCookies: {},
        headers: {
          [WalnutAdminConstAuthHeaderKeys.DEVICE_ID]: HEADER_DEVICE,
          [WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE]: ClientType.MINIAPP,
        },
        body: { clientType: ClientType.MINIAPP },
        query: { clientType: ClientType.MOBILE_APP },
        auth: { declaration: { clientType: ClientType.MINIAPP, valid: true } },
      }),
    ).toBeUndefined()
  })

  it('未登录：@NativePreAuth 端点元数据 + DeviceGuard verified 设备事实 → 接受 header', () => {
    expect(
      resolveGuardDeviceIdWithSource(
        request({
          header: HEADER_DEVICE,
          auth: resolvedAuthDevice(true, 'header'),
        }),
        { nativePreAuthEndpoint: true } satisfies IGuardDeviceIdResolutionOptions,
      ),
    ).toEqual({ deviceId: HEADER_DEVICE, source: 'header' })
  })

  it('未登录：缺少端点事实 / 设备未验证 / 来源不是 header / auth 缺失 → header 忽略', () => {
    for (const [req, opts] of [
      [request({ header: HEADER_DEVICE, auth: resolvedAuthDevice() }), {}],
      [
        request({ header: HEADER_DEVICE, auth: resolvedAuthDevice() }),
        { nativePreAuthEndpoint: false },
      ],
      [
        request({ header: HEADER_DEVICE, auth: resolvedAuthDevice(false, 'header') }),
        { nativePreAuthEndpoint: true },
      ],
      [
        request({ header: HEADER_DEVICE, auth: resolvedAuthDevice(true, 'cookie') }),
        { nativePreAuthEndpoint: true },
      ],
      [request({ header: HEADER_DEVICE }), { nativePreAuthEndpoint: true }],
    ] as const) {
      expect(resolveGuardDeviceIdWithSource(req, opts)).toBeUndefined()
    }
  })

  it('非法声明 / 非法设备形态一律忽略（cookie 与 header 都必须是 d1_ + 32 hex）', () => {
    expect(
      resolveGuardDeviceIdWithSource(
        request({
          header: HEADER_DEVICE,
          auth: { declaration: { clientType: ClientType.MINIAPP, valid: false } },
        }),
        { nativePreAuthEndpoint: true },
      ),
    ).toBeUndefined()
    expect(
      resolveGuardDeviceIdWithSource(
        request({ cookie: INVALID_DEVICE, user: { ct: ClientType.ADMIN_WEB } }),
      ),
    ).toBeUndefined()
    expect(
      resolveGuardDeviceIdWithSource(
        request({
          header: INVALID_DEVICE,
          user: { ct: ClientType.MINIAPP },
          auth: resolvedAuthDevice(),
        }),
      ),
    ).toBeUndefined()
  })

  it('畸形 header（空串 / 数组首项为空）→ undefined', () => {
    expect(
      resolveGuardDeviceIdWithSource(
        request({
          header: '',
          auth: resolvedAuthDevice(true, 'header'),
        }),
        { nativePreAuthEndpoint: true },
      ),
    ).toBeUndefined()
    expect(
      resolveGuardDeviceIdWithSource(
        {
          signedCookies: {},
          headers: { [WalnutAdminConstAuthHeaderKeys.DEVICE_ID]: [''] },
          auth: resolvedAuthDevice(true, 'header'),
        },
        { nativePreAuthEndpoint: true },
      ),
    ).toBeUndefined()
  })
})

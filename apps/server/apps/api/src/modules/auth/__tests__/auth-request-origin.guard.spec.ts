import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { describe, expect, it } from 'vitest'
import { AuthRequestOriginGuard, isAllowedAuthRequestOrigin } from '../auth-request-origin.guard'

/**
 * refresh / signout 的 CSRF 第二道闸（cookie 第一道是 SameSite=Lax）。
 * 判据：Origin 优先、Referer 回落；两者都缺失放行（CLI / 原生）；
 * 同源或白名单放行；`Origin: null` / 非法 URL 拒绝。
 * 原生豁免只认服务端核实的 `verifiedNative` 事实，不认 `x-client-type` 自报头。
 */

const ALLOW_ORIGINS = ['https://www.walnut-admin.com', 'https://127.0.0.1:3100']

describe('isAllowedAuthRequestOrigin', () => {
  it('无 Origin / Referer（CLI / 原生）→ 放行', () => {
    expect(isAllowedAuthRequestOrigin({ protocol: 'https', host: 'api.example.com' })).toBe(true)
  })

  it('服务端核实的原生会话（verifiedNative=true）带 servicewechat Referer → 放行（无 cookie jar）', () => {
    for (const clientType of ['miniapp', 'mobile-app']) {
      expect(
        isAllowedAuthRequestOrigin({
          verifiedNative: true,
          referer: 'https://servicewechat.com/wx9028775f9f42e6aa/devtools/page-frame.html',
          protocol: 'https',
          host: 'api.example.com',
        }),
        clientType,
      ).toBe(true)
    }
  })

  it('仅自报 clientType（verifiedNative=false/缺失）带 servicewechat Referer → 拒绝', () => {
    for (const clientType of ['miniapp', 'mobile-app', 'admin-web']) {
      expect(
        isAllowedAuthRequestOrigin({
          // 自报字段被保留但不再参与放行判定；未核实事实一律走跨站校验
          clientType,
          verifiedNative: false,
          referer: 'https://servicewechat.com/wx9028775f9f42e6aa/page-frame.html',
          protocol: 'https',
          host: 'api.example.com',
          allowOrigins: ALLOW_ORIGINS,
        }),
        clientType,
      ).toBe(false)
    }
  })

  it('浏览器端（admin-web）带跨站 Referer 仍拒绝', () => {
    expect(
      isAllowedAuthRequestOrigin({
        verifiedNative: false,
        referer: 'https://servicewechat.com/wx9028775f9f42e6aa/page-frame.html',
        protocol: 'https',
        host: 'api.example.com',
        allowOrigins: ALLOW_ORIGINS,
      }),
    ).toBe(false)
  })

  it('同源 Origin 与请求 Host → 放行', () => {
    expect(
      isAllowedAuthRequestOrigin({
        origin: 'http://127.0.0.1:49152',
        protocol: 'http',
        host: '127.0.0.1:49152',
      }),
    ).toBe(true)
  })

  it('白名单 Origin 命中 → 放行（反代后 Host 变了也能过）', () => {
    expect(
      isAllowedAuthRequestOrigin({
        origin: 'https://www.walnut-admin.com',
        protocol: 'http',
        host: 'backend:3000',
        allowOrigins: ALLOW_ORIGINS,
      }),
    ).toBe(true)
  })

  it('跨站 Origin → 拒绝', () => {
    expect(
      isAllowedAuthRequestOrigin({
        origin: 'https://evil.example.com',
        protocol: 'https',
        host: 'www.walnut-admin.com',
        allowOrigins: ALLOW_ORIGINS,
      }),
    ).toBe(false)
  })

  it('缺失 Origin 时用 Referer 的 origin 判定', () => {
    expect(
      isAllowedAuthRequestOrigin({
        referer: 'https://www.walnut-admin.com/auth/signin?x=1',
        allowOrigins: ALLOW_ORIGINS,
      }),
    ).toBe(true)

    expect(
      isAllowedAuthRequestOrigin({
        referer: 'https://evil.example.com/attack.html',
        allowOrigins: ALLOW_ORIGINS,
      }),
    ).toBe(false)
  })

  it('伪造 Origin（null / 非法 URL / 非 http(s)）→ 拒绝（头存在但不可信）', () => {
    for (const origin of ['null', 'not a url', 'file:///etc/passwd', 'ftp://example.com']) {
      expect(
        isAllowedAuthRequestOrigin({
          origin,
          protocol: 'https',
          host: 'www.walnut-admin.com',
          allowOrigins: ALLOW_ORIGINS,
        }),
        origin,
      ).toBe(false)
    }
  })

  it('同源比较忽略默认端口写法（URL.origin 归一化）', () => {
    expect(
      isAllowedAuthRequestOrigin({
        origin: 'https://www.walnut-admin.com:443',
        protocol: 'https',
        host: 'www.walnut-admin.com',
      }),
    ).toBe(true)
  })

  it('desktop loopback 信任信号：Origin 是 loopback 且信号值相等 → 放行', () => {
    // 反代把 Host/XFP 改写成上游后，服务端看到的正是这组头
    expect(
      isAllowedAuthRequestOrigin({
        origin: 'http://127.0.0.1:54321',
        protocol: 'https',
        host: 'www.walnut-admin.com',
        loopbackOrigin: 'http://127.0.0.1:54321',
      }),
    ).toBe(true)
    expect(
      isAllowedAuthRequestOrigin({
        referer: 'http://localhost:54321/auth/signin',
        protocol: 'https',
        host: 'www.walnut-admin.com',
        loopbackOrigin: 'http://localhost:54321',
      }),
    ).toBe(true)
  })

  it('desktop loopback 信任信号：无信号 / 信号不匹配 / 非 loopback Origin → 拒绝', () => {
    const base = {
      protocol: 'https',
      host: 'www.walnut-admin.com',
      allowOrigins: ALLOW_ORIGINS,
    }

    // 没有信号：保持原判据（跨站拒绝）
    expect(isAllowedAuthRequestOrigin({ ...base, origin: 'http://127.0.0.1:54321' })).toBe(false)

    // 信号值与 Origin 不同（含「另一台 loopback 篡改信号」）
    expect(
      isAllowedAuthRequestOrigin({
        ...base,
        origin: 'http://127.0.0.1:54321',
        loopbackOrigin: 'http://127.0.0.1:9999',
      }),
    ).toBe(false)

    // 远端 Origin 不能借 loopback 信号洗白
    expect(
      isAllowedAuthRequestOrigin({
        ...base,
        origin: 'https://evil.example.com',
        loopbackOrigin: 'https://evil.example.com',
      }),
    ).toBe(false)
  })
})

describe('authRequestOriginGuard', () => {
  const VERIFIED_DEVICE_ID = `d1_${'c'.repeat(32)}`

  function createGuard(
    allowOrigin: string | string[] | undefined,
    resolver?: {
      getRefreshSessionOwner: (jti: string) => Promise<{
        deviceId: string
        clientType: string
      }>
      getRefreshSessionOwnerIncludingRevoked?: (jti: string) => Promise<
        | {
            deviceId: string
            clientType: string
          }
        | undefined
      >
    },
  ) {
    return new AuthRequestOriginGuard(
      {
        get: (key: string) => (key === 'middleware.cors.allowOrigin' ? allowOrigin : undefined),
      } as never,
      resolver as never,
    )
  }

  function contextOf(request: {
    origin?: string
    referer?: string
    host?: string
    protocol?: string
    clientType?: string
    loopbackOrigin?: string
    deviceId?: string
    refreshToken?: string
    bodyRefreshToken?: string
  }) {
    return {
      switchToHttp: () => ({
        getRequest: () => ({
          headers: {
            ...(request.origin === undefined ? {} : { origin: request.origin }),
            ...(request.referer === undefined ? {} : { referer: request.referer }),
            ...(request.host === undefined ? {} : { host: request.host }),
            ...(request.clientType === undefined ? {} : { 'x-client-type': request.clientType }),
            ...(request.deviceId === undefined ? {} : { 'x-device-id': request.deviceId }),
            ...(request.refreshToken === undefined
              ? {}
              : { 'x-refresh-token': request.refreshToken }),
            ...(request.loopbackOrigin === undefined
              ? {}
              : { 'x-walnut-loopback-origin': request.loopbackOrigin }),
          },
          protocol: request.protocol,
          ...(request.bodyRefreshToken === undefined
            ? {}
            : { body: { refreshToken: request.bodyRefreshToken } }),
        }),
      }),
    } as never
  }

  it('白名单内 → 放行', async () => {
    const guard = createGuard(ALLOW_ORIGINS)

    await expect(
      guard.canActivate(
        contextOf({ origin: 'https://www.walnut-admin.com', protocol: 'http', host: 'backend' }),
      ),
    ).resolves.toBe(true)
  })

  it('跨站 Origin → 40000（受控 BadRequest，不是 500）', async () => {
    const guard = createGuard(ALLOW_ORIGINS)

    await expect(
      guard.canActivate(
        contextOf({
          origin: 'https://evil.example.com',
          protocol: 'https',
          host: 'www.walnut-admin.com',
        }),
      ),
    ).rejects.toThrow(WalnutAdminExceptionBadRequest)
  })

  it('无 Origin 的 CLI 请求 → 放行', async () => {
    const guard = createGuard(ALLOW_ORIGINS)

    await expect(guard.canActivate(contextOf({}))).resolves.toBe(true)
  })

  it('服务端核实原生会话（RT 行 miniapp + 设备匹配）带 servicewechat Referer → 放行', async () => {
    const guard = createGuard(ALLOW_ORIGINS, {
      getRefreshSessionOwner: async (jti) => {
        expect(jti).toBe('native-rt-jti')
        return { deviceId: VERIFIED_DEVICE_ID, clientType: 'miniapp' }
      },
    })

    await expect(
      guard.canActivate(
        contextOf({
          deviceId: VERIFIED_DEVICE_ID,
          refreshToken: 'native-rt-jti',
          referer: 'https://servicewechat.com/wx9028775f9f42e6aa/devtools/page-frame.html',
          host: 'api.example.com',
          protocol: 'https',
        }),
      ),
    ).resolves.toBe(true)
  })

  it('伪造 x-client-type: miniapp 但 RT 行为 admin-web → 跨站 Referer 40000', async () => {
    const guard = createGuard(ALLOW_ORIGINS, {
      getRefreshSessionOwner: async () => ({
        deviceId: VERIFIED_DEVICE_ID,
        clientType: 'admin-web',
      }),
    })

    await expect(
      guard.canActivate(
        contextOf({
          clientType: 'miniapp',
          deviceId: VERIFIED_DEVICE_ID,
          refreshToken: 'browser-rt-jti',
          referer: 'https://servicewechat.com/wx9028775f9f42e6aa/page-frame.html',
          host: 'api.example.com',
          protocol: 'https',
        }),
      ),
    ).rejects.toThrow(WalnutAdminExceptionBadRequest)
  })

  it('查询失败 / 缺失 RT → 不豁免，跨站仍 40000', async () => {
    const guard = createGuard(ALLOW_ORIGINS, {
      getRefreshSessionOwner: async () => {
        throw new Error('not found')
      },
    })

    await expect(
      guard.canActivate(
        contextOf({
          clientType: 'miniapp',
          deviceId: VERIFIED_DEVICE_ID,
          refreshToken: 'missing-rt-jti',
          host: 'api.example.com',
          protocol: 'https',
          origin: 'https://evil.example.com',
        }),
      ),
    ).rejects.toThrow(WalnutAdminExceptionBadRequest)
  })

  it('带 loopback 信任信号的桌面请求 → 放行（守卫读取该头）', async () => {
    const guard = createGuard(ALLOW_ORIGINS)

    await expect(
      guard.canActivate(
        contextOf({
          origin: 'http://127.0.0.1:54321',
          host: 'www.walnut-admin.com',
          protocol: 'https',
          loopbackOrigin: 'http://127.0.0.1:54321',
        }),
      ),
    ).resolves.toBe(true)
  })

  it('配置缺失（undefined）但同源 → 仍放行', async () => {
    const guard = createGuard(undefined)

    await expect(
      guard.canActivate(
        contextOf({
          origin: 'https://www.walnut-admin.com',
          protocol: 'https',
          host: 'www.walnut-admin.com',
        }),
      ),
    ).resolves.toBe(true)
  })

  it('已撤销原生 RT（x-refresh-token 头）+ 合法 x-device-id + miniapp 行 + servicewechat Referer → 放行（后续 refresh guard 回 40102+meta）', async () => {
    const guard = createGuard(ALLOW_ORIGINS, {
      getRefreshSessionOwner: async () => {
        throw new Error('revoked')
      },
      getRefreshSessionOwnerIncludingRevoked: async () => ({
        deviceId: VERIFIED_DEVICE_ID,
        clientType: 'miniapp',
      }),
    })

    await expect(
      guard.canActivate(
        contextOf({
          deviceId: VERIFIED_DEVICE_ID,
          refreshToken: 'revoked-rt-jti',
          referer: 'https://servicewechat.com/wx9028775f9f42e6aa/devtools/page-frame.html',
          origin: 'https://servicewechat.com',
          host: 'api.example.com',
          protocol: 'https',
        }),
      ),
    ).resolves.toBe(true)
  })

  it('已撤销原生 RT（body RT）+ mobile-app 行 + servicewechat Referer → 放行（移动端回归）', async () => {
    const guard = createGuard(ALLOW_ORIGINS, {
      getRefreshSessionOwner: async () => {
        throw new Error('revoked')
      },
      getRefreshSessionOwnerIncludingRevoked: async () => ({
        deviceId: VERIFIED_DEVICE_ID,
        clientType: 'mobile-app',
      }),
    })

    await expect(
      guard.canActivate(
        contextOf({
          deviceId: VERIFIED_DEVICE_ID,
          bodyRefreshToken: 'revoked-mobile-rt-jti',
          referer: 'https://servicewechat.com/wx9028775f9f42e6aa/devtools/page-frame.html',
          host: 'api.example.com',
          protocol: 'https',
        }),
      ),
    ).resolves.toBe(true)
  })

  it('已撤销原生 RT：缺 header/body RT（仅 cookie 场景）→ 跨站仍 40000', async () => {
    const guard = createGuard(ALLOW_ORIGINS, {
      getRefreshSessionOwner: async () => {
        throw new Error('revoked')
      },
      getRefreshSessionOwnerIncludingRevoked: async () => ({
        deviceId: VERIFIED_DEVICE_ID,
        clientType: 'miniapp',
      }),
    })

    await expect(
      guard.canActivate(
        contextOf({
          deviceId: VERIFIED_DEVICE_ID,
          referer: 'https://servicewechat.com/wx9028775f9f42e6aa/page-frame.html',
          host: 'api.example.com',
          protocol: 'https',
        }),
      ),
    ).rejects.toThrow(WalnutAdminExceptionBadRequest)
  })

  it('已撤销原生 RT：缺 / 错 x-device-id → 40000', async () => {
    const guard = createGuard(ALLOW_ORIGINS, {
      getRefreshSessionOwner: async () => {
        throw new Error('revoked')
      },
      getRefreshSessionOwnerIncludingRevoked: async () => ({
        deviceId: VERIFIED_DEVICE_ID,
        clientType: 'miniapp',
      }),
    })
    const base = {
      refreshToken: 'revoked-rt-jti',
      referer: 'https://servicewechat.com/wx9028775f9f42e6aa/page-frame.html',
      host: 'api.example.com',
      protocol: 'https',
    }

    await expect(guard.canActivate(contextOf(base))).rejects.toThrow(WalnutAdminExceptionBadRequest)
    await expect(
      guard.canActivate(contextOf({ ...base, deviceId: `d1_${'d'.repeat(32)}` })),
    ).rejects.toThrow(WalnutAdminExceptionBadRequest)
  })

  it('已撤销原生 RT：RT 行 clientType 为 admin-web / RT 行不存在 → 40000', async () => {
    const webGuard = createGuard(ALLOW_ORIGINS, {
      getRefreshSessionOwner: async () => {
        throw new Error('revoked')
      },
      getRefreshSessionOwnerIncludingRevoked: async () => ({
        deviceId: VERIFIED_DEVICE_ID,
        clientType: 'admin-web',
      }),
    })
    const context = contextOf({
      deviceId: VERIFIED_DEVICE_ID,
      refreshToken: 'revoked-rt-jti',
      referer: 'https://servicewechat.com/wx9028775f9f42e6aa/page-frame.html',
      host: 'api.example.com',
      protocol: 'https',
    })
    await expect(webGuard.canActivate(context)).rejects.toThrow(WalnutAdminExceptionBadRequest)

    const unknownGuard = createGuard(ALLOW_ORIGINS, {
      getRefreshSessionOwner: async () => {
        throw new Error('not found')
      },
      getRefreshSessionOwnerIncludingRevoked: async () => undefined,
    })
    await expect(unknownGuard.canActivate(context)).rejects.toThrow(WalnutAdminExceptionBadRequest)
  })
})

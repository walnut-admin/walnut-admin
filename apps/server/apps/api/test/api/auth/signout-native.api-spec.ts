import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import { AuthRefreshSharedService } from '@walnut-server/auth'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { ClientType } from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, WalnutApiClient } from '../helpers/api-client'
import { cleanupRootUserFixture, registerRootUserFixture } from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'
import { signCookieValue } from '../helpers/signed-cookie'

/**
 * K3/M0b · 无 cookie 原生登出（真实 HTTP 全链）：`POST /auth/signout` 只带 RT + 声明 +
 * `x-device-id`，无 cookie / CAP token → 200 且 RT 行 revoked（CAP 跳过来自静态
 * override，不是 DeviceFree 被当成已验证）；两个原生载体同权。
 * K6 起义务决策只有 policy 一种形态，无需显式打开模式开关。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-kernel-refactor-plan.md K3
 */

describe('无 cookie signout（policy 唯一形态）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let fixture: WalnutRootUserFixture | null = null

  const seed8 = randomUUID().slice(0, 8)
  const createdJtis: string[] = []
  let deviceId = ''
  /** browser 用例共用同一条 admin-web 活跃 RT 行（同设备重复造行会触发 40109） */
  let browserJti: string | null = null

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    fixture = await registerRootUserFixture(app, api.pgDataSource, `signout-native-${seed8}`)
    deviceId = api.deviceId
  })

  afterAll(async () => {
    if (fixture !== null) {
      await api.pgDataSource.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [
        fixture.userId,
      ])
      await cleanupRootUserFixture(api.pgDataSource, fixture)
    }

    await app.close()
  })

  /** 造一条 RT 行（等价于对应端登录的存储形态），返回 jti */
  async function createNativeRtRow(clientType: string): Promise<string> {
    const refreshShared = app.get(AuthRefreshSharedService)
    const sid = randomUUID().replaceAll('-', '')
    const jti = await refreshShared.generateRefreshToken(
      fixture!.userId,
      deviceId,
      sid,
      undefined,
      { clientType: clientType as never, realm: 'admin' },
    )
    createdJtis.push(jti)
    return jti
  }

  async function browserAdminRtRow(): Promise<string> {
    if (browserJti === null) {
      browserJti = await createNativeRtRow(ClientType.ADMIN_WEB)
    }
    return browserJti
  }

  /** 临时把浏览器 RT_JTI 签名 cookie 放进 jar（模拟浏览器 cookie 通道） */
  async function withBrowserRtCookie<T>(jti: string, fn: () => Promise<T>): Promise<T> {
    const secret = app.get(ConfigService).get<string>('app.cookie.secret')!
    const previous = api.getCookie(WalnutAdminConstCookieKeys.RT_JTI)
    api.setCookie(WalnutAdminConstCookieKeys.RT_JTI, signCookieValue(secret, jti))
    try {
      return await fn()
    } finally {
      if (previous === undefined) {
        api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
      } else {
        api.setCookie(WalnutAdminConstCookieKeys.RT_JTI, previous)
      }
    }
  }

  async function revokedOf(jti: string): Promise<boolean> {
    const rows: Array<{ revoked: boolean }> = await api.pgDataSource.query(
      'SELECT revoked FROM auth_refresh_token WHERE jti = $1',
      [jti],
    )
    expect(rows).toHaveLength(1)
    return rows[0]!.revoked
  }

  /** 去掉所有 cookie 再发请求（无 cookie 原生客户端形态） */
  async function withoutCookies<T>(fn: () => Promise<T>): Promise<T> {
    const snapshot = {
      [WalnutAdminConstCookieKeys.RT_JTI]: api.getCookie(WalnutAdminConstCookieKeys.RT_JTI),
      [WalnutAdminConstCookieKeys.CAPJS_TOKEN]: api.getCookie(
        WalnutAdminConstCookieKeys.CAPJS_TOKEN,
      ),
      [WalnutAdminConstCookieKeys.DEVICE_ID]: api.getCookie(WalnutAdminConstCookieKeys.DEVICE_ID),
      [WalnutAdminConstCookieKeys.SIGN_TICKET]: api.getCookie(
        WalnutAdminConstCookieKeys.SIGN_TICKET,
      ),
    }

    for (const key of Object.keys(snapshot)) {
      api.dropCookie(key)
    }

    try {
      return await fn()
    } finally {
      for (const [key, value] of Object.entries(snapshot)) {
        if (value !== undefined) {
          api.setCookie(key, value)
        }
      }
    }
  }

  it('miniapp 声明 + RT header + x-device-id，无 cookie / CAP token → 200 且 RT 行 revoked', async () => {
    const jti = await createNativeRtRow(ClientType.MINIAPP)
    expect(await revokedOf(jti)).toBe(false)

    const response = await withoutCookies(async () =>
      api.unsigned('POST', api.apiPath('/auth/signout'), undefined, {
        'x-client-type': ClientType.MINIAPP,
        'x-device-id': deviceId,
        'x-refresh-token': jti,
      }),
    )

    expect(bodyOf(response).code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(await revokedOf(jti)).toBe(true)
  })

  it('mobile-app 声明 + RT header + x-device-id，无 cookie / CAP token → 200 且 RT 行 revoked', async () => {
    const jti = await createNativeRtRow(ClientType.MOBILE_APP)
    expect(await revokedOf(jti)).toBe(false)

    const response = await withoutCookies(async () =>
      api.unsigned('POST', api.apiPath('/auth/signout'), undefined, {
        'x-client-type': ClientType.MOBILE_APP,
        'x-device-id': deviceId,
        'x-refresh-token': jti,
      }),
    )

    expect(bodyOf(response).code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(await revokedOf(jti)).toBe(true)
  })

  it('miniapp verified body RT + x-device-id（无 x-client-type / 无 cookie / CAP）→ 仍 200', async () => {
    const jti = await createNativeRtRow(ClientType.MINIAPP)
    expect(await revokedOf(jti)).toBe(false)

    const response = await withoutCookies(async () =>
      api.unsigned(
        'POST',
        api.apiPath('/auth/signout'),
        { refreshToken: jti },
        { 'x-device-id': deviceId },
      ),
    )

    expect(bodyOf(response).code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(await revokedOf(jti)).toBe(true)
  })

  it('browser admin-web RT cookie + 伪造 x-client-type: miniapp + 跨站 Origin + 有效 CAP → 40000（Origin 不豁免）', async () => {
    const jti = await browserAdminRtRow()

    await withBrowserRtCookie(jti, async () => {
      const response = await api.unsigned('POST', api.apiPath('/auth/signout'), undefined, {
        'x-client-type': ClientType.MINIAPP,
        origin: 'https://evil.example.com',
      })

      expect(bodyOf(response).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
      expect(await revokedOf(jti)).toBe(false)
    })
  })

  it('browser admin-web RT cookie + 伪造 x-client-type: miniapp + 无 CAP token → 仍被 CAP 拦（不跳过）', async () => {
    const jti = await browserAdminRtRow()

    await withBrowserRtCookie(jti, async () => {
      const cap = api.getCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN)
      api.dropCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN)
      try {
        const response = await api.unsigned('POST', api.apiPath('/auth/signout'), undefined, {
          'x-client-type': ClientType.MINIAPP,
        })

        expect([
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
        ]).toContain(bodyOf(response).code)
        expect(await revokedOf(jti)).toBe(false)
      } finally {
        if (cap !== undefined) {
          api.setCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN, cap)
        }
      }
    })
  })
})

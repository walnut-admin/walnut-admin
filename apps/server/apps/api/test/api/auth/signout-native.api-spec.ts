import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import * as process from 'node:process'
import { AuthRefreshSharedService } from '@walnut-server/auth'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { ClientType } from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, WalnutApiClient } from '../helpers/api-client'
import { cleanupRootUserFixture, registerRootUserFixture } from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * K3/M0b · 无 cookie 原生登出（真实 HTTP 全链）：`POST /auth/signout` 只带 RT + 声明 +
 * `x-device-id`，无 cookie / CAP token → 200 且 RT 行 revoked（CAP 跳过来自静态
 * override，不是 DeviceFree 被当成已验证）；miniapp 与 admin-mobile 同权。
 * 本 spec 显式打开 `AUTH_ADMISSION_OBLIGATIONS=policy`（K3 默认 legacy）。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-kernel-refactor-plan.md K3
 */

describe('K3 无 cookie signout（AUTH_ADMISSION_OBLIGATIONS=policy）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let fixture: WalnutRootUserFixture | null = null
  const previousObligations = process.env.AUTH_ADMISSION_OBLIGATIONS

  const seed8 = randomUUID().slice(0, 8)
  const createdJtis: string[] = []
  let deviceId = ''

  beforeAll(async () => {
    // ConfigModule 的 auth 命名空间是惰性求值（registerAs 工厂），这里写入对本次 app 生效
    process.env.AUTH_ADMISSION_OBLIGATIONS = 'policy'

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

    if (previousObligations === undefined) {
      delete process.env.AUTH_ADMISSION_OBLIGATIONS
    } else {
      process.env.AUTH_ADMISSION_OBLIGATIONS = previousObligations
    }
  })

  /** 造一条 native RT 行（等价于 app 端登录的存储形态），返回 jti */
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

  it('admin-mobile 声明 + RT header + x-device-id，无 cookie / CAP token → 200 且 RT 行 revoked（M0b）', async () => {
    const jti = await createNativeRtRow(ClientType.ADMIN_MOBILE)
    expect(await revokedOf(jti)).toBe(false)

    const response = await withoutCookies(async () =>
      api.unsigned('POST', api.apiPath('/auth/signout'), undefined, {
        'x-client-type': ClientType.ADMIN_MOBILE,
        'x-device-id': deviceId,
        'x-refresh-token': jti,
      }),
    )

    expect(bodyOf(response).code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(await revokedOf(jti)).toBe(true)
  })
})

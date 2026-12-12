import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import * as process from 'node:process'
import { LoginIntentSummaryService } from '@walnut-server/auth'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { AuthRoutes, ClientType, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, WalnutApiClient } from '../../helpers/api-client'
import { overrideAppSettings } from '../../helpers/app-settings'
import { cleanupRootUserFixture, registerRootUserFixture } from '../../helpers/auth-login'
import { performHttpOpaqueLoginWithClient } from '../../helpers/client-login'
import { createApiApp } from '../../helpers/create-api-app'

/**
 * 摘要签名私钥缺失时，设备 intent 整体按关闭处理（50301）。
 *
 * 与 `device-login.api-spec.ts` 分文件的原因：摘要私钥在 ConfigModule 初始化时从 env
 * 读取，必须在创建 app **之前**把它显式置空（空串 = 未配置，dotenv 不会覆盖）。
 * 本套用例同时证明「开关=1 但私钥缺失」仍然拒绝 —— 私钥不是可选装饰。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */
describe('device intent · 摘要私钥缺失 → 50301', () => {
  let app: NestExpressApplication
  let web: WalnutApiClient
  let confirmer: WalnutApiClient
  let fixture: WalnutRootUserFixture
  let restoreSettings: (() => Promise<void>) | null = null

  const previousSummaryKey = process.env.DESKTOP_SUMMARY_PRIVATE_KEY
  const previousAdmissionMode = process.env.AUTH_ADMISSION_MODE

  beforeAll(async () => {
    process.env.AUTH_ADMISSION_MODE = 'all'
    // 空串 = 未配置（`readOptionalString` 的口径）；dotenv 不会覆盖已存在的空值。
    process.env.DESKTOP_SUMMARY_PRIVATE_KEY = ''

    app = await createApiApp()
    web = await WalnutApiClient.create(app)
    confirmer = await WalnutApiClient.create(app)

    restoreSettings = await overrideAppSettings(app, {
      [WalnutAdminConstAppSettingKeys.APP_AUTH_DEVICE_LOGIN]: '1',
    })

    fixture = await registerRootUserFixture(
      app,
      web.pgDataSource,
      `dev-nokey-${randomUUID().slice(0, 8)}`,
    )
    const tokens = await performHttpOpaqueLoginWithClient(confirmer, app, fixture, {
      'x-client-type': ClientType.ADMIN_DESKTOP,
    })
    confirmer.setAuth(tokens)
    await confirmer.seedMfaVerifiedCache(fixture.userId)
  })

  afterAll(async () => {
    if (restoreSettings !== null) {
      await restoreSettings()
    }

    if (app !== undefined) {
      await web.cleanupWalnutCacheKeys('AUTH:INTENT')
      await web.pgDataSource.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [
        fixture.userId,
      ])
      await web.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [fixture.userId])
      await web.pgDataSource.query('DELETE FROM sys_user_device WHERE user_id = $1', [
        fixture.userId,
      ])
      await web.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await cleanupRootUserFixture(web.pgDataSource, fixture)
      await web.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
        [web.deviceId, confirmer.deviceId],
      ])
      await app.close()
    }

    if (previousSummaryKey === undefined) {
      delete process.env.DESKTOP_SUMMARY_PRIVATE_KEY
    } else {
      process.env.DESKTOP_SUMMARY_PRIVATE_KEY = previousSummaryKey
    }

    if (previousAdmissionMode === undefined) {
      delete process.env.AUTH_ADMISSION_MODE
    } else {
      process.env.AUTH_ADMISSION_MODE = previousAdmissionMode
    }
  })

  async function expectUnavailable(
    response: Awaited<ReturnType<WalnutApiClient['anon']>>,
    label: string,
  ): Promise<void> {
    const body = bodyOf(response)
    expect(body.code, `${label}: ${JSON.stringify(body)}`).toBe(
      WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN,
    )
    expect((body.data as Record<string, unknown> | undefined)?.accessToken).toBeUndefined()
  }

  it('服务层判定签名不可用，且每个 device 端点都 50301', async () => {
    expect(app.get(LoginIntentSummaryService).isSigningAvailable()).toBe(false)

    const intentId = `nokey-${randomUUID()}`
    const challenge = 'c'.repeat(43)
    const path = (suffix: string) => web.apiPath(`${AuthRoutes.DEVICE_INTENT}${suffix}`)

    await expectUnavailable(await web.anon('POST', path(''), { replace: true }), 'create')
    await expectUnavailable(
      await web.anon('POST', path('/status'), { intentId, verifier: 'v'.repeat(43) }),
      'status',
    )
    // 真实主进程形态：无 DEVICE_ID cookie、无 x-device-id。若 summary 缺
    // `@WalnutAdminGuardDeviceFree`，这里会先被 DeviceGuard 拦成 40605，掩盖 50301。
    const deviceCookie = web.getCookie(WalnutAdminConstCookieKeys.DEVICE_ID)
    web.dropCookie(WalnutAdminConstCookieKeys.DEVICE_ID)
    try {
      await expectUnavailable(
        await web.unsigned(
          'POST',
          path('/summary'),
          { intentId, challenge },
          { 'x-client-type': ClientType.ADMIN_DESKTOP },
        ),
        'summary',
      )
    } finally {
      if (deviceCookie !== undefined) {
        web.setCookie(WalnutAdminConstCookieKeys.DEVICE_ID, deviceCookie)
      }
    }
    await expectUnavailable(
      await confirmer.root(
        'POST',
        path('/detail'),
        { intentId },
        { 'x-client-type': ClientType.ADMIN_DESKTOP },
      ),
      'detail',
    )
    await expectUnavailable(
      await confirmer.root(
        'POST',
        path('/attach'),
        { intentId, challenge },
        { 'x-client-type': ClientType.ADMIN_DESKTOP },
      ),
      'attach',
    )
    await expectUnavailable(
      await confirmer.root(
        'POST',
        path('/approve'),
        {
          intentId,
          challenge,
          decision: 'approve',
          keyId: 'k'.repeat(16),
          signature: 's'.repeat(86),
          issuedAt: Date.now(),
        },
        { 'x-client-type': ClientType.ADMIN_DESKTOP },
      ),
      'approve',
    )
    await expectUnavailable(
      await confirmer.root(
        'POST',
        path('/deny'),
        {
          intentId,
          challenge,
          decision: 'deny',
          keyId: 'k'.repeat(16),
          signature: 's'.repeat(86),
          issuedAt: Date.now(),
        },
        { 'x-client-type': ClientType.ADMIN_DESKTOP },
      ),
      'deny',
    )
    await expectUnavailable(
      await web.anon('POST', path('/claim'), { intentId, verifier: 'v'.repeat(43) }),
      'claim',
    )
  })
})

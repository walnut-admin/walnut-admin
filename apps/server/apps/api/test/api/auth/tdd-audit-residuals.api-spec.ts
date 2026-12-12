import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutAuthTokens } from '../helpers/api-client'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { performHttpOpaqueLogin, registerRootUserFixture } from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * TDD 红斑（复审残留）：先写「正确模式」断言，当前代码预期失败。
 * 1. visitor 读设备/监控时不得拿到 PII（当前 `GET /system/device/:id`、monitor list 仍可能 20000 带 IP/定位/硬件）。
 * 2. desktop loopback 的 refresh/signout 必须可用（当前 Origin 守卫对 loopback + 上游 Host/https 判 40000）。
 * 3. 会话列表不得返回已过期但未被 cron 撤销的 RT 行（当前 `findActiveByUserId` 只筛 revoked=false）。
 *
 * 这三条都是「产品正确行为」而非实现细节；修复后应转绿。
 */

interface PiiShape {
  ip?: unknown
  ipHistory?: unknown
  locationInfo?: unknown
  locationHistory?: unknown
  hardwareInfo?: unknown
  device?: unknown
}

function hasDevicePii(value: unknown): boolean {
  const json = JSON.stringify(value)
  return /ipHistory|locationInfo|locationHistory|hardwareInfo/.test(json)
}

describe('TDD 红斑：授权/多端残留（正确模式）', () => {
  let app: NestExpressApplication
  let visitor: WalnutApiClient
  let visitorFixture: WalnutRootUserFixture
  let desktop: WalnutApiClient
  let desktopFixture: WalnutRootUserFixture

  const seed8 = randomUUID().slice(0, 8)
  const deviceIds: string[] = []
  const userIds: string[] = []

  function pg() {
    return visitor.pgDataSource
  }

  async function setVisitorOnly(userId: string): Promise<void> {
    const rows: Array<{ id: string }> = await pg().query(
      "SELECT id FROM sys_role WHERE role_name = 'visitor' AND realm = 'admin' LIMIT 1",
    )
    const visitorRoleId = rows[0]?.id
    if (visitorRoleId === undefined) throw new Error('seed visitor role missing')

    await pg().query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
    await pg().query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      userId,
      visitorRoleId,
    ])
    await pg().query(
      'UPDATE sys_user SET role_mode = $2, current_role_id = $3, mfa_setup = false WHERE id = $1',
      [userId, 'switchable', visitorRoleId],
    )
  }

  async function login(
    client: WalnutApiClient,
    fixture: WalnutRootUserFixture,
  ): Promise<WalnutAuthTokens> {
    const tokens = await performHttpOpaqueLogin(client, app, fixture)
    client.setAuth(tokens)
    return tokens
  }

  beforeAll(async () => {
    app = await createApiApp()

    visitor = await WalnutApiClient.create(app)
    visitorFixture = await registerRootUserFixture(
      app,
      visitor.pgDataSource,
      `tdd-visitor-${seed8}`,
    )
    deviceIds.push(visitor.deviceId)
    userIds.push(visitorFixture.userId)
    await setVisitorOnly(visitorFixture.userId)
    await login(visitor, visitorFixture)

    desktop = await WalnutApiClient.create(app)
    desktopFixture = await registerRootUserFixture(
      app,
      desktop.pgDataSource,
      `tdd-desktop-${seed8}`,
    )
    deviceIds.push(desktop.deviceId)
    userIds.push(desktopFixture.userId)
    await login(desktop, desktopFixture)
    await desktop.seedMfaVerifiedCache(desktopFixture.userId)
  })

  afterAll(async () => {
    if (app !== undefined) {
      await pg().query('DELETE FROM auth_refresh_token WHERE user_id = ANY($1::uuid[])', [userIds])
      await pg().query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [userIds])
      await pg().query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [deviceIds])
      await visitor.cleanupWalnutCacheKeys(seed8, ...deviceIds, ...userIds)
    }
    await app?.close()
  })

  it('visitor 读单台设备：40105，或响应不含 IP/定位/硬件 PII', async () => {
    const rows: Array<{ id: string }> = await pg().query(
      'SELECT id FROM sys_device WHERE device_id = $1',
      [visitor.deviceId],
    )
    const deviceId = rows[0]?.id
    if (deviceId === undefined) throw new Error('visitor device row missing')

    const res = await visitor.root('GET', visitor.apiPath(`/system/device/${deviceId}`))
    const body = bodyOf<PiiShape>(res)

    if (body.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION) {
      return
    }

    expect(
      hasDevicePii(body.data),
      'visitor 不应从 GET /system/device/:id 读到 IP/定位/硬件 PII',
    ).toBe(false)
  })

  it('visitor 读在线监控列表：40105，或响应不含设备 PII', async () => {
    const res = await visitor.root('POST', visitor.apiPath('/app/monitor/user/list'), {})
    const body = bodyOf<{ items?: unknown[] }>(res)

    if (body.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION) {
      return
    }

    expect(
      hasDevicePii(body.data),
      'visitor 不应从 POST /app/monitor/user/list 读到设备 IP/定位/硬件 PII',
    ).toBe(false)
  })

  it('desktop loopback：refresh 必须成功（当前 Origin 守卫预期 40000 红）', async () => {
    // 复刻 desktop loopback 的转发头：页面 Origin 是 loopback，Host/X-Forwarded-Proto 是上游；
    // 反代另外注入 loopback 同源信任信号（信号值必须与 Origin 相等，见 loopback.ts）。
    const res = await desktop.root('POST', desktop.apiPath('/auth/refresh'), undefined, {
      Origin: 'http://127.0.0.1:54321',
      'X-Walnut-Loopback-Origin': 'http://127.0.0.1:54321',
      'X-Forwarded-Proto': 'https',
      Host: 'www.walnut-admin.com',
    })

    expectOk(res, 'desktop loopback refresh')
  })

  it('desktop loopback：signout 必须成功（当前 Origin 守卫预期 40000 红）', async () => {
    const res = await desktop.root('POST', desktop.apiPath('/auth/signout'), undefined, {
      Origin: 'http://127.0.0.1:54321',
      'X-Walnut-Loopback-Origin': 'http://127.0.0.1:54321',
      'X-Forwarded-Proto': 'https',
      Host: 'www.walnut-admin.com',
    })

    expectOk(res, 'desktop loopback signout')
  })

  it('会话列表不得返回已过期但未撤销的 RT 行', async () => {
    // 上一条 signout 用例已撤销 desktop 的现役会话（旧 RT 行 revoked=true），
    // 这里重新登录拿一枚现役 AT；先清掉已失效的登录态，否则 anon() 会按旧
    // sessionKey 走双因子签名 → 40112。signout 已撤旧行，不触发重复登录判据。
    desktop.setAuth(null)
    await login(desktop, desktopFixture)
    // login 链会重建设备级 MFA 会话，重新种 verified 缓存（与 beforeAll 同口径）
    await desktop.seedMfaVerifiedCache(desktopFixture.userId)

    const expiredSid = randomUUID()
    const expiredJti = `expired-${randomUUID()}`

    // 复用已登记的 device（满足 fk_rt_device），用未被该用户占用的 admin-mobile 端
    // （admin realm 合法原生端）插入过期行。
    await pg().query(
      `INSERT INTO auth_refresh_token
         (jti, user_id, device_id, encrypted_token, expired_at, session_id, client_type, realm, absolute_expires_at)
       VALUES ($1, $2, $3, 'expired-encrypted', now() - interval '1 hour', $4, 'admin-mobile', 'admin', now() + interval '1 day')`,
      [expiredJti, desktopFixture.userId, desktop.deviceId, expiredSid],
    )

    try {
      const res = await desktop.root('GET', desktop.apiPath('/auth/sessions'))
      expectOk(res, 'list sessions')
      const items = bodyOf<{ items: Array<{ sid: string | null }> }>(res).data.items

      expect(
        items.some((item) => item.sid === expiredSid),
        '已过期（expired_at < now）但 revoked=false 的会话不应出现在 /auth/sessions',
      ).toBe(false)
    } finally {
      await pg().query('DELETE FROM auth_refresh_token WHERE jti = $1', [expiredJti])
    }
  })
})

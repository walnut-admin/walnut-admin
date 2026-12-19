import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../../api/helpers/auth-login'
import { createHash, randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import * as opaque from '@serenity-kit/opaque'
import { AppTechCacheDeviceService } from '@walnut-server/cache'
import {
  AuthRoutes,
  ClientType,
  SystemEndpointRoutes,
  WalnutAdminConstAppResponseCode,
  WalnutAdminConstAuthHeaderKeys,
} from '@walnut/contract'
import supertest from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, WalnutApiClient } from '../../api/helpers/api-client'
import { overrideAppSettings } from '../../api/helpers/app-settings'
import { cleanupRootUserFixture, registerRootUserFixture } from '../../api/helpers/auth-login'
import { createApiApp } from '../../api/helpers/create-api-app'
import { clearOtpSendQuota } from '../../api/helpers/otp-abuse'
import { WALNUT_TEST_USER_AGENT } from '../../api/helpers/sign-handshake'

/**
 * miniapp 客户端管道 × 后端契约（真实 HTTP / PG / Redis）。
 * 锁：device initial 的 header 通道（受控复用 / 不覆盖 / 最小体 40099）、OPAQUE finish
 * 的 RT 交付判据（浏览器不回 jti、miniapp 入口 40122）、**OTP send/verify 放行 miniapp
 * （B2：app realm 登录入口）**，以及上述端点使用的 contract header 常量。
 * Throttle：device/initial 4 次/60s —— 引导 1 次 + 3 条用例，压线不超。
 */

interface OpaqueFinishBody {
  accessToken: string
  sessionKey: string
  refreshToken?: string
  clientType?: string
}

const header = WalnutAdminConstAuthHeaderKeys

describe('miniapp 客户端管道 × 后端契约（真实 HTTP/PG/Redis）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let fixture: WalnutRootUserFixture | null = null

  const seed8 = randomUUID().slice(0, 8)
  const deviceIdsToCleanup: string[] = []
  let knownDeviceId = ''
  let restoreSettings: (() => Promise<void>) | null = null

  beforeAll(async () => {
    app = await createApiApp()
    // 共享 supertest 源 IP：先清掉前面 spec 累积的 OTP 发送 IP / 设备配额，后续 OTP send
    // 才不会被统一限流挡成 42901（本文件不测 IP 限流）。
    await clearOtpSendQuota(app)
    // 引导：1 次 device/initial + CAP + 签名握手（真实全链）
    api = await WalnutApiClient.create(app)
    deviceIdsToCleanup.push(api.deviceId)

    fixture = await registerRootUserFixture(app, api.pgDataSource, `mi-${seed8}`)

    // OTP 白名单用例需要功能开关为「开启」—— 否则 OtpFunctionalGuard 先回 50301，
    // 到不了客户端白名单判定。集成库 app_setting 空表，按既有 spec 口径种缓存。
    restoreSettings = await overrideAppSettings(app, {
      'app.auth.email': JSON.stringify({
        authEnable: 1,
        sendEnable: 1,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 5,
        sendTtl: 600,
        newUserSignup: 0,
      }),
    })

    // 一台「已登记」的设备：后续 header 复用用例要求库内确有这一行
    knownDeviceId = `d1_${createHash('sha256').update(`mi-known-${seed8}`).digest('hex').slice(0, 32)}`
    await api.pgDataSource.query(
      `INSERT INTO sys_device
         (device_name, device_id, device_info, hardware_info, ip_history, active, private, sr_height, ip)
       VALUES ($1, $2, '{}'::jsonb, '{}'::jsonb, ARRAY[]::text[], true, true, 777, '203.0.113.10')`,
      [`mi-known-${seed8}`, knownDeviceId],
    )
    deviceIdsToCleanup.push(knownDeviceId)
  })

  afterAll(async () => {
    if (app !== undefined) {
      if (restoreSettings !== null) {
        await restoreSettings()
      }

      if (fixture !== null) {
        // sys_user CASCADE → sys_user_role / sys_user_device / auth_refresh_token
        await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
        // 只删 fixture 自建的 root 行：复用 seed root 时（rootRoleCreated=false）必须保留，
        // integration 串行跑文件（fileParallelism:false），删掉会让后续 spec 看不到 seed root
        await cleanupRootUserFixture(api.pgDataSource, fixture)
      }

      const cacheDeviceService = app.get(AppTechCacheDeviceService)
      for (const deviceId of [...new Set(deviceIdsToCleanup)]) {
        await cacheDeviceService.delSysDeviceCache(deviceId)
        await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [deviceId])
      }

      await api.cleanupWalnutCacheKeys(
        seed8,
        fixture?.userId ?? '',
        fixture?.userName ?? '',
        ...deviceIdsToCleanup,
      )
      await clearOtpSendQuota(app)
    }
    await app?.close()
  })

  // ─── 1. device initial：非浏览器端 x-device-id 通道 ──────────────────────

  function initialRequest(extraHeaders: Record<string, string>) {
    return supertest(app.getHttpServer())
      .post(api.apiPath(SystemEndpointRoutes.DEVICE_INITIAL))
      .set('user-agent', WALNUT_TEST_USER_AGENT)
      .set(extraHeaders)
      .send({
        deviceInfo: {},
        hardwareInfo: {},
        sr: { height: 1080, width: 1920 },
        vp: { height: 900, width: 1600 },
        private: false,
      })
  }

  it('initial：miniapp + 已登记设备的 x-device-id → 返回同一 deviceId，且不覆盖该行', async () => {
    const res = await initialRequest({
      [header.CLIENT_TYPE]: ClientType.MINIAPP,
      [header.DEVICE_ID]: knownDeviceId,
    })

    const body = bodyOf<{ deviceId: string }>(res)
    expect(body.code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(body.data.deviceId).toBe(knownDeviceId)

    // 受控复用：header 无持有证明，不能把请求体的 sr / ip 写进既有行
    const rows: Array<{ sr_height: number; ip: string; private: boolean }> =
      await api.pgDataSource.query(
        'SELECT sr_height, ip, private FROM sys_device WHERE device_id = $1',
        [knownDeviceId],
      )
    expect(rows).toHaveLength(1)
    expect(rows[0]?.sr_height).toBe(777)
    expect(rows[0]?.ip).toBe('203.0.113.10')
    expect(rows[0]?.private).toBe(true)
  })

  it('initial：miniapp + 库内不存在的合法 header → 不误用，另签新 id 并落库', async () => {
    const unknownDeviceId = `d1_${'c'.repeat(32)}`
    const res = await initialRequest({
      [header.CLIENT_TYPE]: ClientType.MINIAPP,
      [header.DEVICE_ID]: unknownDeviceId,
    })

    const body = bodyOf<{ deviceId: string }>(res)
    expect(body.code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(body.data.deviceId).not.toBe(unknownDeviceId)
    expect(body.data.deviceId).toMatch(/^d1_[0-9a-f]{32}$/)
    deviceIdsToCleanup.push(body.data.deviceId)

    const rows: Array<{ id: string }> = await api.pgDataSource.query(
      'SELECT id FROM sys_device WHERE device_id = $1',
      [body.data.deviceId],
    )
    expect(rows).toHaveLength(1)
  })

  it('initial：miniapp 只发 private 的最小体 → 40099（客户端必须补齐 sr/vp/deviceInfo/hardwareInfo）', async () => {
    // 这条锁服务端 initial DTO 的必填面：miniapp 的 initialDeviceAPI 曾只发
    // `{ private: false }`，第一步设备登记就会 40099（登录链根本走不到 OPAQUE）。
    // 客户端侧的修复与断言在 apps/miniapp/src/api/device.test.ts。
    const res = await supertest(app.getHttpServer())
      .post(api.apiPath(SystemEndpointRoutes.DEVICE_INITIAL))
      .set('user-agent', WALNUT_TEST_USER_AGENT)
      .set(header.CLIENT_TYPE, ClientType.MINIAPP)
      .send({ private: false })

    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)
  })

  // ─── 2. OPAQUE login/finish 的 RT 交付判据 ───────────────────────────────

  /** 真实 OPAQUE 4 步（HTTP）：返回 finish 的业务信封（浏览器行）。 */
  async function httpOpaqueLogin() {
    if (fixture === null) throw new Error('[mi-contract] fixture missing')

    const appName = app.get(ConfigService).get<string>('app.name')!
    const { clientLoginState, startLoginRequest } = opaque.client.startLogin({
      password: fixture.password,
    })

    const startRes = await api.anonWithHeaders(
      'POST',
      api.apiPath(AuthRoutes.OPAQUE_USER_LOGIN_START),
      { userName: fixture.userName, start: startLoginRequest },
      { [header.CLIENT_TYPE]: ClientType.ADMIN_WEB },
    )
    const startBody = bodyOf<string>(startRes)
    expect(startBody.code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)

    const loginResult = opaque.client.finishLogin({
      clientLoginState,
      loginResponse: startBody.data,
      password: fixture.password,
      identifiers: { client: fixture.userName, server: appName },
    })
    if (!loginResult) throw new Error('[mi-contract] opaque client finishLogin failed')

    const finishRes = await api.anonWithHeaders(
      'POST',
      api.apiPath(AuthRoutes.OPAQUE_USER_LOGIN_FINISH),
      { userName: fixture.userName, finish: loginResult.finishLoginRequest },
      { [header.CLIENT_TYPE]: ClientType.ADMIN_WEB },
    )

    return bodyOf<OpaqueFinishBody>(finishRes)
  }

  it('OPAQUE finish（admin-web）：body 不出现 refreshToken 键，clientType 回显 admin-web', async () => {
    const body = await httpOpaqueLogin()

    expect(body.code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(body.data.accessToken).toBeTruthy()
    expect(body.data.sessionKey).toBeTruthy()
    expect(Object.hasOwn(body.data, 'refreshToken')).toBe(false)
    expect(body.data.clientType).toBe(ClientType.ADMIN_WEB)
  })

  it('OPAQUE finish（声明 miniapp）：入口白名单 40122，不签发令牌', async () => {
    // 白名单在 OPAQUE 校验之前执行（AuthOpaqueUserStrategy），所以不需要真实握手；
    // 这也证明「声明端不能放宽入口」。
    const res = await api.anonWithHeaders(
      'POST',
      api.apiPath(AuthRoutes.OPAQUE_USER_LOGIN_FINISH),
      { userName: `nobody-${seed8}`, finish: 'not-a-real-finish' },
      { [header.CLIENT_TYPE]: ClientType.MINIAPP },
    )

    const body = bodyOf(res)
    expect(body.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED)
    expect(body.data).toBeNull()
  })

  // ─── 3. OTP 端白名单（B2：app realm 入口放行 miniapp） ────────────────────

  const unregisteredIdentifier = `mi-otp-${seed8}@example.invalid`

  it('OTP verify（声明 miniapp）：入口放行，缺码 → 40000（B2）', async () => {
    const res = await api.anonWithHeaders(
      'POST',
      api.apiPath(AuthRoutes.OTP_VERIFY),
      { type: 'email', identifier: unregisteredIdentifier, verifyCode: '000000' },
      { [header.CLIENT_TYPE]: ClientType.MINIAPP },
    )

    // 入口不再 40122（不再按「无法完成登录的端」拒绝）；验证码不存在 → 40000
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
  })

  it('OTP send（声明 miniapp）：入口放行；未注册 + 关闭注册 → 200 true（B2）', async () => {
    // identifier 未注册且 newUserSignup 关闭 —— 放行后走「静默 no-op」，
    // 响应形状不区分「已发」与「按策略不发送」。
    const res = await api.anonWithHeaders(
      'POST',
      api.apiPath(AuthRoutes.OTP_SEND),
      { type: 'email', identifier: unregisteredIdentifier },
      { [header.CLIENT_TYPE]: ClientType.MINIAPP },
    )

    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(bodyOf<boolean>(res).data).toBe(true)
  })
})

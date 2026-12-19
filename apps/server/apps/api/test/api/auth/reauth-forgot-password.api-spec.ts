import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import * as opaque from '@serenity-kit/opaque'
import { AppTechCacheVerifyCodeService } from '@walnut-server/cache'
import { SysUserIdentitySharedService } from '@walnut-server/identity'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { generate } from 'otplib'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { overrideAppSettings } from '../helpers/app-settings'
import { performHttpOpaqueLogin, registerRootUserFixture } from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'
import { clearOtpSendQuota } from '../helpers/otp-abuse'

/**
 * F 段：再认证（reauth）与忘记口令的剩余矩阵。
 * 忘记口令主体（枚举静默 / resetToken 一次性 / 改密全端下线）已在 `password-forget.api-spec.ts` 覆盖；这里补：
 * `app.auth.opaque.authEnable=0` → reauth 三端点 50301（功能开关）；
 * 再认证 OTP 通道：无「已绑定且已验证」的登录邮箱 → 40000（不把端点变成任意地址的邮件轰炸入口）；
 * OTP send → 真码落 `AUTH:VERIFY_CODE:<userId>:<identifier>:reauth` → verify 换发一次性 ticket → 该 ticket 可驱动 `register/start`；
 * ticket 绑定 userId + deviceId：A 设备的 ticket 在 B 设备使用 → 40103；
 * reauth 动态限流 4/60s：第 5 次 42900（与 OTP send 的同口径）。
 */

const RESET_PURPOSE = 'reauth'

describe('F 段：再认证功能开关 / OTP 通道 / 设备绑定 / 限流', () => {
  let app: NestExpressApplication
  /** 主设备：OTP 通道与限流 */
  let api: WalnutApiClient
  /** 第二设备：ticket 跨设备拒绝 */
  let other: WalnutApiClient
  let fixture: WalnutRootUserFixture
  let noIdentityFixture: WalnutRootUserFixture
  let verifyCodeService: AppTechCacheVerifyCodeService
  let restoreSettings: (() => Promise<void>) | null = null

  const seed8 = randomUUID().slice(0, 8)
  const deviceIds: string[] = []
  const userIds: string[] = []
  const email = `reauth-${seed8}@example.com`
  /**
   * 跨 it 共享（登记）：由「OTP 通道：send 真码 → verify 换发 ticket」用例写入，
   * 紧跟其后的「ticket 绑定设备」用例消费。不移到 beforeAll 是因为前者本身就要
   * 断言 send→verify 的完整换发链路；vitest 按声明序执行，不要重排这两个 it。
   */
  let reauthTicket = ''

  afterAll(async () => {
    if (restoreSettings !== null) {
      await restoreSettings()
    }
    if (api !== undefined) {
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [userIds])
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
        deviceIds,
      ])
      await api.cleanupWalnutCacheKeys(seed8, ...deviceIds, ...userIds, email)
      if (app !== undefined) {
        await clearOtpSendQuota(app)
      }
    }
    await app?.close()
  })

  // 共享 supertest 源 IP：清掉 OTP 发送 IP / 设备配额维度，避免跨 spec 累积叠加
  beforeEach(async () => {
    await clearOtpSendQuota(app)
  })

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    other = await WalnutApiClient.create(app)
    deviceIds.push(api.deviceId, other.deviceId)
    verifyCodeService = app.get(AppTechCacheVerifyCodeService)

    fixture = await registerRootUserFixture(app, api.pgDataSource, `reauth-${seed8}`)
    noIdentityFixture = await registerRootUserFixture(
      app,
      api.pgDataSource,
      `reauth-noid-${seed8}`,
      { seedSecurityEmail: false },
    )
    userIds.push(fixture.userId, noIdentityFixture.userId)

    // 已绑定且已验证的登录邮箱（reauth OTP 只发往账号上已存在的地址）
    const identityShared = app.get(SysUserIdentitySharedService)
    await identityShared.createIdentity(fixture.userId, 'emailAddress', 'login', email)
    await api.pgDataSource.query(
      `UPDATE sys_user_identity SET verified = true, verified_at = now()
        WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login' AND value_hash = $2`,
      [fixture.userId, identityShared.generateValueHash(email)],
    )

    restoreSettings = await overrideAppSettings(app, {
      'app.auth.opaque': JSON.stringify({
        authEnable: 1,
        register: 1,
        forget: 1,
        change: 1,
      }),
      'app.auth.email': JSON.stringify({
        authEnable: 1,
        sendEnable: 1,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 10,
        sendTtl: 600,
        newUserSignup: 1,
      }),
    })

    api.setAuth(await performHttpOpaqueLogin(api, app, fixture))
    await api.seedMfaVerifiedCache(fixture.userId)
    other.setAuth(await performHttpOpaqueLogin(other, app, noIdentityFixture))
    await other.seedMfaVerifiedCache(noIdentityFixture.userId)
  })

  it('功能开关：app.auth.opaque.authEnable=0 → 口令 reauth 50301；OTP reauth 不受 OPAQUE 开关影响', async () => {
    const restore = await overrideAppSettings(app, {
      'app.auth.opaque': JSON.stringify({ authEnable: 0 }),
    })
    try {
      const startRes = await api.root('POST', api.apiPath('/auth/opaque/user/reauth/start'), {
        start: 'garbage',
      })
      expect(bodyOf(startRes).code).toBe(
        WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN,
      )

      // OPAQUE 关闭 + email 开启：OTP reauth 必须仍可用（否则 MFA 首绑死锁）
      const sendRes = await api.root('POST', api.apiPath('/auth/opaque/user/reauth/otp/send'), {
        type: 'email',
      })
      expectOk(sendRes, 'reauth otp send with opaque disabled')
      expect(bodyOf<boolean>(sendRes).data).toBe(true)
    } finally {
      await restore()
    }
  })

  it('OTP 发送开关：app.auth.email.sendEnable=0 → reauth/otp/send 50301', async () => {
    const restore = await overrideAppSettings(app, {
      'app.auth.email': JSON.stringify({ authEnable: 1, sendEnable: 0 }),
    })
    try {
      const res = await api.root('POST', api.apiPath('/auth/opaque/user/reauth/otp/send'), {
        type: 'email',
      })
      expect(bodyOf(res).code).toBe(
        WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN,
      )
    } finally {
      await restore()
    }
  })

  it('无「已绑定且已验证」的登录邮箱 → 40000 noVerifyMethodAvailable（不接受调用方传地址）', async () => {
    const res = await other.root('POST', other.apiPath('/auth/opaque/user/reauth/otp/send'), {
      type: 'email',
    })
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
  })

  it('OTP 通道：send 真码落 reauth 作用域 → verify 换发 ticket → register/start 可用', async () => {
    const send = await api.root('POST', api.apiPath('/auth/opaque/user/reauth/otp/send'), {
      type: 'email',
    })
    expectOk(send, 'reauth otp send')
    expect(bodyOf<boolean>(send).data).toBe(true)

    const code = await verifyCodeService.getVerifyCodeForAuthUserCache(
      fixture.userId,
      email,
      RESET_PURPOSE,
    )
    expect(String(code)).toMatch(/^\d{6}$/)

    const verify = await api.root('POST', api.apiPath('/auth/opaque/user/reauth/otp/verify'), {
      type: 'email',
      verifyCode: String(code),
    })
    expectOk(verify, 'reauth otp verify')
    const ticket = bodyOf<{ reauthToken: string; expiresIn: number }>(verify).data
    expect(ticket.reauthToken).toMatch(/^[0-9a-f]{64}$/)
    expect(ticket.expiresIn).toBeGreaterThan(0)
    reauthTicket = ticket.reauthToken

    // ticket 只验不消费：register/start 用它生成 registrationResponse
    const { registrationRequest } = opaque.client.startRegistration({
      password: `Reauth-${randomUUID()}#63`,
    })
    const registerStart = await api.root('POST', api.apiPath('/auth/opaque/user/register/start'), {
      start: registrationRequest,
      reauthToken: reauthTicket,
    })
    expectOk(registerStart, 'register/start with reauth ticket')
    expect(typeof bodyOf<string>(registerStart).data).toBe('string')
  })

  it('OPAQUE 关闭 + OTP-only 登录 → reauth/otp 取票 → MFA 首绑成功（不死锁）', async () => {
    const otpApi = await WalnutApiClient.create(app)
    deviceIds.push(otpApi.deviceId)

    const restore = await overrideAppSettings(app, {
      // OPAQUE 总开关关闭：口令 reauth 不可用；OTP 通道保持开启
      'app.auth.opaque': JSON.stringify({ authEnable: 0 }),
      'app.auth.email': JSON.stringify({
        authEnable: 1,
        sendEnable: 1,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 10,
        sendTtl: 600,
        newUserSignup: 1,
      }),
    })

    try {
      // 1. OTP-only 登录（OPAQUE 关闭时这是唯一登录腿）
      const loginSend = await otpApi.anon('POST', otpApi.apiPath('/auth/otp/send'), {
        type: 'email',
        identifier: email,
      })
      expectOk(loginSend, 'otp login send')

      const loginCode = await verifyCodeService.getVerifyCodeForVisitorCache(email, 'login')
      expect(String(loginCode)).toMatch(/^\d{6}$/)

      const loginVerify = await otpApi.anon('POST', otpApi.apiPath('/auth/otp/verify'), {
        type: 'email',
        identifier: email,
        verifyCode: String(loginCode),
      })
      expectOk(loginVerify, 'otp login verify')
      const loginData = bodyOf<{ accessToken: string; sessionKey: string }>(loginVerify).data
      otpApi.setAuth({
        userId: fixture.userId,
        userName: fixture.userName,
        accessToken: loginData.accessToken,
        sessionKey: loginData.sessionKey,
      })

      // 2. reauth/otp 取 MFA_ENROLL ticket（不再被 OPAQUE authEnable 拦）
      const reauthSend = await otpApi.root(
        'POST',
        otpApi.apiPath('/auth/opaque/user/reauth/otp/send'),
        { type: 'email' },
      )
      expectOk(reauthSend, 'reauth otp send with opaque disabled')

      const reauthCode = await verifyCodeService.getVerifyCodeForAuthUserCache(
        fixture.userId,
        email,
        RESET_PURPOSE,
      )
      expect(String(reauthCode)).toMatch(/^\d{6}$/)

      const reauthVerify = await otpApi.root(
        'POST',
        otpApi.apiPath('/auth/opaque/user/reauth/otp/verify'),
        { type: 'email', verifyCode: String(reauthCode) },
      )
      expectOk(reauthVerify, 'reauth otp verify with opaque disabled')
      const enrollTicket = bodyOf<{ reauthToken: string }>(reauthVerify).data.reauthToken
      expect(enrollTicket).toMatch(/^[0-9a-f]{64}$/)

      // 3. MFA 首绑（generate + bind 共用同一枚票）
      const generated = await otpApi.root(
        'POST',
        otpApi.apiPath('/system/user/mfa/totp/generate'),
        { reauthToken: enrollTicket },
      )
      expectOk(generated, 'totp generate after otp-only login')
      const { secret, totpId } = bodyOf<{ secret: string; totpId: string }>(generated).data

      const bind = await otpApi.root('POST', otpApi.apiPath('/system/user/mfa/totp/bind'), {
        name: 'otp-only-mfa',
        code: await generate({ strategy: 'totp', secret }),
        tempTotpId: totpId,
        reauthToken: enrollTicket,
      })
      expectOk(bind, 'totp bind after otp-only login')
    } finally {
      await restore()
    }
  })

  it('ticket 绑定设备：A 设备取得的 ticket 在 B 设备使用 → 40103', async () => {
    expect(reauthTicket).not.toBe('')

    const { registrationRequest } = opaque.client.startRegistration({
      password: `Reauth-x-${randomUUID()}#64`,
    })
    const res = await other.root('POST', other.apiPath('/auth/opaque/user/register/start'), {
      start: registrationRequest,
      reauthToken: reauthTicket,
    })
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS)
  })

  it('reauth 动态限流 4/60s：第 5 次 reauth/finish → 42900 且 Retry-After 反映封禁窗口', async () => {
    // 前面的 OTP reauth 用例可能已把 api 的旧会话全端下线；重新登录拿新 AT 再测限流，
    // 否则会先撞 40101（访问令牌失效）而不是 reauth/finish 的 40103。
    api.setAuth(null)
    api.setAuth(await performHttpOpaqueLogin(api, app, fixture))
    await api.seedMfaVerifiedCache(fixture.userId)
    const statuses: number[] = []
    let lastRetryAfter = 0

    for (let i = 0; i < 5; i += 1) {
      const res = await api.root('POST', api.apiPath('/auth/opaque/user/reauth/finish'), {
        // 口令猜测面（garbage finish 由 OPAQUE 服务端受控拒绝；不消费任何票据）
        finish: `garbage-reauth-${seed8}`,
      })
      statuses.push(bodyOf(res).code)
      if (i === 4) {
        lastRetryAfter = Number(res.headers['retry-after'] ?? 0)
      }
    }

    expect(statuses.slice(0, 4)).toEqual([
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    ])
    expect(statuses[4]).toBe(WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS)
    expect(lastRetryAfter).toBeGreaterThan(0)
  })
})

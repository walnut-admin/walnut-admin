import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import {
  AppTechCacheAuthzService,
  AppTechCacheMfaService,
  AppTechCacheService,
  AppTechCacheVerifyCodeService,
} from '@walnut-server/cache'
import { WalnutAdminConstAppCacheType } from '@walnut-server/const/app/cache'
import { WalnutAdminConstSafeRoleId } from '@walnut-server/const/role'
import { SysUserIdentitySharedService } from '@walnut-server/identity'
import { SysRoleRepoService } from '@walnut-server/system'
import { SystemRoutes } from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { generate } from 'otplib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { overrideAppSettings } from '../helpers/app-settings'
import { performHttpOpaqueLogin, registerRootUserFixture } from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * P0 安全止血的**真实 HTTP 全链**回归（2026-12-10）。
 *
 * 本文件只钉「跨模块 + 需要真实 PG/Redis/守卫链」的验收判据（纯函数/服务级用例
 * 在各自 `__tests__` 里）：
 * 1. P0-1：只拿第一因子 AT 调 `/auth/mfa/verify` → 40115；ticket 一次性；
 * 2. P0-2：角色整组清空后旧 AT 下一次请求 → 40120（不等 AT 过期）；
 * 3. AUTHZ-07：update 写 root/developer → 40000（与 create 同口径）；
 * 4. P0-7：OTP 同一码第二次使用 → 40000；visitor 访问 `/auth/keys` → 40106。
 *
 * OTP 用例会临时打开 email 功能（app_setting 缓存覆盖），afterAll 还原并清理新用户。
 */

const OTP_EMAIL_SETTING_KEY = 'app.auth.email'
const DEFAULT_VISITOR_ROLE_UUID = 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6'

function decodePayload(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >
}

describe('P0 安全止血：真实 HTTP 全链（MFA / 撤销 / update-root / OTP）', () => {
  let app: NestExpressApplication
  /** MFA / 安全角色用例的设备（一次登录复用；MFA verify 会轮换该设备 RT） */
  let api: WalnutApiClient
  let anonClient: WalnutApiClient
  /** 撤销用例的设备（独立用户，避免影响 A 的 AT/RT） */
  let clientB: WalnutApiClient
  /** P1-3 OTP 入口负路径：无登录态的独立设备 */
  let otpGateClient: WalnutApiClient
  let fixture: WalnutRootUserFixture
  let revocationFixture: WalnutRootUserFixture
  /** 首次开启 MFA 的用户（mfa_setup=false，无因子） */
  let firstSetupFixture: WalnutRootUserFixture
  let mfaCache: AppTechCacheMfaService
  let authzCache: AppTechCacheAuthzService
  let verifyCodeService: AppTechCacheVerifyCodeService
  let restoreSettings: (() => Promise<void>) | null = null

  const seed8 = randomUUID().slice(0, 8)
  const otpIdentifier = `p0-otp-${seed8}@example.com`

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    // 设备 initial 有 4/min 限流：全文件只用 3 个客户端（api / anon / B）
    anonClient = await WalnutApiClient.create(app)
    clientB = await WalnutApiClient.create(app)
    otpGateClient = await WalnutApiClient.create(app)
    mfaCache = app.get(AppTechCacheMfaService)
    authzCache = app.get(AppTechCacheAuthzService)
    verifyCodeService = app.get(AppTechCacheVerifyCodeService)

    fixture = await registerRootUserFixture(app, api.pgDataSource, `p0a-${seed8}`)
    revocationFixture = await registerRootUserFixture(app, api.pgDataSource, `p0b-${seed8}`)
    firstSetupFixture = await registerRootUserFixture(app, api.pgDataSource, `p0c-${seed8}`)
    await api.pgDataSource.query('UPDATE sys_user SET mfa_setup = false WHERE id = $1', [
      firstSetupFixture.userId,
    ])

    // 至少一种已启用的 MFA 类型：旧实现（只看类型数）会放行；新实现仍必须先有 ticket。
    await api.pgDataSource.query(
      'INSERT INTO sys_user_mfa (user_id, type, device_id, name) VALUES ($1, $2, $3, $4)',
      [fixture.userId, 'totp', api.deviceId, 'p0-mfa-probe'],
    )

    // OTP 自动注册的 visitor 兜底角色（FK 必须存在；与 appSettings 默认值同源）
    await api.pgDataSource.query(
      'INSERT INTO sys_role (id, role_name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
      [DEFAULT_VISITOR_ROLE_UUID, `visitor-${seed8}`],
    )

    api.setAuth(await performHttpOpaqueLogin(api, app, fixture))
    clientB.setAuth(await performHttpOpaqueLogin(clientB, app, revocationFixture))
  })

  afterAll(async () => {
    if (restoreSettings !== null) {
      await restoreSettings()
    }

    const userIds = [fixture?.userId, revocationFixture?.userId, firstSetupFixture?.userId].filter(
      (id): id is string => id !== undefined,
    )
    if (userIds.length > 0) {
      // OTP 自动注册的用户：按身份 hash 反查（valueHash 与身份服务同源）
      const identityHash = app.get(SysUserIdentitySharedService).generateValueHash(otpIdentifier)
      const rows: Array<{ user_id: string }> = await api.pgDataSource.query(
        'SELECT user_id FROM sys_user_identity WHERE value_hash = $1',
        [identityHash],
      )
      userIds.push(...rows.map((row) => row.user_id))

      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [userIds])
    }

    await api.pgDataSource.query('DELETE FROM sys_user_mfa WHERE user_id = $1', [fixture.userId])
    await api.pgDataSource.query('DELETE FROM sys_role WHERE id = $1', [fixture.roleId])
    await api.pgDataSource.query('DELETE FROM sys_role WHERE id = $1', [revocationFixture.roleId])
    await api.pgDataSource.query('DELETE FROM sys_role WHERE id = $1', [firstSetupFixture.roleId])
    // 本 spec 插入的 safe-role 夹具（只删自己命名的行，不碰 seed 的安全角色）
    await api.pgDataSource.query("DELETE FROM sys_role WHERE role_name LIKE 'p0-safe-root-%'")
    await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
      [api.deviceId, anonClient.deviceId, clientB.deviceId, otpGateClient.deviceId],
    ])
    await api.cleanupWalnutCacheKeys(seed8, fixture.userId, revocationFixture.userId, otpIdentifier)
    await app.close()
  })

  it('P0-1 rejects-first-factor-only：无 ticket 的 /auth/mfa/verify → 40115', async () => {
    const res = await api.root('POST', api.apiPath('/auth/mfa/verify'), {
      trusted: true,
    })

    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED)
  })

  it('P0-1 accepts-once-ticket：真实第二因子 ticket → 20000；同 ticket 重放 → 40115', async () => {
    const tokens = api.getAuth()
    if (tokens === null) throw new Error('api must be logged in')
    const sid = String(decodePayload(tokens.accessToken).sid)

    await mfaCache.setVerificationTicket(fixture.userId, api.deviceId, sid)

    const first = await api.root('POST', api.apiPath('/auth/mfa/verify'), {
      trusted: false,
    })
    expectOk(first, 'mfa verify with proof ticket')
    const newAt = bodyOf<{ accessToken: string }>(first).data.accessToken
    api.setAuth({ ...tokens, accessToken: newAt })

    // ticket 已在第一次消费（GETDEL）；第二次即使换上新 AT 也必须是 40115
    const replay = await api.root('POST', api.apiPath('/auth/mfa/verify'), {
      trusted: false,
    })
    expect(bodyOf(replay).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED)
  })

  it('P0-A rejects-factor-change-with-first-factor-only：已有 MFA 时 bind/unbind/register 全部 40115', async () => {
    // 设备上没有任何 verified 缓存、AT 也不是 trusted：这就是「只有第一因子」的攻击者
    await mfaCache.delVerifiedCache(fixture.userId, api.deviceId)

    const unbind = await api.root('DELETE', api.apiPath('/system/user/mfa/totp/unbind'))
    expect(bodyOf(unbind).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED)

    const generateTotp = await api.root('POST', api.apiPath('/system/user/mfa/totp/generate'))
    expect(bodyOf(generateTotp).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED,
    )

    const registerOptions = await api.root(
      'POST',
      api.apiPath('/system/user/mfa/webauthn/register/options'),
      { name: 'p0-probe' },
    )
    expect(bodyOf(registerOptions).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED,
    )

    const verify = await api.root('POST', api.apiPath('/auth/mfa/verify'), { trusted: true })
    expect(bodyOf(verify).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED)
  })

  it('P0-A rejects-disable-with-first-factor-only：PUT totp/status=false → 40115 且因子仍启用', async () => {
    // 2026-12-11 复审：disable 是「把 enabledTypeCount 归零 → 回到 firstSetup」的
    // MFA 绕过入口，必须与 unbind 同判据。这里仍是「只有第一因子 AT」的设备。
    await mfaCache.delVerifiedCache(fixture.userId, api.deviceId)

    const res = await api.root('PUT', api.apiPath('/system/user/mfa/totp/status'), {
      status: false,
    })
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED)

    const rows: Array<{ status: boolean }> = await api.pgDataSource.query(
      'SELECT status FROM sys_user_mfa WHERE user_id = $1 AND type = $2',
      [fixture.userId, 'totp'],
    )
    expect(
      rows.every((row) => row.status),
      'disable 被拒后因子必须保持启用',
    ).toBe(true)
  })

  it('P1-2 native-mfa-rotation：miniapp 声明走 body 回新 jti，header/body 双通道均可刷新', async () => {
    const tokens = api.getAuth()
    if (tokens === null) throw new Error('api must be logged in')
    const sid = String(decodePayload(tokens.accessToken).sid)
    const nativeHeaders = { 'x-client-type': 'miniapp' }

    await mfaCache.setVerificationTicket(fixture.userId, api.deviceId, sid)

    const verify = await api.root(
      'POST',
      api.apiPath('/auth/mfa/verify'),
      { trusted: false },
      nativeHeaders,
    )
    expectOk(verify, 'native mfa verify')

    const firstBody = bodyOf<{
      accessToken: string
      refreshToken?: string
      clientType?: string
    }>(verify).data
    expect(firstBody.clientType).toBe('miniapp')
    expect(
      firstBody.refreshToken,
      'non-browser MFA rotation must return new jti in body',
    ).toBeTruthy()

    // header 通道：X-Refresh-Token + X-Device-Id
    const headerRefresh = await api.root('POST', api.apiPath('/auth/refresh'), undefined, {
      ...nativeHeaders,
      'x-refresh-token': firstBody.refreshToken!,
      'x-device-id': api.deviceId,
    })
    expectOk(headerRefresh, 'native refresh via header')
    const secondBody = bodyOf<{ refreshToken?: string; clientType?: string }>(headerRefresh).data
    expect(secondBody.clientType).toBe('miniapp')
    expect(secondBody.refreshToken).toBeTruthy()

    // body 通道：refreshToken 字段
    const bodyRefresh = await api.root(
      'POST',
      api.apiPath('/auth/refresh'),
      {
        refreshToken: secondBody.refreshToken,
      },
      {
        ...nativeHeaders,
        'x-device-id': api.deviceId,
      },
    )
    expectOk(bodyRefresh, 'native refresh via body')
    expect(bodyOf<{ clientType?: string }>(bodyRefresh).data.clientType).toBe('miniapp')
  })

  it('P0-4 refresh-session-consistency：RT 行 session_id 与 RT JWT sid 一致，刷新后仍一致', async () => {
    const tokens = api.getAuth()
    if (tokens === null) throw new Error('api must be logged in')
    const sid = String(decodePayload(tokens.accessToken).sid)

    const before: Array<{ session_id: string | null; revoked: boolean }> =
      await api.pgDataSource.query(
        'SELECT session_id, revoked FROM auth_refresh_token WHERE user_id = $1 AND device_id = $2 AND revoked = false',
        [fixture.userId, api.deviceId],
      )
    expect(before).toHaveLength(1)
    expect(String(before[0]?.session_id).replaceAll('-', '')).toBe(sid)

    const refreshed = await api.root('POST', api.apiPath('/auth/refresh'))
    expectOk(refreshed, 'refresh after mfa rotation')
    const newAt = bodyOf<{ accessToken: string }>(refreshed).data.accessToken
    api.setAuth({ ...tokens, accessToken: newAt })

    // 新 AT 的 sid 不变（同一会话），轮换后的现役行 session_id 仍应命中
    expect(String(decodePayload(newAt).sid)).toBe(sid)
    const after: Array<{ session_id: string | null }> = await api.pgDataSource.query(
      'SELECT session_id FROM auth_refresh_token WHERE user_id = $1 AND device_id = $2 AND revoked = false',
      [fixture.userId, api.deviceId],
    )
    expect(after).toHaveLength(1)
    expect(String(after[0]?.session_id).replaceAll('-', '')).toBe(sid)
  })

  it('AUTHZ-07 rejects-safe-role-on-update：PUT 自己 roles=[safe root] → 40000', async () => {
    await api.seedMfaVerifiedCache(fixture.userId)
    // 判据是**固定 safe role id**（root/developer 的 seed uuid），不是「名字叫 root 的任意行」。
    const safeRootRoleId = WalnutAdminConstSafeRoleId[0]
    if (safeRootRoleId === undefined) throw new Error('safe role id 不应为空')
    await api.pgDataSource.query(
      'INSERT INTO sys_role (id, role_name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
      [safeRootRoleId, `p0-safe-root-${seed8}`],
    )

    const res = await api.root('PUT', api.apiPath(`${SystemRoutes.USER}/${fixture.userId}`), {
      roles: [safeRootRoleId],
    })

    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    // P0-B：大写 UUID 不能绕过（IsUUID 不敏感、PG 会归一）
    const upperRes = await api.root('PUT', api.apiPath(`${SystemRoutes.USER}/${fixture.userId}`), {
      roles: [safeRootRoleId.toUpperCase()],
    })
    expect(bodyOf(upperRes).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    // 角色绑定未被改动（root 仍在）
    const rows: Array<{ count: string }> = await api.pgDataSource.query(
      'SELECT count(*)::text AS count FROM sys_user_role WHERE user_id = $1 AND role_id = $2',
      [fixture.userId, fixture.roleId],
    )
    expect(rows[0]?.count).toBe('1')
  })

  it('P0-2 revokes-old-at-on-role-change：清空角色后旧 AT 下一次请求 → 40120', async () => {
    await clientB.seedMfaVerifiedCache(revocationFixture.userId)
    const update = await clientB.root(
      'PUT',
      clientB.apiPath(`${SystemRoutes.USER}/${revocationFixture.userId}`),
      { roles: [] },
    )
    expectOk(update, 'clear roles')

    const probe = await clientB.root('GET', clientB.apiPath('/system/user/me/profile'))
    expect(bodyOf(probe).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
    )

    // 版本号确实 INCR 了（可观测证据）
    const version = await authzCache.getVersion(revocationFixture.userId)
    expect(version).toBeGreaterThan(0)
  })

  it('P0-A first-setup：bind 真码 → ticket → /auth/mfa/verify 成功（不预置 ticket）', async () => {
    // 同一设备换用户登录：先清本客户端的 auth，否则请求层会按旧会话签双因子（40112）
    clientB.setAuth(null)
    clientB.setAuth(await performHttpOpaqueLogin(clientB, app, firstSetupFixture))

    // 登录态签名自检（MFAFree 端点）：失败会在这里暴露，而不是在 bind
    const probe = await clientB.root('GET', clientB.apiPath('/auth/mfa/status'))
    expectOk(probe, 'mfa status probe after first-setup login')

    const generated = await clientB.root('POST', clientB.apiPath('/system/user/mfa/totp/generate'))
    expectOk(generated, 'totp generate for first setup')
    const { secret, totpId } = bodyOf<{ secret: string; totpId: string }>(generated).data

    const bind = await clientB.root('POST', clientB.apiPath('/system/user/mfa/totp/bind'), {
      name: 'p0-first-setup',
      code: await generate({ strategy: 'totp', secret }),
      tempTotpId: totpId,
    })
    expectOk(bind, 'totp bind for first setup')

    // bind 成功签发 ticket（首次开启）；verify 消费 ticket 后返回新 AT/RT
    const verified = await clientB.root('POST', clientB.apiPath('/auth/mfa/verify'), {
      trusted: false,
    })
    expectOk(verified, 'mfa verify after first setup bind')
    const newAt = bodyOf<{ accessToken: string }>(verified).data.accessToken
    clientB.setAuth({ ...clientB.getAuth()!, accessToken: newAt })
  })

  it('P0-7 otp-single-use-and-keys-role：同一码第二次使用 → 40000；visitor /auth/keys → 40106', async () => {
    restoreSettings = await overrideAppSettings(app, {
      [OTP_EMAIL_SETTING_KEY]: JSON.stringify({
        authEnable: 1,
        sendEnable: 1,
        newUserSignup: 1,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 10,
        sendTtl: 600,
      }),
    })

    // 直接种码（邮件队列在测试环境无 worker，等价于用户已收到）
    await verifyCodeService.setVerifyCodeForVisitorCache(otpIdentifier, 654321, 300, 'login')

    const first = await anonClient.anon('POST', anonClient.apiPath('/auth/otp/verify'), {
      type: 'email',
      identifier: otpIdentifier,
      verifyCode: '654321',
    })
    expectOk(first, 'otp verify first use')

    const issued = bodyOf<{ accessToken: string; sessionKey: string }>(first).data
    const tokens = {
      userId: String(decodePayload(issued.accessToken).userId),
      userName: `otp-${seed8}`,
      accessToken: issued.accessToken,
      sessionKey: issued.sessionKey,
    }
    const payload = decodePayload(tokens.accessToken)
    // 共享集成库可能已由其他 spec 用非 visitor 的名字占用了默认角色 uuid（ON CONFLICT
    // DO NOTHING），所以按**角色 id**钉「自动注册落到默认 visitor 角色」，而不是按名字。
    expect(payload.roleIds).toContain(DEFAULT_VISITOR_ROLE_UUID)

    // 同一码第二次 → 已消费（40000）。必须仍用匿名签名：登录后再 anon() 会因
    // 设备的双因子派生切换而被 sign guard 40112（既有 spec 同款注释）。
    const replay = await anonClient.anon('POST', anonClient.apiPath('/auth/otp/verify'), {
      type: 'email',
      identifier: otpIdentifier,
      verifyCode: '654321',
    })
    expect(bodyOf(replay).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    anonClient.setAuth(tokens)

    // 共享库里的默认角色可能被别的 spec 用非 visitor 名字占用 ⇒ MFA guard 先于角色守卫
    // 拦 40114。这里把该用户补成 mfa_setup=true 并 refresh（新 AT 带 mfaSetup=true），
    // 再种 verified 缓存，让请求真正走到 /auth/keys 的角色守卫（断言 40106）。
    const otpUserId = String(payload.userId)
    await api.pgDataSource.query('UPDATE sys_user SET mfa_setup = true WHERE id = $1', [otpUserId])
    const refreshed = await anonClient.root('POST', anonClient.apiPath('/auth/refresh'))
    expectOk(refreshed, 'refresh otp user after mfa_setup update')
    anonClient.setAuth({
      ...anonClient.getAuth()!,
      accessToken: bodyOf<{ accessToken: string }>(refreshed).data.accessToken,
    })
    await mfaCache.setVerifiedCache(otpUserId, anonClient.deviceId)

    // 非 root/developer 访问 vendor key 端点 → 角色守卫 40106（P0-3 / AUTHZ-11）
    const keys = await anonClient.root('GET', anonClient.apiPath('/auth/keys'))
    expect(bodyOf(keys).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_ROLE_PERMISSION)
  })

  it('P1-3 otp-client-gate-before-consume：miniapp OTP verify → 40122，且不建 user/identity', async () => {
    // 第三轮复审：入口白名单必须在 OtpStrategy 的验码 / validateIdentity 之前。
    const identifier = `p1-otp-gate-${seed8}@example.com`

    const beforeUsers: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )

    const res = await otpGateClient.anon('POST', otpGateClient.apiPath('/auth/otp/verify'), {
      type: 'email',
      identifier,
      verifyCode: '000000',
      // body 声明（resolveClientContext 支持 body.clientType；避免自定义 header 影响签名）
      clientType: 'miniapp',
    })
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED)

    const identityHash = app.get(SysUserIdentitySharedService).generateValueHash(identifier)
    const identities: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user_identity WHERE value_hash = $1',
      [identityHash],
    )
    expect(identities[0]?.c).toBe(0)

    const afterUsers: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )
    expect(afterUsers[0]?.c).toBe(beforeUsers[0]?.c)
  })

  it('真实 Redis：take 一次消费 / 验证码 5 次锁定 / ticket 换 sid/device 失败', async () => {
    const cache = app.get(AppTechCacheService)
    const cacheSeed = `p0-${seed8}`

    // take：GETDEL 一次消费
    const takeKey = `${cacheSeed}:take`
    await cache.set(takeKey, 'v1', { t: WalnutAdminConstAppCacheType.AUTH, ttl: 60 })
    await expect(cache.take(takeKey)).resolves.toBe('v1')
    await expect(cache.take(takeKey)).resolves.toBeNull()

    // 错 5 次锁定：码被删，之后正确码也消费不到
    const codeKey = `${cacheSeed}:code`
    const attemptsKey = `${cacheSeed}:attempts`
    await cache.set(codeKey, 654321, { t: WalnutAdminConstAppCacheType.AUTH, ttl: 60 })
    for (let i = 0; i < 4; i += 1) {
      await expect(
        cache.takeIfValueWithAttempts(codeKey, '000000', {
          attemptsKey,
          maxAttempts: 5,
          ttl: 60,
        }),
      ).resolves.toBe('mismatch')
    }
    await expect(
      cache.takeIfValueWithAttempts(codeKey, '000000', {
        attemptsKey,
        maxAttempts: 5,
        ttl: 60,
      }),
    ).resolves.toBe('locked')
    await expect(
      cache.takeIfValueWithAttempts(codeKey, '654321', {
        attemptsKey,
        maxAttempts: 5,
        ttl: 60,
      }),
    ).resolves.toBe('missing')

    // ticket 绑定 sid + device：换 sid / 换 device / 重复消费都必须 false
    const sidA = randomUUID()
    const sidB = randomUUID()
    await mfaCache.setVerificationTicket(fixture.userId, 'p0-dev-a', sidA)
    await expect(
      mfaCache.consumeVerificationTicket(fixture.userId, 'p0-dev-a', sidB),
    ).resolves.toBe(false)
    await expect(
      mfaCache.consumeVerificationTicket(fixture.userId, 'p0-dev-b', sidA),
    ).resolves.toBe(false)
    await expect(
      mfaCache.consumeVerificationTicket(fixture.userId, 'p0-dev-a', sidA),
    ).resolves.toBe(true)
    await expect(
      mfaCache.consumeVerificationTicket(fixture.userId, 'p0-dev-a', sidA),
    ).resolves.toBe(false)
  })

  it('真实 PG：findByIds 按入参顺序返回（P0-5 roleNames[0] 稳定）', async () => {
    const roleRepo = app.get(SysRoleRepoService)
    const ids = [randomUUID(), randomUUID(), randomUUID()]
    const names = [`${seed8}-order-a`, `${seed8}-order-b`, `${seed8}-order-c`]

    for (const [index, id] of ids.entries()) {
      await api.pgDataSource.query('INSERT INTO sys_role (id, role_name) VALUES ($1, $2)', [
        id,
        names[index],
      ])
    }

    try {
      const rows = await roleRepo.findByIds([ids[2]!, ids[0]!, ids[1]!])
      expect(rows.map((role) => role.id)).toEqual([ids[2], ids[0], ids[1]])
    } finally {
      await api.pgDataSource.query('DELETE FROM sys_role WHERE id = ANY($1::uuid[])', [ids])
    }
  })
})

import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import { AuthRefreshSharedService, AuthSessionService } from '@walnut-server/auth'
import {
  AppTechCacheAuthzService,
  AppTechCacheMfaService,
  AppTechCacheService,
  AppTechCacheVerifyCodeService,
} from '@walnut-server/cache'
import { WalnutAdminConstAppCacheType } from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstSafeRoleId } from '@walnut-server/const/role'
import {
  SysUserIdentitySharedService,
  SysUserRepositoryService,
  SysUserSharedService,
} from '@walnut-server/identity'
import { SysRoleRepoService } from '@walnut-server/system'
import { AppTokenService } from '@walnut-server/token'
import { SystemRoutes } from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { generate } from 'otplib'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { SocketService } from '../../../src/socket/socket.service'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { overrideAppSettings } from '../helpers/app-settings'
import {
  cleanupRootUserFixture,
  obtainOpaqueReauthTicket,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'
import { buildSignV2TestHeaders } from '../helpers/sign-handshake'

/**
 * 安全止血的**真实 HTTP 全链**回归。
 * 本文件只钉「跨模块 + 需要真实 PG/Redis/守卫链」的验收判据（纯函数/服务级用例在各自 `__tests__` 里）：
 * 1. 只拿第一因子 AT 调 `/auth/mfa/verify` → 40115；ticket 一次性；
 * 2. 角色整组清空后旧 AT 下一次请求 → 40120（不等 AT 过期）；
 * 3. update 写 root/developer → 40000（与 create 同口径）；
 * 4. OTP 同一码第二次使用 → 40000；visitor 访问 `/auth/keys` → 40106。
 * OTP 用例会临时打开 email 功能（app_setting 缓存覆盖），afterAll 还原并清理新用户。
 */

const OTP_EMAIL_SETTING_KEY = 'app.auth.email'
const DEFAULT_VISITOR_ROLE_UUID = 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6'

/** API 前缀 / 版本（beforeAll 从 ConfigService 读取；v2 canonical 剥前缀需要） */
let apiPrefix = ''
let apiVersion: string | number = ''

function decodePayload(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >
}

/**
 * Round8：miniapp 原生端与四端统一 Sign v2 双因子签名（默认 required 后 v1 已 sunset）。
 * 与 `api-client` 同一实现（`buildSignV2TestHeaders`：X-Sign-Version:2 + v2.<kid>.<hmac> +
 * X-Nonce/X-Timestamp；canonical 含固定 `MINIAPP_SIGN_UA` 与实际 body wire）。
 */
function nativeBrowserSignHeaders(options: {
  method: 'GET' | 'POST'
  /** 完整 URL（含 API 前缀与版本） */
  url: string
  body?: unknown
  sessionKey: string
  aesKey: string
}): Record<string, string> {
  return buildSignV2TestHeaders({
    method: options.method,
    url: options.url,
    ...(options.body === undefined ? {} : { body: options.body }),
    sessionKey: options.sessionKey,
    aesKey: options.aesKey,
    ua: MINIAPP_SIGN_UA,
    apiPrefix,
    apiVersion,
  }).headers
}

describe('安全止血：真实 HTTP 全链（MFA / 撤销 / update-root / OTP）', () => {
  let app: NestExpressApplication
  /** MFA / 安全角色用例的设备（一次登录复用；MFA verify 会轮换该设备 RT） */
  let api: WalnutApiClient
  let anonClient: WalnutApiClient
  /** 撤销用例的设备（独立用户，避免影响 A 的 AT/RT） */
  let clientB: WalnutApiClient
  /** OTP 入口负路径：无登录态的独立设备 */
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
    const configService = app.get(ConfigService)
    apiPrefix = configService.get<string>('app.api.prefix')!
    apiVersion = configService.get<string>('app.api.version')!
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
    await cleanupRootUserFixture(api.pgDataSource, fixture)
    await cleanupRootUserFixture(api.pgDataSource, revocationFixture)
    await cleanupRootUserFixture(api.pgDataSource, firstSetupFixture)
    // 本 spec 插入的 safe-role 夹具（只删自己命名的行，不碰 seed 的安全角色）
    await api.pgDataSource.query("DELETE FROM sys_role WHERE role_name LIKE 'p0-safe-root-%'")
    await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
      [api.deviceId, anonClient.deviceId, clientB.deviceId, otpGateClient.deviceId],
    ])
    await api.cleanupWalnutCacheKeys(seed8, fixture.userId, revocationFixture.userId, otpIdentifier)
    await app.close()
  })

  it('rejects-first-factor-only：无 ticket 的 /auth/mfa/verify → 40115', async () => {
    const res = await api.root('POST', api.apiPath('/auth/mfa/verify'), {
      trusted: true,
    })

    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED)
  })

  it('accepts-once-ticket：真实第二因子 ticket → 20000；同 ticket 重放 → 40115', async () => {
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

  it('rejects-factor-change-with-first-factor-only：已有 MFA 时 bind/unbind/register 全部 40115', async () => {
    // 设备上没有任何 verified 缓存、AT 也不是 trusted：这就是「只有第一因子」的攻击者
    await mfaCache.delVerifiedCache(fixture.userId, api.deviceId)

    const unbind = await api.root('DELETE', api.apiPath('/system/user/mfa/totp/unbind'))
    expect(bodyOf(unbind).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED)

    // 绑定/换绑的第一道闸是 MFA_ENROLL ticket：只拿第一因子 AT 时连票都拿不到，
    // 因此在触达 verified/trusted 判据之前就以 40103 收敛（unbind 不走票，仍是 40115）。
    const generateTotp = await api.root('POST', api.apiPath('/system/user/mfa/totp/generate'))
    expect(bodyOf(generateTotp).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )

    const registerOptions = await api.root(
      'POST',
      api.apiPath('/system/user/mfa/webauthn/register/options'),
      { name: 'p0-probe' },
    )
    expect(bodyOf(registerOptions).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )

    const verify = await api.root('POST', api.apiPath('/auth/mfa/verify'), { trusted: true })
    expect(bodyOf(verify).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED)
  })

  it('rejects-disable-with-first-factor-only：PUT totp/status=false → 40115 且因子仍启用', async () => {
    // 复审：disable 是「把 enabledTypeCount 归零 → 回到 firstSetup」的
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

  it('native-mfa-fidelity：真实 miniapp 管理员会话/RT 行走 MFA 轮换，响应 clientType 与行/会话一致', async () => {
    const originalTokens = api.getAuth()
    if (originalTokens === null) throw new Error('api must be logged in')

    const authSessionService = app.get(AuthSessionService)
    const refreshShared = app.get(AuthRefreshSharedService)
    const userRepo = app.get(SysUserRepositoryService)
    const userShared = app.get(SysUserSharedService)
    const tokenService = app.get(AppTokenService)

    // 1. 造**真实** miniapp 会话 + RT 行（admin realm 合法原生端；登录链目前
    // 只有 admin-web HTTP 入口，此前用 service 层接缝生成；不再用「admin-web 行 +
    // 自报 miniapp」的观察模式）。
    const { sessionId: nativeSid, authSessionKey } = await authSessionService.createAuthSession(
      fixture.userId,
      api.deviceId,
      undefined,
      { realm: 'admin', clientType: 'miniapp' },
    )
    const parentJti = await refreshShared.generateRefreshToken(
      fixture.userId,
      api.deviceId,
      nativeSid,
      undefined,
      { clientType: 'miniapp', realm: 'admin' },
    )

    // Round8：miniapp 与四端统一 Sign v2 双因子签名（默认 required 后 v1 已 sunset）。
    // 设备握手材料复用 api 客户端（同一 deviceId；handshakeAesKey 由 /aes-key 得来），
    // 双因子 IKM 是刚创建的 native 会话 sessionKey（authSessionKey）。
    const user = await userRepo.findUserByUserId(fixture.userId)
    if (user === null) throw new Error('fixture user must exist')
    const payload = await userShared.getAccessTokenPayloadWhenUserExisted(
      user,
      api.deviceId,
      undefined,
      'miniapp',
    )
    const nativeAccessToken = await tokenService.generateJwtAccessToken({
      ...payload,
      sid: nativeSid,
    })

    const savedCookie = api.getCookie(WalnutAdminConstCookieKeys.RT_JTI)
    api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
    api.setAuth({
      ...originalTokens,
      accessToken: nativeAccessToken,
      sessionKey: authSessionKey.toString('base64'),
    })

    try {
      // 前置证据：行已落库、且入口闸能读到它（否则失败会混在 HTTP 断言里难以定位）
      const createdRows: Array<{ jti: string; session_id: string | null; revoked: boolean }> =
        await api.pgDataSource.query(
          'SELECT jti, session_id, revoked FROM auth_refresh_token WHERE jti = $1',
          [parentJti],
        )
      expect(createdRows).toHaveLength(1)
      expect(createdRows[0]?.revoked).toBe(false)
      expect(String(createdRows[0]?.session_id).replaceAll('-', '')).toBe(nativeSid)
      await expect(refreshShared.getTokenByJti(parentJti)).resolves.toBeTruthy()

      await mfaCache.setVerificationTicket(fixture.userId, api.deviceId, nativeSid)

      const verify = await api.unsigned(
        'POST',
        api.apiPath('/auth/mfa/verify'),
        { trusted: false },
        {
          Authorization: `Bearer ${nativeAccessToken}`,
          'x-client-type': 'miniapp',
          'x-refresh-token': parentJti,
          'x-device-id': api.deviceId,
          ...nativeBrowserSignHeaders({
            method: 'POST',
            url: api.apiPath('/auth/mfa/verify'),
            body: { trusted: false },
            sessionKey: authSessionKey.toString('base64'),
            aesKey: api.handshakeAesKey,
          }),
        },
      )
      expectOk(verify, 'native mfa verify with real miniapp session')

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

      // RT 行：父 jti 被 rotate 撤销；现役行仍是 miniapp 且 session_id 与 AT sid 一致
      const rows: Array<{
        jti: string
        client_type: string
        session_id: string | null
        revoked: boolean
        revoke_reason: string | null
      }> = await api.pgDataSource.query(
        `SELECT jti, client_type, session_id, revoked, revoke_reason
           FROM auth_refresh_token
          WHERE user_id = $1 AND device_id = $2 AND client_type = 'miniapp'
          ORDER BY created_at ASC`,
        [fixture.userId, api.deviceId],
      )
      expect(rows.find((row) => row.jti === parentJti)?.revoked).toBe(true)
      expect(rows.find((row) => row.jti === parentJti)?.revoke_reason).toBe('rotate')
      const active = rows.filter((row) => !row.revoked)
      expect(active).toHaveLength(1)
      expect(active[0]?.client_type).toBe('miniapp')
      expect(String(active[0]?.session_id).replaceAll('-', '')).toBe(nativeSid)

      // 会话记录：登录/构造时写入的 clientType 与响应、RT 行三方一致（不是观察模式）
      const sessionRecord = await authSessionService.getAuthSessionRecord(
        fixture.userId,
        api.deviceId,
        nativeSid,
      )
      expect(sessionRecord?.clientType).toBe('miniapp')

      // 2. header / body 双通道刷新（每次都先清 cookie，避免 RT_JTI cookie 优先掩盖通道）
      api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
      const headerRefresh = await api.root('POST', api.apiPath('/auth/refresh'), undefined, {
        'x-client-type': 'miniapp',
        'x-refresh-token': firstBody.refreshToken!,
        'x-device-id': api.deviceId,
      })
      expectOk(headerRefresh, 'native refresh via header')
      const secondBody = bodyOf<{ refreshToken?: string; clientType?: string }>(headerRefresh).data
      expect(secondBody.clientType).toBe('miniapp')
      expect(secondBody.refreshToken).toBeTruthy()

      api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
      const bodyRefresh = await api.root(
        'POST',
        api.apiPath('/auth/refresh'),
        { refreshToken: secondBody.refreshToken },
        { 'x-client-type': 'miniapp', 'x-device-id': api.deviceId },
      )
      expectOk(bodyRefresh, 'native refresh via body')
      expect(bodyOf<{ clientType?: string }>(bodyRefresh).data.clientType).toBe('miniapp')
    } finally {
      // 恢复 admin-web 登录态并清掉 miniapp 会话/行 —— 后续用例按 (user, device) 断言
      // 「恰一行现役」，miniapp 残留会让断言变成 2 行。
      api.setAuth(originalTokens)
      if (savedCookie === undefined) {
        api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
      } else {
        api.setCookie(WalnutAdminConstCookieKeys.RT_JTI, savedCookie)
      }

      await authSessionService.revokeSession(fixture.userId, api.deviceId, nativeSid)
      await api.pgDataSource.query(
        `UPDATE auth_refresh_token SET revoked = true
          WHERE user_id = $1 AND device_id = $2 AND client_type = 'miniapp' AND revoked = false`,
        [fixture.userId, api.deviceId],
      )
    }
  })

  it('session-revoke-disconnects-socket：真实 Nest 事件链 → 对应 sid 的 socket 被主动断开', async () => {
    const socketService = app.get(SocketService)
    // 用不存在的假 sid：撤的是空键（不影响 api 的现役会话），但事件链与「按 sid 精确断开」
    // 的匹配口径与真实撤销完全一致。
    const fakeSid = 'abcdefabcdefabcdefabcdefabcdef12'
    const previousNamespace = socketService.socket

    const matching = {
      data: {
        userId: fixture.userId,
        deviceId: api.deviceId,
        fingerprint: 'p2-fp',
        sid: fakeSid,
      },
      emit: vi.fn(),
      disconnect: vi.fn(),
    }
    const otherSession = {
      data: {
        userId: fixture.userId,
        deviceId: api.deviceId,
        fingerprint: 'p2-fp-2',
        sid: 'ffffffffffffffffffffffffffffffff',
      },
      emit: vi.fn(),
      disconnect: vi.fn(),
    }

    socketService.socket = {
      sockets: new Map([
        ['s1', matching],
        ['s2', otherSession],
      ]),
    } as never

    try {
      // 只删一个不存在的会话键也足够触发事件（事件在撤销出口发出，不依赖键命中）；
      // 用真实 AuthSessionService 走 Nest 的 EventEmitter2 → SocketService 订阅者链。
      await app.get(AuthSessionService).revokeSession(fixture.userId, api.deviceId, fakeSid)

      expect(matching.disconnect).toHaveBeenCalledExactlyOnceWith(true)
      expect(matching.emit).toHaveBeenCalledOnce()
      expect(otherSession.disconnect).not.toHaveBeenCalled()
    } finally {
      socketService.socket = previousNamespace
    }
  })

  it('mfa-client-context-before-rotation：非法 x-client-type → 40099，RT 行/cookie/ticket 均不被消费', async () => {
    const tokens = api.getAuth()
    if (tokens === null) throw new Error('api must be logged in')
    const payload = decodePayload(tokens.accessToken)
    const sid = String(payload.sid)

    const rowsBefore: Array<{ jti: string }> = await api.pgDataSource.query(
      'SELECT jti FROM auth_refresh_token WHERE user_id = $1 AND device_id = $2 AND revoked = false',
      [fixture.userId, api.deviceId],
    )
    const cookieBefore = api.getCookie(WalnutAdminConstCookieKeys.RT_JTI)
    await mfaCache.setVerificationTicket(fixture.userId, api.deviceId, sid)

    // 非法端声明必须在 write leg 之前失败：否则 RT 已轮换、新 jti 已回种 cookie，
    // 客户端却拿到 40099（原生端尤其致命 —— body 没有新 jti）。
    const invalid = await api.root(
      'POST',
      api.apiPath('/auth/mfa/verify'),
      { trusted: false },
      { 'x-client-type': 'smart-fridge' },
    )
    expect(bodyOf(invalid).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)
    expect(api.getCookie(WalnutAdminConstCookieKeys.RT_JTI)).toBe(cookieBefore)

    const rowsAfter: Array<{ jti: string }> = await api.pgDataSource.query(
      'SELECT jti FROM auth_refresh_token WHERE user_id = $1 AND device_id = $2 AND revoked = false',
      [fixture.userId, api.deviceId],
    )
    expect(rowsAfter.map((row) => row.jti)).toEqual(rowsBefore.map((row) => row.jti))

    // ticket 也未被消费 —— 同一 ticket 稍后仍能完成验证（若先后顺序反了，这里必 40115）
    const valid = await api.root('POST', api.apiPath('/auth/mfa/verify'), { trusted: false })
    expectOk(valid, 'mfa verify with untouched ticket')
    api.setAuth({
      ...tokens,
      accessToken: bodyOf<{ accessToken: string }>(valid).data.accessToken,
    })

    // 另两个 verify 端点同判据：非法端 → 40099（而不是走到服务层的 40000 / 40401）
    const totpInvalid = await api.root(
      'POST',
      api.apiPath('/system/user/mfa/totp/verify'),
      { code: '000000', trusted: false },
      { 'x-client-type': 'smart-fridge' },
    )
    expect(bodyOf(totpInvalid).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)

    const webauthnInvalid = await api.root(
      'POST',
      api.apiPath('/system/user/mfa/webauthn/authenticate/verify'),
      {
        trusted: false,
        response: { id: 'p2-probe', rawId: 'p2-probe', type: 'public-key', response: {} },
      },
      { 'x-client-type': 'smart-fridge' },
    )
    expect(bodyOf(webauthnInvalid).code).toBe(
      WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
    )
  })

  it('refresh-session-consistency：RT 行 session_id 与 RT JWT sid 一致，刷新后仍一致', async () => {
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

    // 大写 UUID 不能绕过（IsUUID 不敏感、PG 会归一）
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

  it('revokes-old-at-on-role-change：清空角色后旧 AT 下一次请求 → 40120', async () => {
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

  it('first-setup：bind 真码 → ticket → /auth/mfa/verify 成功（不预置 ticket）', async () => {
    // 同一设备换用户登录：先清本客户端的 auth，否则请求层会按旧会话签双因子（40112）
    clientB.setAuth(null)
    clientB.setAuth(await performHttpOpaqueLogin(clientB, app, firstSetupFixture))

    // 登录态签名自检（MFAFree 端点）：失败会在这里暴露，而不是在 bind
    const probe = await clientB.root('GET', clientB.apiPath('/auth/mfa/status'))
    expectOk(probe, 'mfa status probe after first-setup login')

    // 首绑要求 MFA_ENROLL 再认证 ticket（旧口令或 OTP）；start 只验、bind 写因子前消费
    const enrollTicket = await obtainOpaqueReauthTicket(clientB, app, firstSetupFixture)

    const generated = await clientB.root(
      'POST',
      clientB.apiPath('/system/user/mfa/totp/generate'),
      {
        reauthToken: enrollTicket,
      },
    )
    expectOk(generated, 'totp generate for first setup')
    const { secret, totpId } = bodyOf<{ secret: string; totpId: string }>(generated).data

    const bind = await clientB.root('POST', clientB.apiPath('/system/user/mfa/totp/bind'), {
      name: 'p0-first-setup',
      code: await generate({ strategy: 'totp', secret }),
      tempTotpId: totpId,
      reauthToken: enrollTicket,
    })
    expectOk(bind, 'totp bind for first setup')

    // 收口：独立 TOTP verify 端点用**真实 secret** 走一遍（与 bind 同一份 secret
    // 现算码；不依赖 /auth/mfa/verify 的 ticket 收尾，证明因子通道本身可用）。
    // bind 已认领当前时间步（绑定码不可重放），这里清掉本用户防重放键以便同时间步验证。
    await clientB.cleanupWalnutCacheKeys(`AUTH:MFA:TOTP_STEP:${firstSetupFixture.userId}`)
    const totpVerify = await clientB.root('POST', clientB.apiPath('/system/user/mfa/totp/verify'), {
      code: await generate({ strategy: 'totp', secret }),
      trusted: false,
    })
    expectOk(totpVerify, 'totp verify with real secret')
    const totpAt = bodyOf<{ accessToken: string }>(totpVerify).data.accessToken
    clientB.setAuth({ ...clientB.getAuth()!, accessToken: totpAt })

    // bind 成功签发 ticket（首次开启）；verify 消费 ticket 后返回新 AT/RT
    const verified = await clientB.root('POST', clientB.apiPath('/auth/mfa/verify'), {
      trusted: false,
    })
    expectOk(verified, 'mfa verify after first setup bind')
    const newAt = bodyOf<{ accessToken: string }>(verified).data.accessToken
    clientB.setAuth({ ...clientB.getAuth()!, accessToken: newAt })
  })

  it('mfa-rt-reuse：旧 jti 打 MFA 端点触发 reuse 撤销（与 refresh 同口径 40124）', async () => {
    const tokens = api.getAuth()
    if (tokens === null) throw new Error('api must be logged in')
    const sid = String(decodePayload(tokens.accessToken).sid)

    // cookie 值是 signed cookie（`s:<jti>.<sig>` 的 URL 编码），不能直接当 jti 查库
    // —— 现役行的 raw jti 从数据库取。
    const activeRows = async () => {
      const rows: Array<{ jti: string }> = await api.pgDataSource.query(
        'SELECT jti FROM auth_refresh_token WHERE user_id = $1 AND device_id = $2 AND revoked = false',
        [fixture.userId, api.deviceId],
      )
      return rows
    }

    const before = await activeRows()
    expect(before).toHaveLength(1)
    const oldJti = before[0]!.jti

    const refreshed = await api.root('POST', api.apiPath('/auth/refresh'))
    expectOk(refreshed, 'refresh before mfa reuse probe')
    api.setAuth({
      ...tokens,
      accessToken: bodyOf<{ accessToken: string }>(refreshed).data.accessToken,
    })

    const after = await activeRows()
    expect(after).toHaveLength(1)
    const successorJti = after[0]!.jti
    expect(successorJti).not.toBe(oldJti)

    // 轮换旧 jti 的 reuse 判据是「后继现役行的年龄 > 宽限期（10s）」；把 created_at
    // 推远 1 分钟，等价于真实场景里客户端拿着旧 jti 过了很久再来，避免测试 sleep。
    await api.pgDataSource.query(
      "UPDATE auth_refresh_token SET created_at = now() - interval '1 minute' WHERE jti = $1",
      [successorJti],
    )

    // MFA 端点没有 JwtRefreshGuard —— 旧实现只在事务内打 rt_reuse_detected_in_tx 然后
    // 抛 40124，撤销写入随事务回滚消失。入口闸（AuthRefreshEntryGuard）必须在事务外
    // 完成与 refresh 完全相同的撤销。
    api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
    const reuse = await api.root(
      'POST',
      api.apiPath('/auth/mfa/verify'),
      { trusted: false },
      {
        'x-client-type': 'admin-web',
        'x-refresh-token': oldJti,
        'x-device-id': api.deviceId,
      },
    )
    expect(bodyOf(reuse).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED)

    const active: Array<{ jti: string }> = await api.pgDataSource.query(
      'SELECT jti FROM auth_refresh_token WHERE user_id = $1 AND device_id = $2 AND revoked = false',
      [fixture.userId, api.deviceId],
    )
    expect(active).toHaveLength(0)

    // 会话键也被删（不是只撤 RT）：旧 AT 下一次请求即 40101
    const sessionRecord = await app
      .get(AuthSessionService)
      .getAuthSessionRecord(fixture.userId, api.deviceId, sid)
    expect(sessionRecord).toBeNull()
  })

  it('otp-single-use-and-keys-permission：同一码第二次使用 → 40000；visitor /auth/keys → 40105', async () => {
    restoreSettings = await overrideAppSettings(app, {
      [OTP_EMAIL_SETTING_KEY]: JSON.stringify({
        authEnable: 1,
        sendEnable: 1,
        newUserSignup: 1,
        adminSignup: 1,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 10,
        sendTtl: 600,
      }),
    })

    // 共享 OTP 入口不再自动建 admin 账号；这里预置一个 admin realm 的 visitor 用户，
    // 保留「同一码第二次使用 → 40000 / visitor 访问 /auth/keys → 40105」的回归断言。
    const identityShared = app.get(SysUserIdentitySharedService)
    const userShared = app.get(SysUserSharedService)
    const otpUser = await userShared.createForAuthUser(
      { userName: `otp-${seed8}` },
      api.pgDataSource.manager,
    )
    await identityShared.createIdentity(otpUser.id, 'emailAddress', 'login', otpIdentifier)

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
    // 再种 verified 缓存，让请求真正走到 /auth/keys 的权限守卫（断言 40105）。
    const otpUserId = String(payload.userId)
    await api.pgDataSource.query('UPDATE sys_user SET mfa_setup = true WHERE id = $1', [otpUserId])
    const refreshed = await anonClient.root('POST', anonClient.apiPath('/auth/refresh'))
    expectOk(refreshed, 'refresh otp user after mfa_setup update')
    anonClient.setAuth({
      ...anonClient.getAuth()!,
      accessToken: bodyOf<{ accessToken: string }>(refreshed).data.accessToken,
    })
    await mfaCache.setVerifiedCache(
      otpUserId,
      anonClient.deviceId,
      String(decodePayload(anonClient.getAuth()!.accessToken).sid),
    )

    // 未被授予 app:shared:vendor:keys 的 visitor 访问 vendor key 端点 → 权限守卫 40105
    const keys = await anonClient.root('GET', anonClient.apiPath('/auth/keys'))
    expect(bodyOf(keys).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
  })

  it('B2 otp-app-entry-before-consume：miniapp OTP verify（无码）→ 40000，且不建 user/identity', async () => {
    // B2 起 /auth/otp/{send,verify} 对 miniapp / mobile-app 放行（app realm 入口）；
    // 入口仍先于 OtpStrategy 的验码 / validateIdentity —— 无码请求不会建号。
    const identifier = `p1-otp-gate-${seed8}@example.com`

    const beforeUsers: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )

    const res = await otpGateClient.anon('POST', otpGateClient.apiPath('/auth/otp/verify'), {
      type: 'email',
      identifier,
      verifyCode: '000000',
      // body 声明（AuthContextMiddleware 解析 body.clientType；避免自定义 header 影响签名）
      clientType: 'miniapp',
    })
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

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

  it('真实 PG：findByIds 按入参顺序返回（roleNames[0] 稳定）', async () => {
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

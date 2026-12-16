import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import {
  AuthRefreshSharedService,
  AuthSessionService,
  AuthSharedService,
} from '@walnut-server/auth'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { SysUserRepositoryService, SysUserSharedService } from '@walnut-server/identity'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * 会话管理 API（真实 HTTP 全链）。
 * 覆盖：
 * `GET /auth/sessions`：当前用户现役会话可见、`current=true`、realm/clientType 落地、clientType 过滤；
 * `POST /auth/sessions/revoke-all`：`keepCurrent=true` 保留当前会话（旧 AT 仍可用），`keepCurrent=false` 全端登出后旧 AT 下一次请求即 40101（不等 AT 过期）。
 * 策略 / 绝对上限 / reuse detection 的分支在 `refresh.reuse.spec.ts` 与 `client-policy.service.spec.ts` 用本地 fixture 覆盖（需要精确构造 RT 行时间戳，放在 HTTP 层反而会引入对时序的赌注）。
 */

interface SessionItem {
  sid: string | null
  deviceId: string
  clientType: string
  realm: string
  current: boolean
  absoluteExpiresAt: string | null
}

describe('P1 会话管理：list / revoke-all（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let fixture: WalnutRootUserFixture | null = null

  const seed8 = randomUUID().slice(0, 8)
  /** N1 重登后的 web jti（N2 用 header 通道刷新，避免手工构造签名 cookie） */
  let webJtiForN2 = ''

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)

    fixture = await registerRootUserFixture(app, api.pgDataSource, `auth-p1-${seed8}`)

    // MFA verify 的「已启用类型数 ≥ methodsRequiredCount」判据需要真实因子行
    // （authz-p0 同款 probe；备用码/secret 不参与本 spec 的轮换路径）
    await api.pgDataSource.query(
      'INSERT INTO sys_user_mfa (user_id, type, device_id, name) VALUES ($1, $2, $3, $4)',
      [fixture.userId, 'totp', api.deviceId, 'auth-p1-probe'],
    )

    const tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)
  })

  afterAll(async () => {
    if (fixture !== null) {
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await cleanupRootUserFixture(api.pgDataSource, fixture)
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
      await api.cleanupWalnutCacheKeys(seed8, api.deviceId, fixture.userId)
    }
    await app?.close()
  })

  it('GET /auth/sessions 返回当前会话（current=true，clientType=admin-web，realm=admin）', async () => {
    const res = await api.root('GET', api.apiPath('/auth/sessions'))
    expectOk(res, 'list own sessions')

    const data = bodyOf<{ items: SessionItem[] }>(res).data
    expect(data.items.length).toBeGreaterThan(0)

    const current = data.items.filter((item) => item.current)
    expect(current).toHaveLength(1)
    expect(current[0]).toMatchObject({
      deviceId: api.deviceId,
      clientType: 'admin-web',
      realm: 'admin',
    })
    // 列表返回 PG uuid 形态（带连字符）；会话键/JWT sid 是无连字符的 32 hex，
    // 两者在 AuthSessionService.getCacheKey 内归一。
    expect(current[0]?.sid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    )
  })

  it('GET /auth/sessions?clientType=miniapp 过滤为空（不泄漏其他端会话）', async () => {
    const res = await api.root('GET', api.apiPath('/auth/sessions?clientType=miniapp'))
    expectOk(res, 'list sessions filtered by clientType')

    expect(bodyOf<{ items: SessionItem[] }>(res).data.items).toEqual([])
  })

  it('同设备跨端：miniapp + admin-web 并存；按 sid 踢 miniapp 不影响 admin-web（P1-5）', async () => {
    // 端侧登录尚未提供第二个 HTTP 登录入口 —— 这里直接落一条同设备 miniapp
    // RT 行（admin realm 合法原生端，等价于 miniapp 登录的存储形态），验证
    // 唯一索引 / 会话列表 / 按 sid 精确踢。
    const nativeSid = randomUUID()
    await api.pgDataSource.query(
      `INSERT INTO auth_refresh_token
         (jti, user_id, device_id, encrypted_token, expired_at, session_id, client_type, realm, absolute_expires_at)
       VALUES ($1, $2, $3, 'enc-simulated', now() + interval '1 hour', $4, 'miniapp', 'admin', now() + interval '7 days')`,
      [`p1-native-${randomUUID()}`, fixture!.userId, api.deviceId, nativeSid],
    )

    const list = await api.root('GET', api.apiPath('/auth/sessions'))
    const items = bodyOf<{ items: SessionItem[] }>(list).data.items
    expect(items).toHaveLength(2)
    expect(new Set(items.map((item) => item.clientType))).toEqual(new Set(['admin-web', 'miniapp']))

    const native = items.find((item) => item.clientType === 'miniapp')!
    expect(native.sid).toBe(nativeSid)
    const removed = await api.root(
      'DELETE',
      api.apiPath(`/auth/sessions/${encodeURIComponent(native.sid!)}`),
    )
    expectOk(removed, 'revoke miniapp session by sid')

    // admin-web 的会话不受影响
    expectOk(await api.root('GET', api.apiPath('/auth/permissions')), 'admin-web still alive')

    const after = await api.root('GET', api.apiPath('/auth/sessions'))
    const remaining = bodyOf<{ items: SessionItem[] }>(after).data.items
    expect(remaining).toHaveLength(1)
    expect(remaining[0]?.clientType).toBe('admin-web')
    expect(remaining[0]?.current).toBe(true)
  })

  it('N1 同设备重登只影响本端：不劫持 miniapp 行、B 仍可刷新（登录不 revive）', async () => {
    const refreshShared = app.get(AuthRefreshSharedService)
    const { sessionId: nativeSid } = await app
      .get(AuthSessionService)
      .createAuthSession(fixture!.userId, api.deviceId, undefined, {
        realm: 'admin',
        clientType: 'miniapp',
      })

    try {
      // 在同设备造一条 miniapp RT 行（admin realm 合法原生端；比 web 行更新）
      const nativeJti = await refreshShared.generateRefreshToken(
        fixture!.userId,
        api.deviceId,
        nativeSid,
        undefined,
        { clientType: 'miniapp', realm: 'admin' },
      )

      // B 先刷新一次，确保它就是「同设备最新行」；header 通道要求临时移走 web RT cookie
      // （cookie 优先于 header，否则会刷到 web 会话）
      const webCookie = api.getCookie(WalnutAdminConstCookieKeys.RT_JTI)!
      api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
      let bFirst
      try {
        bFirst = await api.root('POST', api.apiPath('/auth/refresh'), undefined, {
          'x-client-type': 'miniapp',
          'x-refresh-token': nativeJti,
          'x-device-id': api.deviceId,
        })
      } finally {
        api.setCookie(WalnutAdminConstCookieKeys.RT_JTI, webCookie)
      }
      expectOk(bFirst, 'miniapp refresh before web re-login')
      const nativeJti2 = bodyOf<{ refreshToken?: string }>(bFirst).data.refreshToken!
      expect(nativeJti2).toBeTruthy()

      const selectBNow = async () =>
        api.pgDataSource.query<Array<Record<string, unknown>>>(
          `SELECT jti, client_type, session_id, revoked
             FROM auth_refresh_token
            WHERE user_id = $1 AND device_id = $2 AND client_type = 'miniapp' AND revoked = false`,
          [fixture!.userId, api.deviceId],
        )
      const bBefore = await selectBNow()
      expect(bBefore).toHaveLength(1)

      // web 登出 → 同设备 web 重登（此时「任意端最新行」是 miniapp 行 B）
      expectOk(await api.root('POST', api.apiPath('/auth/signout')), 'web signout')

      // HTTP 重登需要完整签名握手；这里直接走登录服务（同一 device / 同一生成链），
      // 验证「同设备重登不碰另一端行」：登录一律 INSERT 新 web 行，不 revive 任何历史行。
      const user = await app.get(SysUserRepositoryService).findUserByUserId(fixture!.userId)
      const payload = await app
        .get(SysUserSharedService)
        .getAccessTokenPayloadWhenUserExisted(user!, api.deviceId)
      const tokens = await app.get(AuthSharedService).generateAuthTokens(payload, api.deviceId)
      api.setAuth({
        userId: fixture!.userId,
        userName: fixture!.userName,
        accessToken: tokens.accessToken,
        sessionKey: tokens.authSessionKey,
      })
      webJtiForN2 = tokens.refreshTokenJti
      // signout 清了设备级 MFA verified 缓存，重登后补回（后续 keepCurrent 需要过 MFA guard）
      await api.seedMfaVerifiedCache(fixture!.userId)

      const bAfter = await selectBNow()
      expect(bAfter).toEqual(bBefore)
      expect(bAfter[0]?.client_type).toBe('miniapp')
      expect(bAfter[0]?.session_id).toBe(bBefore[0]?.session_id)

      // B 仍可正常刷新（未被改写成 web / 未被撤销）
      api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
      const bSecond = await api.root('POST', api.apiPath('/auth/refresh'), undefined, {
        'x-client-type': 'miniapp',
        'x-refresh-token': nativeJti2,
        'x-device-id': api.deviceId,
      })
      expectOk(bSecond, 'miniapp refresh after web re-login')
      // B 响应会回种 B 的 cookie；清掉，后续用 web jti header
      api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
    } finally {
      // 失败路径也必须清掉本用例创建的 miniapp 行：残留会让 N2 的
      // generateRefreshToken 撞 40109（DuplicateSignIn），级联污染 keepCurrent 断言。
      await api.pgDataSource.query(
        "DELETE FROM auth_refresh_token WHERE user_id = $1 AND device_id = $2 AND client_type = 'miniapp'",
        [fixture!.userId, api.deviceId],
      )
    }
  })

  it('N2 绝对过期只撤该端：miniapp 到点 → 40123，admin-web 仍可刷新', async () => {
    const refreshShared = app.get(AuthRefreshSharedService)
    const { sessionId: nativeSid } = await app
      .get(AuthSessionService)
      .createAuthSession(fixture!.userId, api.deviceId, undefined, {
        realm: 'admin',
        clientType: 'miniapp',
      })

    try {
      const nativeJti = await refreshShared.generateRefreshToken(
        fixture!.userId,
        api.deviceId,
        nativeSid,
        undefined,
        {
          clientType: 'miniapp',
          realm: 'admin',
          absoluteExpiresAt: new Date(Date.now() - 1_000),
        },
      )

      api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
      const expired = await api.root('POST', api.apiPath('/auth/refresh'), undefined, {
        'x-client-type': 'miniapp',
        'x-refresh-token': nativeJti,
        'x-device-id': api.deviceId,
      })
      expect(bodyOf(expired).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
      )

      // 只撤 miniapp 端（同设备 admin-web 现役行仍在）
      const status: Array<{ client_type: string; revoked: boolean; revoke_reason: string | null }> =
        await api.pgDataSource.query(
          `SELECT client_type, revoked, revoke_reason
             FROM auth_refresh_token
            WHERE user_id = $1 AND device_id = $2
            ORDER BY created_at DESC`,
          [fixture!.userId, api.deviceId],
        )
      expect(
        status.find((row) => row.client_type === 'miniapp')?.revoked,
        'miniapp row must be revoked',
      ).toBe(true)
      expect(
        status.filter((row) => row.client_type === 'admin-web' && !row.revoked),
        'admin-web active row must survive',
      ).toHaveLength(1)

      // admin-web 行仍可刷新。浏览器行只认签名 RT cookie，而本用例的 web 会话是
      // 服务层直接签发（没有可用的 signed cookie），这里改在服务层验证「行仍现役、
      // 令牌可解出」，通道限制本身由 refresh-rotation.api-spec 覆盖。
      await expect(refreshShared.getTokenByJti(webJtiForN2)).resolves.toBeTruthy()
    } finally {
      // 失败路径同样清理：miniapp 现役行残留会污染 keepCurrent 的 revoked=0 断言。
      await api.pgDataSource.query(
        "DELETE FROM auth_refresh_token WHERE user_id = $1 AND device_id = $2 AND client_type = 'miniapp'",
        [fixture!.userId, api.deviceId],
      )
    }
  })

  it('revoke-all keepCurrent=true：保留当前会话，旧 AT 继续可用', async () => {
    const revoke = await api.root('POST', api.apiPath('/auth/sessions/revoke-all'), {
      keepCurrent: true,
    })
    expectOk(revoke, 'revoke-all keepCurrent')
    expect(bodyOf<{ revoked: number }>(revoke).data.revoked).toBe(0)

    const permissions = await api.root('GET', api.apiPath('/auth/permissions'))
    expectOk(permissions, 'permissions after keepCurrent revoke-all')
  })

  it('revoke-all keepCurrent=false：全端登出，旧 AT 下一次请求即 40101', async () => {
    const revoke = await api.root('POST', api.apiPath('/auth/sessions/revoke-all'), {
      keepCurrent: false,
    })
    expectOk(revoke, 'revoke-all all')
    expect(bodyOf<{ revoked: number }>(revoke).data.revoked).toBeGreaterThan(0)

    const permissions = await api.root('GET', api.apiPath('/auth/permissions'))
    expect(bodyOf(permissions).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
  })
})

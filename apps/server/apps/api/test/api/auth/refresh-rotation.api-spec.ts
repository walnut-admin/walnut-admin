import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutApiClient, WalnutAuthTokens } from '../helpers/api-client'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { AuthClientPolicyService } from '@walnut-server/auth'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient as WalnutApiClientClass } from '../helpers/api-client'
import { performHttpOpaqueLogin, registerRootUserFixture } from '../helpers/auth-login'
import { decodeJwtPayload } from '../helpers/client-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * F 段：刷新/轮换的通道与拒绝矩阵（真实 HTTP + PG/Redis）。
 * 覆盖 `database-and-api-changes.md` §5.4 的 HTTP 层缺口与 §3.2 的三通道语义：
 * cookie → `x-refresh-token` header → `body.refreshToken` 三条通道同一套轮换（revoke-and-insert；浏览器端新 jti 只走 Set-Cookie）；
 * 端策略 `status=false` → 40122，且刷新失败**不产生**撤销副作用；
 * RT 行与请求设备不一致 / 无 RT cookie → 40102；
 * 绝对上限 → 40123（只撤该端 RT + 删该 sid 会话键，旧 AT 下一次请求 40101）；
 * 轮换旧 jti 在宽限期外重放 → 40124（撤该设备全部 RT + 会话，后续刷新 40102）。
 * 40120（授权版本竞态）不在这里造：需要「读角色 → 并发 bump → 复读」的确定性窗口，只能靠单测/注入，HTTP 层硬造等于赌时序（`refresh.shared.service` 的两次 av 读已有单测覆盖）。40121 的强制开关用例见 `client-account.api-spec.ts`。
 */

describe('F 段：刷新/轮换三通道 + 40122/40123/40124（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  /** 主设备：登录 / 轮换 / 单端撤销 */
  let api: WalnutApiClient
  /** 第二设备：无 RT cookie 基线与「设备不匹配」负路径 */
  let other: WalnutApiClient
  let fixture: WalnutRootUserFixture

  const seed8 = randomUUID().slice(0, 8)
  const deviceIds: string[] = []

  function sessionKey(sid: string): string {
    return `${WalnutAdminConstAppCacheKeys.AUTH_SESSIONS}:${fixture.userId}:${api.deviceId}:${sid}`
  }

  function policy(): AuthClientPolicyService {
    return app.get(AuthClientPolicyService)
  }

  async function login(client: WalnutApiClient = api): Promise<WalnutAuthTokens> {
    // 同设备重复登录的判据是「存在未撤销 RT 行」（40109）：先走真实登出收尾既有会话；
    // cookie 已丢/行已撤销时 signout 也会 40102，此时按 SQL 收敛，只服务于测试前置。
    if (client.getAuth() !== null) {
      const res = await client.root('POST', client.apiPath('/auth/signout'))
      if (bodyOf(res).code !== 20000) {
        await client.pgDataSource.query(
          `UPDATE auth_refresh_token SET revoked = true
            WHERE user_id = $1 AND device_id = $2 AND revoked = false`,
          [fixture.userId, client.deviceId],
        )
      }
    }
    client.setAuth(null)
    const tokens = await performHttpOpaqueLogin(client, app, fixture)
    client.setAuth(tokens)
    await client.seedMfaVerifiedCache(fixture.userId)
    return tokens
  }

  async function activeRows(client: WalnutApiClient = api) {
    return client.pgDataSource.query<Array<{ jti: string }>>(
      `SELECT jti FROM auth_refresh_token
        WHERE user_id = $1 AND device_id = $2 AND revoked = false`,
      [fixture.userId, client.deviceId],
    )
  }

  async function setAdminWebPolicy(patch: { status?: boolean }): Promise<void> {
    await api.pgDataSource.query(
      'UPDATE auth_client_policy SET status = COALESCE($2, status) WHERE client_type = $1',
      ['admin-web', patch.status ?? null],
    )
    policy().invalidate()
  }

  afterAll(async () => {
    if (api !== undefined) {
      await setAdminWebPolicy({ status: true })
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
        deviceIds,
      ])
      await api.cleanupWalnutCacheKeys(seed8, ...deviceIds, fixture.userId)
    }
    await app?.close()
  })

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClientClass.create(app)
    other = await WalnutApiClientClass.create(app)
    deviceIds.push(api.deviceId, other.deviceId)

    fixture = await registerRootUserFixture(app, api.pgDataSource, `refresh-${seed8}`)
    await login()
  })

  it('cookie 通道：浏览器刷新 20000，新 jti 只在 Set-Cookie，行级 revoke-and-insert', async () => {
    const rowsBefore = await activeRows()
    expect(rowsBefore).toHaveLength(1)
    const oldJti = rowsBefore[0]!.jti

    const res = await api.root('POST', api.apiPath('/auth/refresh'))
    expectOk(res, 'refresh via cookie')

    const data = bodyOf<{ clientType?: string; refreshToken?: string | null }>(res).data
    expect(data.clientType).toBe('admin-web')
    // 浏览器端响应体里**没有这个键**（不是 `refreshToken: null`）
    expect(Object.hasOwn(data, 'refreshToken')).toBe(false)

    const rowsAfter = await activeRows()
    expect(rowsAfter).toHaveLength(1)
    expect(rowsAfter[0]?.jti).not.toBe(oldJti)

    const setCookies = res.headers['set-cookie'] as unknown as string[] | undefined
    const rtCookie = setCookies?.find((raw) => raw.startsWith('__Host-RT_JTI='))
    expect(rtCookie).toBeTruthy()

    const oldRow: Array<{ revoked: boolean; revoke_reason: string | null }> =
      await api.pgDataSource.query(
        'SELECT revoked, revoke_reason FROM auth_refresh_token WHERE jti = $1',
        [oldJti],
      )
    expect(oldRow).toEqual([{ revoked: true, revoke_reason: 'rotate' }])
  })

  it('P1-8 CSRF：跨站 Origin 的 refresh / signout → 40000，RT 行保持现役', async () => {
    const [before] = await activeRows()
    if (before === undefined) throw new Error('active RT row missing')

    const crossRefresh = await api.anonWithHeaders(
      'POST',
      api.apiPath('/auth/refresh'),
      undefined,
      { Origin: 'https://evil.example.com' },
    )
    expect(bodyOf(crossRefresh).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    const crossSignout = await api.anonWithHeaders(
      'POST',
      api.apiPath('/auth/signout'),
      undefined,
      { Origin: 'https://evil.example.com' },
    )
    expect(bodyOf(crossSignout).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    // 两道闸都在 guard 层：既不轮换，也不撤销
    expect(await activeRows()).toEqual([before])
  })

  it('header 通道：x-refresh-token + x-device-id 轮换成功，旧行 revoked=rotate', async () => {
    const [before] = await activeRows()
    if (before === undefined) throw new Error('active RT row missing')

    api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
    const res = await api.root('POST', api.apiPath('/auth/refresh'), undefined, {
      'x-refresh-token': before.jti,
      'x-device-id': api.deviceId,
    })
    expectOk(res, 'refresh via header')
    expect(bodyOf<{ clientType?: string }>(res).data.clientType).toBe('admin-web')
    // 响应仍回种 cookie（浏览器端），body 不带 jti（键整体不出现）
    expect(Object.hasOwn(bodyOf<Record<string, unknown>>(res).data, 'refreshToken')).toBe(false)

    const active = await activeRows()
    expect(active).toHaveLength(1)
    expect(active[0]?.jti).not.toBe(before.jti)
    const revoked: Array<{ revoke_reason: string | null }> = await api.pgDataSource.query(
      'SELECT revoke_reason FROM auth_refresh_token WHERE jti = $1',
      [before.jti],
    )
    expect(revoked).toEqual([{ revoke_reason: 'rotate' }])
  })

  it('P0-C：浏览器自报 miniapp —— 响应体仍不回 refreshToken（按 RT 行 client_type）', async () => {
    const [before] = await activeRows()
    if (before === undefined) throw new Error('active RT row missing')

    // 自报端不改变登录时写下的 RT 行 client_type（admin-web）；响应体判据只看行值
    api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
    const res = await api.root('POST', api.apiPath('/auth/refresh'), undefined, {
      'x-refresh-token': before.jti,
      'x-device-id': api.deviceId,
      'x-client-type': 'miniapp',
    })
    expectOk(res, 'refresh with declared miniapp')

    const data = bodyOf<{ clientType?: string; refreshToken?: string }>(res).data
    expect(data.clientType).toBe('admin-web')
    expect(Object.hasOwn(data, 'refreshToken')).toBe(false)

    const rows: Array<{ client_type: string; jti: string }> = await api.pgDataSource.query(
      `SELECT client_type, jti FROM auth_refresh_token
        WHERE user_id = $1 AND device_id = $2 AND revoked = false`,
      [fixture.userId, api.deviceId],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]?.client_type).toBe('admin-web')
    expect(rows[0]?.jti).not.toBe(before.jti)
  })

  it('body 通道：body.refreshToken 轮换成功（cookie 不在场时生效）', async () => {
    const [before] = await activeRows()
    if (before === undefined) throw new Error('active RT row missing')

    api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
    const res = await api.root('POST', api.apiPath('/auth/refresh'), {
      refreshToken: before.jti,
    })
    expectOk(res, 'refresh via body')

    const active = await activeRows()
    expect(active).toHaveLength(1)
    expect(active[0]?.jti).not.toBe(before.jti)
  })

  it('P1-5：signout 后同设备重登 —— 必须新 jti，旧 jti 不复活', async () => {
    const [before] = await activeRows()
    if (before === undefined) throw new Error('active RT row missing')

    expectOk(await api.root('POST', api.apiPath('/auth/signout')), 'signout before re-login')
    api.setAuth(null)

    const revokedBefore: Array<{ revoked: boolean; revoke_reason: string | null }> =
      await api.pgDataSource.query(
        'SELECT revoked, revoke_reason FROM auth_refresh_token WHERE jti = $1',
        [before.jti],
      )
    expect(revokedBefore[0]?.revoked).toBe(true)

    // 同设备（同 DEVICE_ID cookie）重新登录：登录链只 INSERT 新行，不再 revive 旧 jti
    const tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)

    const [after] = await activeRows()
    expect(after?.jti).toBeTruthy()
    expect(after?.jti).not.toBe(before.jti)

    // 旧 jti 仍是撤销行（撤销不可逆），拿它刷新只能 40102
    const revokedAfter: Array<{ revoked: boolean }> = await api.pgDataSource.query(
      'SELECT revoked FROM auth_refresh_token WHERE jti = $1',
      [before.jti],
    )
    expect(revokedAfter[0]?.revoked).toBe(true)

    // 去掉新会话的 RT cookie，强制走 x-refresh-token 通道提交旧 jti；
    // 用 finally 还原新会话的 cookie，避免后续用例在「无 RT」状态上误判。
    const liveRtCookie = api.getCookie(WalnutAdminConstCookieKeys.RT_JTI)
    api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
    try {
      const replay = await api.anonWithHeaders('POST', api.apiPath('/auth/refresh'), undefined, {
        'x-refresh-token': before.jti,
        'x-device-id': api.deviceId,
      })
      expect(bodyOf(replay).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
      )
    } finally {
      if (liveRtCookie !== undefined) {
        api.setCookie(WalnutAdminConstCookieKeys.RT_JTI, liveRtCookie)
      }
    }
  })

  it('端策略 status=false：刷新 → 40122，RT 行不被撤销（失败无副作用）', async () => {
    const before = await activeRows()
    expect(before).toHaveLength(1)

    await setAdminWebPolicy({ status: false })
    try {
      const res = await api.root('POST', api.apiPath('/auth/refresh'))
      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED)
      expect(await activeRows()).toEqual(before)
    } finally {
      await setAdminWebPolicy({ status: true })
    }

    // 恢复后可继续刷新（策略缓存已失效）
    expectOk(await api.root('POST', api.apiPath('/auth/refresh')), 'refresh after policy restore')
  })

  it('设备不匹配：持 A 设备的 jti 用 B 设备刷新 → 40102 且不撤销任何行', async () => {
    const [before] = await activeRows()
    if (before === undefined) throw new Error('active RT row missing')

    const rowsBeforeAll: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM auth_refresh_token WHERE user_id = $1',
      [fixture.userId],
    )

    // other 设备的 DEVICE_ID cookie 与 A 行不一致；jti 通道仍能取到 A 的行
    const res = await other.anonWithHeaders('POST', other.apiPath('/auth/refresh'), undefined, {
      'x-refresh-token': before.jti,
      'x-device-id': other.deviceId,
    })
    expect(bodyOf(res).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
    )

    expect(await activeRows()).toEqual([before])
    const rowsAfterAll: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM auth_refresh_token WHERE user_id = $1',
      [fixture.userId],
    )
    expect(rowsAfterAll).toEqual(rowsBeforeAll)
  })

  it('无 RT cookie / 无 header / 无 body（干净第二设备）→ 40102', async () => {
    const res = await other.anon('POST', other.apiPath('/auth/refresh'))
    expect(bodyOf(res).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
    )
  })

  it('绝对上限（40123）：只撤该端 RT + 删该 sid 会话键，旧 AT 下一次请求 40101', async () => {
    const tokens = await login()
    const sid = String(decodeJwtPayload(tokens.accessToken).sid)
    expect(await api.hasWalnutCacheKey(sessionKey(sid))).toBe(true)

    await api.pgDataSource.query(
      "UPDATE auth_refresh_token SET absolute_expires_at = now() - interval '1 second' WHERE user_id = $1 AND device_id = $2 AND revoked = false",
      [fixture.userId, api.deviceId],
    )

    const res = await api.root('POST', api.apiPath('/auth/refresh'))
    expect(bodyOf(res).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
    )

    const rows: Array<{ revoked: boolean; revoke_reason: string | null }> =
      await api.pgDataSource.query(
        'SELECT revoked, revoke_reason FROM auth_refresh_token WHERE user_id = $1 AND device_id = $2',
        [fixture.userId, api.deviceId],
      )
    expect(rows.every((row) => row.revoked)).toBe(true)
    expect(rows.some((row) => row.revoke_reason === 'versionUpgrade')).toBe(true)
    expect(await api.hasWalnutCacheKey(sessionKey(sid))).toBe(false)

    const stale = await api.root('GET', api.apiPath('/auth/permissions'))
    expect(bodyOf(stale).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
  })

  it('宽限期外重放旧 jti（40124）：撤该设备全部 RT + 会话，后续刷新 40102', async () => {
    const tokens = await login()
    const sid = String(decodeJwtPayload(tokens.accessToken).sid)

    // 留存轮换前的 signed cookie（签名绑定旧 jti，无法事后伪造）
    const oldCookie = api.getCookie(WalnutAdminConstCookieKeys.RT_JTI)
    if (oldCookie === undefined || oldCookie === '') {
      throw new Error('RT_JTI cookie missing before reuse probe')
    }

    expectOk(await api.root('POST', api.apiPath('/auth/refresh')), 'rotate before reuse')

    const [successor] = await activeRows()
    if (successor === undefined) throw new Error('successor RT row missing')

    // 把后继现役行的年龄推远 1 分钟（等价于「客户端过了宽限期才拿旧 jti 回来」），
    // 不 sleep、不赌时序 —— 与 authz-p0 的 MFA reuse 用例同款手法。
    await api.pgDataSource.query(
      "UPDATE auth_refresh_token SET created_at = now() - interval '1 minute' WHERE jti = $1",
      [successor.jti],
    )

    api.setCookie(WalnutAdminConstCookieKeys.RT_JTI, oldCookie)
    const replay = await api.root('POST', api.apiPath('/auth/refresh'))
    expect(bodyOf(replay).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED)

    const rows: Array<{ revoked: boolean; revoke_reason: string | null }> =
      await api.pgDataSource.query(
        'SELECT revoked, revoke_reason FROM auth_refresh_token WHERE user_id = $1 AND device_id = $2',
        [fixture.userId, api.deviceId],
      )
    expect(rows.every((row) => row.revoked)).toBe(true)
    expect(rows.some((row) => row.revoke_reason === 'userKickOther')).toBe(true)
    // 会话键同步删除（撤销走 runAfterCommit，用短轮询等钩子，不赌时序）
    const deadline = Date.now() + 5000
    while (Date.now() < deadline && (await api.hasWalnutCacheKey(sessionKey(sid)))) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    expect(await api.hasWalnutCacheKey(sessionKey(sid))).toBe(false)

    // 旧 AT 下一次请求 40101；旧 jti 再刷新 40102（已撤销行在 guard 层即死）
    const stale = await api.root('GET', api.apiPath('/auth/permissions'))
    expect(bodyOf(stale).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
    api.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
    const after = await api.anonWithHeaders(
      'POST',
      api.apiPath('/auth/refresh'),
      { refreshToken: successor.jti },
      { 'x-device-id': api.deviceId },
    )
    expect(bodyOf(after).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
    )
  })
})

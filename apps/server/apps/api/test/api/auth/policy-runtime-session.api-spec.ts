import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutApiClient, WalnutAuthTokens } from '../helpers/api-client'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { PolicyCenterRuntimeCache } from '@walnut-server/auth'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient as WalnutApiClientClass } from '../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { clearThrottlerState, createApiApp } from '../helpers/create-api-app'

/**
 * auth.session.runtime 在真实 HTTP 刷新链上的消费：
 * - 默认 / observe 候选 reuseGraceSeconds=0 不生效（2s 后重放旧 jti 仍走 40102 墓碑）；
 * - enforce 0 后同一重放立即 40124（撤销该端会话）；
 * - 策略值边界 301s / 366d 被 API 拒绝；observe 切换经真实 Policy Center API 完成。
 */

const KEY = 'auth.session.runtime'
const CODE = WalnutAdminConstAppResponseCode
const REASON = 'policy runtime session api test'

describe('auth.session.runtime · 刷新链 reuseGraceSeconds（真实 HTTP + PG/Redis）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let fixture: WalnutRootUserFixture

  const seed8 = randomUUID().slice(0, 8)
  const deviceIds: string[] = []

  function pg() {
    return api.pgDataSource
  }

  async function cleanupPolicyState(): Promise<void> {
    await pg().query('DELETE FROM sys_policy_revision WHERE policy_key = $1', [KEY])
    await pg().query('DELETE FROM sys_policy_mode WHERE policy_key = $1', [KEY])
    await pg().query('DELETE FROM sys_policy_value WHERE policy_key = $1', [KEY])
    app.get(PolicyCenterRuntimeCache).clear()
  }

  async function login(): Promise<WalnutAuthTokens> {
    if (api.getAuth() !== null) {
      const res = await api.root('POST', api.apiPath('/auth/signout'))
      if (bodyOf(res).code !== CODE.SUCCESS) {
        await pg().query(
          `UPDATE auth_refresh_token SET revoked = true
            WHERE user_id = $1 AND device_id = $2 AND revoked = false`,
          [fixture.userId, api.deviceId],
        )
      }
    }
    api.setAuth(null)
    const tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)
    return tokens
  }

  async function activeRows() {
    return pg().query<Array<{ jti: string; revoked: boolean; revoke_reason: string | null }>>(
      `SELECT jti, revoked, revoke_reason FROM auth_refresh_token
        WHERE user_id = $1 AND device_id = $2 AND revoked = false`,
      [fixture.userId, api.deviceId],
    )
  }

  async function patchValue(body: Record<string, unknown>, expectedVersion: number) {
    return api.root('PATCH', api.apiPath('/system/policy-center/app-settings'), {
      key: KEY,
      ...body,
      expectedVersion,
      reason: REASON,
    })
  }

  async function patchMode(mode: 'observe' | 'enforce', expectedVersion: number) {
    return api.root('PATCH', api.apiPath('/system/policy-center/modes'), {
      policyKey: KEY,
      mode,
      ...(mode === 'observe' ? { expiresAt: new Date(Date.now() + 3_600_000).toISOString() } : {}),
      expectedVersion,
      reason: REASON,
    })
  }

  async function setSuccessorAgeMs(ageMs: number): Promise<void> {
    await pg().query(
      `UPDATE auth_refresh_token
          SET created_at = now() - ($2::int * interval '1 millisecond')
        WHERE user_id = $1 AND device_id = $3 AND revoked = false`,
      [fixture.userId, ageMs, api.deviceId],
    )
  }

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClientClass.create(app)
    deviceIds.push(api.deviceId)
    fixture = await registerRootUserFixture(app, pg(), `session-policy-${seed8}`)
    await cleanupPolicyState()
  })

  afterEach(async () => {
    await clearThrottlerState(app)
    await cleanupPolicyState()
  })

  afterAll(async () => {
    if (api !== undefined) {
      await cleanupPolicyState().catch(() => undefined)
      await pg().query('DELETE FROM sys_user_identity WHERE user_id = $1', [fixture.userId])
      await pg().query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await cleanupRootUserFixture(pg(), fixture)
      await pg().query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [deviceIds])
      await api.cleanupWalnutCacheKeys(seed8, ...deviceIds, fixture.userId)
    }
    await app?.close()
  })

  it('默认与 observe 候选 0s 均按 10s 基线放行并发重放；enforce 0s 立即 40124；非法边界值拒绝', async () => {
    await login()
    const oldCookie = api.getCookie(WalnutAdminConstCookieKeys.RT_JTI)
    if (oldCookie === undefined || oldCookie === '') {
      throw new Error('[policy-runtime-session] RT_JTI cookie missing before rotation')
    }
    expectOk(await api.root('POST', api.apiPath('/auth/refresh')), 'initial rotation')
    const [oldSuccessor] = await activeRows()
    if (oldSuccessor === undefined) throw new Error('[policy-runtime-session] successor missing')
    // 旧 cookie 已被轮换；重放前保持 2s 年龄（> 候选 0s，< 基线 10s）
    await setSuccessorAgeMs(2_000)
    api.setCookie(WalnutAdminConstCookieKeys.RT_JTI, oldCookie)
    const defaultReplay = await api.root('POST', api.apiPath('/auth/refresh'))
    expect(bodyOf(defaultReplay).code).toBe(CODE.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED)
    expect(await activeRows()).toHaveLength(1)

    // 边界：reuseGraceSeconds >300 / deviceTrustDays >365 均被 schema 拒绝
    expect(
      bodyOf(await patchValue({ value: { reuseGraceSeconds: 301, deviceTrustDays: 30 } }, 0)).code,
    ).toBe(CODE.BAD_REQUEST_DATA_ERROR)
    expect(
      bodyOf(await patchValue({ value: { reuseGraceSeconds: 10, deviceTrustDays: 366 } }, 0)).code,
    ).toBe(CODE.BAD_REQUEST_DATA_ERROR)

    // 合法最小值 + observe：候选 0s 不生效，2s 重放仍在 10s 基线宽限内 → 40102
    expectOk(
      await patchValue({ value: { reuseGraceSeconds: 0, deviceTrustDays: 30 } }, 0),
      'preview value observe candidate',
    )
    expectOk(await patchMode('observe', 0), 'observe mode')
    await setSuccessorAgeMs(2_000)
    api.setCookie(WalnutAdminConstCookieKeys.RT_JTI, oldCookie)
    const observeReplay = await api.root('POST', api.apiPath('/auth/refresh'))
    expect(bodyOf(observeReplay).code).toBe(CODE.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED)
    expect(await activeRows()).toHaveLength(1)

    // 切 enforce（立即失效运行期缓存）：2s > 0s 宽限 → 40124 并撤销后继行
    expectOk(await patchMode('enforce', 1), 'enforce mode')
    await setSuccessorAgeMs(2_000)
    api.setCookie(WalnutAdminConstCookieKeys.RT_JTI, oldCookie)
    const enforceReplay = await api.root('POST', api.apiPath('/auth/refresh'))
    expect(bodyOf(enforceReplay).code).toBe(CODE.UNAUTHORIZED_RT_REUSE_DETECTED)
    expect(await activeRows()).toHaveLength(0)
    const revoked: Array<{ revoked: boolean; revoke_reason: string | null }> = await pg().query(
      `SELECT revoked, revoke_reason FROM auth_refresh_token
        WHERE user_id = $1 AND device_id = $2`,
      [fixture.userId, api.deviceId],
    )
    expect(revoked.length).toBeGreaterThanOrEqual(2)
    expect(revoked.every((row) => row.revoked)).toBe(true)
    expect(revoked.some((row) => row.revoke_reason === 'userKickOther')).toBe(true)
  })
})

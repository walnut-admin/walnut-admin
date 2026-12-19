import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import type { ServerE2eHttpResponse } from './helpers/client'
import type { FullChainActor } from './helpers/full-chain-fixture'
import { randomBytes, randomUUID } from 'node:crypto'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadOpaqueClient, ServerE2eApiClient } from './helpers/client'
import { serverE2eIdentity } from './helpers/const'
import { createFullChainActor } from './helpers/full-chain-fixture'
import { ServerE2eMiniAppClient } from './helpers/miniapp-client'
import { countDevDbRunKeys, createHarnessPgClient, createHarnessRedisClient } from './helpers/setup'
import { changePasswordAsAdmin } from './helpers/users'

/**
 * 真实子进程 + 真实 HTTP 的新波次关键流程：Policy Center Admin API 与权限边界、
 * 迁移/seed 后的 miniapp 准入档位、小程序 cap-wx + 统一 OPAQUE + signed status + refresh 轮换、
 * 以及 Origin/Referer 守卫（servicewechat 原生放行 vs 浏览器跨站拒绝）。
 */

const identity = serverE2eIdentity()
const CODE = WalnutAdminConstAppResponseCode

let forwardedCounter = 0
function nextForwardedFor(): string {
  forwardedCounter += 1
  return `127.0.11.${forwardedCounter}`
}

function codeOf(response: ServerE2eHttpResponse): number {
  const body = response.body as { code?: unknown } | null
  return typeof body?.code === 'number' ? body.code : response.status
}

function expectCode(response: ServerE2eHttpResponse, code: number, label: string): void {
  expect(response.status, `${label} HTTP`).toBe(200)
  expect(codeOf(response), `${label} code`).toBe(code)
}

function dataOf<T>(response: ServerE2eHttpResponse, label: string): T {
  if (response.status !== 200 || codeOf(response) !== CODE.SUCCESS) {
    throw new Error(`[miniapp-pc-e2e] ${label} failed: code=${codeOf(response)}`)
  }
  return (response.body as { data: T }).data
}

const POLICY_KEYS = [
  'app.auth.mfa',
  'app.auth.opaque',
  'app.auth.email',
  'app.auth.qrcode',
  'auth.observation.thresholds',
] as const
const MODE_KEY = 'auth.observation.thresholds'

describe('server-e2e：miniapp auth / Policy Center API / origin guard（真实子进程）', () => {
  let pg: Client
  let redis: RedisClientType
  let actor: FullChainActor
  let adminClient: ServerE2eApiClient
  let guestClient: ServerE2eApiClient
  let mini: ServerE2eMiniAppClient

  let appUser: { userId: string; userName: string; password: string } | null = null
  let adminDeviceId = ''
  let miniDeviceId = ''

  async function createClient(): Promise<ServerE2eApiClient> {
    return ServerE2eApiClient.create(identity.baseUrl, {
      apiPrefix: identity.apiPrefix,
      apiVersion: identity.apiVersion,
      opaqueServerIdentifier: identity.opaqueServerIdentifier,
      forwardedFor: nextForwardedFor(),
    })
  }

  async function cleanupPolicyRows(): Promise<void> {
    await pg.query('DELETE FROM sys_policy_revision WHERE policy_key = ANY($1::text[])', [
      POLICY_KEYS,
    ])
    await pg.query('DELETE FROM sys_policy_value WHERE policy_key = ANY($1::text[])', [POLICY_KEYS])
    await pg.query('DELETE FROM sys_policy_mode WHERE policy_key = ANY($1::text[])', [POLICY_KEYS])
  }

  async function refreshSettingCache(): Promise<void> {
    expectCode(
      await actor.rootClient.root('POST', '/app/setting/cache/refresh'),
      CODE.SUCCESS,
      'setting/cache/refresh',
    )
  }

  async function loginMiniWithOpaque(
    client: ServerE2eMiniAppClient,
    userName: string,
    password: string,
  ): Promise<{ accessToken: string; sessionKey: string; refreshToken: string }> {
    const opaque = await loadOpaqueClient()
    const { clientLoginState, startLoginRequest } = opaque.client.startLogin({ password })

    const start = await client.anon('POST', '/auth/opaque/login/start', {
      identifier: userName,
      start: startLoginRequest,
    })
    expectCode(start, CODE.SUCCESS, 'miniapp opaque login start')
    const startData = dataOf<{ start: string; identifier: string }>(start, 'miniapp login start')

    const finishClient = opaque.client.finishLogin({
      clientLoginState,
      loginResponse: startData.start,
      password,
      identifiers: { client: startData.identifier, server: identity.opaqueServerIdentifier },
    })
    if (finishClient === undefined || finishClient === null) {
      throw new Error('[miniapp-pc-e2e] opaque client finishLogin returned null')
    }
    const finish = await client.anon('POST', '/auth/opaque/login/finish', {
      userName: startData.identifier,
      finish: finishClient.finishLoginRequest,
    })
    expectCode(finish, CODE.SUCCESS, 'miniapp opaque login finish')
    const data = dataOf<{
      accessToken: string
      sessionKey: string
      refreshToken?: string
      clientType?: string
    }>(finish, 'miniapp login finish data')
    if (typeof data.refreshToken !== 'string' || data.clientType !== 'miniapp') {
      throw new Error('[miniapp-pc-e2e] miniapp opaque finish missing refreshToken/clientType')
    }
    return {
      accessToken: data.accessToken,
      sessionKey: data.sessionKey,
      refreshToken: data.refreshToken,
    }
  }

  beforeAll(async () => {
    pg = await createHarnessPgClient()
    redis = await createHarnessRedisClient()
    await cleanupPolicyRows()

    actor = await createFullChainActor({ identity, pg, redis })

    // 1) 通过真实 Policy Center API 打开 app.auth.opaque / app.auth.email（迁移键写 + 缓存投影）
    for (const item of [
      {
        key: 'app.auth.opaque',
        value: { authEnable: 1, register: 1, forget: 1, change: 1 },
      },
      {
        key: 'app.auth.email',
        value: {
          authEnable: 1,
          sendEnable: 1,
          verifyFigure: 6,
          verifyTtl: 300,
          sendLimit: 50,
          sendTtl: 600,
          newUserSignup: 1,
          dailyLimit: 0,
        },
      },
      { key: 'app.auth.qrcode', value: 1 },
    ]) {
      const res = await actor.rootClient.root('PATCH', '/system/policy-center/app-settings', {
        ...item,
        expectedVersion: 0,
        reason: 'enable auth channels for server-e2e',
      })
      expectCode(res, CODE.SUCCESS, `enable ${item.key}`)
    }

    // 2) 创建一个 app realm 用户并通过真实管理员改密面设口令
    const suffix = identity.runId.slice(-8)
    const userName = `se2e-mini-pc-${suffix}`
    const password = `Se2e-Mini-${randomBytes(9).toString('hex')}`
    const inserted = await pg.query<{ id: string }>(
      `INSERT INTO sys_user (user_name, nick_name, status, role_mode, current_role_id, mfa_setup, realm)
       VALUES ($1, $1, true, 'combinable', NULL, false, 'app')
       RETURNING id`,
      [userName],
    )
    const userId = inserted.rows[0]?.id
    if (userId === undefined) throw new Error('[miniapp-pc-e2e] app user insert failed')
    const appRole = await pg.query<{ id: string }>(
      `SELECT id FROM sys_role WHERE realm = 'app' AND role_name = 'app-user' LIMIT 1`,
    )
    const appRoleId = appRole.rows[0]?.id
    if (appRoleId === undefined) throw new Error('[miniapp-pc-e2e] app-user role missing')
    await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      userId,
      appRoleId,
    ])
    await pg.query('UPDATE sys_user SET current_role_id = $2 WHERE id = $1', [userId, appRoleId])
    await changePasswordAsAdmin(actor.rootClient, identity, { userId, userName, password })
    appUser = { userId, userName, password }

    // 3) 小程序真实客户端（device initial + cap-wx 自动求解）
    mini = await ServerE2eMiniAppClient.create(identity.baseUrl, {
      apiPrefix: identity.apiPrefix,
      apiVersion: identity.apiVersion,
      forwardedFor: nextForwardedFor(),
    })
    miniDeviceId = mini.serverDeviceId

    // 4) admin 角色（seed admin 权限：policy-center list/read/simulate 只读）
    adminClient = await createClient()
    await adminClient.loginWithOpaque({
      userName: actor.confirmerUserName,
      password: actor.confirmerPassword,
    })
    adminDeviceId = adminClient.serverDeviceId
    await pg.query(
      `UPDATE sys_user_device
          SET trusted = true,
              trusted_expired_at = now() + interval '7 days',
              last_active_at = COALESCE(last_active_at, now()),
              updated_at = now()
        WHERE user_id = $1 AND device_id = $2`,
      [actor.confirmerUserId, adminDeviceId],
    )
    await adminClient.refresh()

    guestClient = await createClient()
  })

  afterAll(async () => {
    const failures: string[] = []
    try {
      await cleanupPolicyRows()
      await refreshSettingCache()
    } catch (error) {
      failures.push(
        `清理策略/设置缓存失败：${error instanceof Error ? error.message : String(error)}`,
      )
    }
    try {
      if (appUser !== null) {
        await pg.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [appUser.userId])
        await pg.query('DELETE FROM sys_user_device WHERE user_id = $1', [appUser.userId])
        await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [appUser.userId])
        await pg.query('DELETE FROM sys_user WHERE id = $1', [appUser.userId])
      }
      if (miniDeviceId !== '') {
        await pg
          .query('DELETE FROM sys_device WHERE device_id = $1', [miniDeviceId])
          .catch(() => undefined)
      }
      if (adminDeviceId !== '') {
        await pg
          .query('DELETE FROM sys_device WHERE device_id = $1', [adminDeviceId])
          .catch(() => undefined)
      }
    } catch (error) {
      failures.push(`清理用户/设备失败：${error instanceof Error ? error.message : String(error)}`)
    }
    try {
      await actor?.restore()
    } catch (error) {
      failures.push(
        `恢复 root actor 失败：${error instanceof Error ? error.message : String(error)}`,
      )
    }
    await pg?.end().catch(() => undefined)
    await redis?.quit().catch(() => undefined)
    expect(await countDevDbRunKeys(identity.runId)).toBe(0)
    if (failures.length > 0) {
      throw new Error(`[miniapp-pc-e2e] afterAll 失败：\n- ${failures.join('\n- ')}`)
    }
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // Policy Center Admin API
  // ═══════════════════════════════════════════════════════════════════════════
  describe('policy center API（真实进程）', () => {
    it('权限边界：未登录 40101；admin 可读/可 simulate，写/回滚 40105；root 可写', async () => {
      const guest = await guestClient.anon('GET', '/system/policy-center/catalog')
      expectCode(guest, CODE.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED, 'guest policy catalog')

      expectCode(
        await adminClient.root('GET', '/system/policy-center/catalog'),
        CODE.SUCCESS,
        'admin catalog',
      )
      expectCode(
        await adminClient.root('GET', '/system/policy-center/effective'),
        CODE.SUCCESS,
        'admin effective',
      )
      expectCode(
        await adminClient.root('POST', '/system/policy-center/simulate', { matrix: false }),
        CODE.SUCCESS,
        'admin simulate',
      )
      expectCode(
        await adminClient.root('PATCH', '/system/policy-center/app-settings', {
          key: 'app.auth.mfa',
          value: { methodsRequiredCount: 2 },
          expectedVersion: 0,
          reason: 'admin must not write',
        }),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'admin patch denied',
      )
      expectCode(
        await adminClient.root('PATCH', '/system/policy-center/modes', {
          policyKey: MODE_KEY,
          mode: 'enforce',
          expectedVersion: 0,
          reason: 'admin must not write mode',
        }),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'admin mode denied',
      )
      expectCode(
        await adminClient.root('POST', '/system/policy-center/rollback', {
          revisionId: randomUUID(),
          expectedVersion: 0,
          reason: 'admin must not rollback',
        }),
        CODE.UNAUTHORIZED_NO_PERMISSION,
        'admin rollback denied',
      )
    })

    it('catalog / effective / exceptions / migration-seeded miniapp 策略投影', async () => {
      const catalog = dataOf<{
        version: string
        hash: string
        descriptors: Array<{ key: string; editable: boolean; observeAllowed: boolean }>
      }>(await actor.rootClient.root('GET', '/system/policy-center/catalog'), 'catalog')
      expect(catalog.descriptors.length).toBeGreaterThan(10)
      expect(catalog.descriptors.find((item) => item.key === 'app.auth.mfa')).toMatchObject({
        editable: true,
      })
      expect(catalog.descriptors.find((item) => item.key === MODE_KEY)).toMatchObject({
        editable: true,
        observeAllowed: true,
      })
      expect(catalog.hash).toMatch(/^[0-9a-f]{64}$/)

      const effective = dataOf<{
        readFailed: boolean
        items: Array<{
          key: string
          scope: Record<string, unknown>
          value: unknown
          source: string
          mode: string
        }>
      }>(
        await actor.rootClient.root(
          'GET',
          '/system/policy-center/effective?key=auth.client-policy&realm=app&clientType=miniapp',
        ),
        'effective miniapp policy',
      )
      expect(effective.readFailed).toBe(false)
      expect(effective.items).toHaveLength(1)
      expect(effective.items[0]).toMatchObject({
        key: 'auth.client-policy',
        scope: { realm: 'app', clientType: 'miniapp' },
        source: 'client-policy',
      })
      expect(effective.items[0]?.value).toMatchObject({
        requireDevice: true,
        requireSign: true,
        requireCap: true,
        requireMfa: false,
        onNewLogin: 'replace',
        status: true,
      })

      const exceptions = dataOf<{
        items: Array<{ active: boolean; expired: boolean }>
        activeCount: number
        expiredCount: number
      }>(await actor.rootClient.root('GET', '/system/policy-center/exceptions'), 'exceptions')
      expect(exceptions.activeCount + exceptions.expiredCount).toBe(exceptions.items.length)

      const emptySim = dataOf<{ summary: { total: number }; samples: unknown[] }>(
        await actor.rootClient.root('POST', '/system/policy-center/simulate', {
          matrix: false,
        }),
        'simulate empty',
      )
      expect(emptySim).toMatchObject({ samples: [], summary: { total: 0 } })

      const fullSim = dataOf<{
        summary: { total: number }
        samples: Array<{ kind: string }>
        validationErrors: string[]
      }>(
        await actor.rootClient.root('POST', '/system/policy-center/simulate', {
          matrix: false,
          appSettings: [{ key: 'app.auth.mfa', value: { methodsRequiredCount: 2 } }],
          capabilities: true,
        }),
        'simulate draft',
      )
      expect(fullSim.validationErrors).toEqual([])
      expect(fullSim.summary.total).toBe(fullSim.samples.length)
      expect(fullSim.samples.some((sample) => sample.kind === 'app-setting')).toBe(true)
      expect(fullSim.samples.filter((sample) => sample.kind === 'capabilities')).toHaveLength(4)
    })

    it('app-settings 更新 → revision / effective → modes observe/enforce → rollback；CAS stale 40003', async () => {
      const update = await actor.rootClient.root('PATCH', '/system/policy-center/app-settings', {
        key: 'app.auth.mfa',
        value: { methodsRequiredCount: 2 },
        expectedVersion: 0,
        reason: 'e2e mfa update',
      })
      expectCode(update, CODE.SUCCESS, 'mfa update')
      const updated = dataOf<{
        revision: { id: string; version: number; reason: string; actorId: string }
        effective: { value: unknown; source: string; version: number }
      }>(update, 'mfa update data')
      expect(updated.effective).toMatchObject({
        value: { methodsRequiredCount: 2 },
        source: 'policy-center',
        version: 1,
      })
      const revisionId = updated.revision.id

      expectCode(
        await actor.rootClient.root('PATCH', '/system/policy-center/app-settings', {
          key: 'app.auth.mfa',
          value: { methodsRequiredCount: 3 },
          expectedVersion: 0,
          reason: 'stale cas must fail',
        }),
        CODE.BAD_REQUEST_DATA_STALE,
        'stale cas',
      )

      const mode = await actor.rootClient.root('PATCH', '/system/policy-center/modes', {
        policyKey: MODE_KEY,
        mode: 'observe',
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        expectedVersion: 0,
        reason: 'e2e observe mode',
      })
      expectCode(mode, CODE.SUCCESS, 'observe mode')
      const modeData = dataOf<{
        mode: { configuredMode: string; effectiveMode: string; version: number }
      }>(mode, 'observe data')
      expect(modeData.mode).toMatchObject({
        configuredMode: 'observe',
        effectiveMode: 'observe',
        version: 1,
      })

      expectCode(
        await actor.rootClient.root('PATCH', '/system/policy-center/modes', {
          policyKey: MODE_KEY,
          mode: 'observe',
          expectedVersion: 1,
          reason: 'observe without expiresAt',
        }),
        CODE.BAD_REQUEST_DATA_ERROR,
        'observe missing expiry',
      )

      const enforce = await actor.rootClient.root('PATCH', '/system/policy-center/modes', {
        policyKey: MODE_KEY,
        mode: 'enforce',
        expectedVersion: 1,
        reason: 'e2e enforce mode',
      })
      expectCode(enforce, CODE.SUCCESS, 'enforce mode')
      expect(
        dataOf<{
          mode: { configuredMode: string; effectiveMode: string; expiresAt: string | null }
        }>(enforce, 'enforce data').mode,
      ).toMatchObject({
        configuredMode: 'enforce',
        effectiveMode: 'enforce',
        expiresAt: null,
      })

      const revisions = dataOf<{
        total: number
        data: Array<{ id: string; kind: string; reason: string }>
      }>(
        await actor.rootClient.root(
          'GET',
          '/system/policy-center/revisions?policyKey=app.auth.mfa',
        ),
        'revisions list',
      )
      expect(revisions.total).toBeGreaterThanOrEqual(1)
      expect(revisions.data.some((item) => item.kind === 'family-value')).toBe(true)
      const modeRevisions = dataOf<{
        total: number
        data: Array<{ id: string; kind: string; reason: string }>
      }>(
        await actor.rootClient.root('GET', `/system/policy-center/revisions?policyKey=${MODE_KEY}`),
        'mode revisions list',
      )
      expect(modeRevisions.total).toBeGreaterThanOrEqual(2)
      expect(modeRevisions.data.some((item) => item.kind === 'mode')).toBe(true)

      const detail = dataOf<{ id: string; diff: { changedFields: string[] } }>(
        await actor.rootClient.root('GET', `/system/policy-center/revisions/${revisionId}`),
        'revision detail',
      )
      expect(detail).toMatchObject({
        id: revisionId,
        diff: { changedFields: ['value'] },
      })

      const rollback = await actor.rootClient.root('POST', '/system/policy-center/rollback', {
        revisionId,
        expectedVersion: 1,
        reason: 'e2e rollback to default',
      })
      expectCode(rollback, CODE.SUCCESS, 'rollback')
      const rolled = dataOf<{
        revision: { version: number; after: { value: { methodsRequiredCount: number } } }
        effective: { value: { methodsRequiredCount: number }; version: number }
      }>(rollback, 'rollback data')
      expect(rolled.revision.version).toBe(2)
      expect(rolled.revision.after).toEqual({ value: { methodsRequiredCount: 1 } })
      expect(rolled.effective).toMatchObject({
        value: { methodsRequiredCount: 1 },
        version: 2,
      })
    })
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // miniapp（cap-wx + unified OPAQUE + signed + refresh + origin guard）
  // ═══════════════════════════════════════════════════════════════════════════
  describe('miniapp 认证 / refresh / origin guard（真实进程）', () => {
    it('capabilities（cap-wx / opaqueClient / QR / registration）→ 统一 OPAQUE 登录 → signed status', async () => {
      const capsRes = await mini.anon('GET', '/auth/capabilities')
      expectCode(capsRes, CODE.SUCCESS, 'miniapp capabilities')
      const caps = dataOf<{
        carrier: Record<string, unknown>
        channels: { opaque: { enabled: boolean }; qr: { enabled: boolean } }
        registration: { allowed: boolean; targetRealm: string }
      }>(capsRes, 'miniapp capabilities data')
      expect(caps.carrier).toMatchObject({
        clientType: 'miniapp',
        capSolver: 'cap-wx',
        refreshToken: 'body',
        sign: 'browser',
        opaqueClient: true,
      })
      expect(caps.channels.opaque.enabled).toBe(true)
      expect(caps.channels.qr.enabled).toBe(true)
      expect(caps.registration).toMatchObject({ allowed: true, targetRealm: 'app' })

      const session = await loginMiniWithOpaque(mini, appUser!.userName, appUser!.password)
      mini.setSession(session)
      const handshake = await mini.ensureSignHandshake()
      expect(handshake.aesKey.length).toBeGreaterThan(0)

      const status = await mini.signed('GET', '/auth/opaque/user/status')
      expectCode(status, CODE.SUCCESS, 'miniapp signed opaque status')
      const statusData = (
        status.body as { data: { set: boolean; usable: boolean; resetRequired: boolean } }
      ).data
      expect(statusData).toEqual({ set: true, usable: true, resetRequired: false })

      const claims = ServerE2eApiClient.decodeAccessToken(session.accessToken)
      expect(claims.realm).toBe('app')
      expect(claims.ct).toBe('miniapp')
    })

    it('refresh 轮换 / 宽限期重放 40102 / 跨端声明 40121 / servicewechat Referer 放行', async () => {
      const session = mini.currentSession
      if (session === null) {
        // 若上一用例因顺序独立执行：重新登录
        const fresh = await loginMiniWithOpaque(mini, appUser!.userName, appUser!.password)
        mini.setSession(fresh)
        await mini.ensureSignHandshake()
      }
      const current = mini.currentSession!
      await pg.query(
        `UPDATE auth_refresh_token SET revoked = true, revoke_reason = 'test-reset'
          WHERE user_id = $1 AND device_id = $2 AND client_type = 'miniapp' AND revoked = false
            AND jti <> $3`,
        [appUser!.userId, miniDeviceId, current.refreshToken],
      )

      const first = await mini.anon(
        'POST',
        '/auth/refresh',
        { refreshToken: current.refreshToken, clientType: 'miniapp' },
        {
          Referer: 'https://servicewechat.com/wx9028775f9f42e6aa/devtools/page-frame.html',
          Origin: 'https://servicewechat.com',
        },
      )
      expectCode(first, CODE.SUCCESS, 'miniapp refresh with servicewechat Referer')
      const rotated = dataOf<{ accessToken: string; refreshToken: string; clientType: string }>(
        first,
        'refresh data',
      )
      expect(rotated.clientType).toBe('miniapp')
      expect(rotated.accessToken).not.toBe(current.accessToken)
      expect(rotated.refreshToken).not.toBe(current.refreshToken)

      mini.setSession({
        ...current,
        accessToken: rotated.accessToken,
        refreshToken: rotated.refreshToken,
      })
      const status = await mini.signed('GET', '/auth/opaque/user/status')
      expectCode(status, CODE.SUCCESS, 'signed status after refresh')

      // 宽限期内重放旧 RT：40102；后继行仍活
      const replay = await mini.anon('POST', '/auth/refresh', {
        refreshToken: current.refreshToken,
        clientType: 'miniapp',
      })
      expectCode(replay, CODE.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED, 'grace replay')

      // 跨端声明（mobile-app）→ 40121，不轮换
      const cross = await mini.request({
        method: 'POST',
        path: '/auth/refresh',
        body: { refreshToken: rotated.refreshToken, clientType: 'mobile-app' },
        headers: { 'x-client-type': 'mobile-app' },
      })
      expectCode(cross, CODE.UNAUTHORIZED_CLIENT_MISMATCH, 'cross-client refresh')

      // 浏览器 admin-web 跨站 Origin → 40000，RT 行不轮换/不撤销
      expectCode(
        await actor.rootClient.root('POST', '/auth/refresh', undefined, {
          Origin: 'https://evil.example.com',
        }),
        CODE.BAD_REQUEST,
        'admin-web cross-site refresh',
      )
      expectCode(
        await actor.rootClient.root('POST', '/auth/refresh', undefined, {
          Referer: 'https://servicewechat.com/wx9028775f9f42e6aa/devtools/page-frame.html',
        }),
        CODE.BAD_REQUEST,
        'admin-web servicewechat Referer rejected',
      )
    })
  })
})

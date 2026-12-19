import type { NestExpressApplication } from '@nestjs/platform-express'
import type { IWalnutAdminAuthAuditEvent } from '@walnut-server/auth'
import type { WalnutAuthTokens } from '../../helpers/api-client'
import type { WalnutRootUserFixture } from '../../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import * as process from 'node:process'
import { Logger } from '@nestjs/common'
import {
  AuthAuditService,
  AuthClientPolicyService,
  hashLoginIntentHandle,
  LOGIN_INTENT_METRIC_NAME,
} from '@walnut-server/auth'
import { AppTechCacheService, getWalnutAdminCacheKey } from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppSettingKeys,
} from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { MetricsService } from '@walnut-server/observability'
import { AuthRoutes, ClientType, Realm } from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient, walnutCachePrefix } from '../../helpers/api-client'
import { overrideAppSettings } from '../../helpers/app-settings'
import { cleanupRootUserFixture, registerRootUserFixture } from '../../helpers/auth-login'
import { performHttpOpaqueLoginWithClient } from '../../helpers/client-login'
import { createApiApp } from '../../helpers/create-api-app'

/**
 * Q3 · QR 审计 / 限流 / 40109 预检 / 指标 / 日志 canary（真实 HTTP + PG + Redis）。
 *
 * 计划 self-built-qr-device-login-plan §2.8 / §2.11 / §3.7 / §3.8 / §7.3 Q3。
 * 不 mock Q0 / Redis / PG：限流用真实 INCR 键、审计读真实 `sys_log_auth`、
 * 40109 用真实现役 RT 行。
 */

interface IQrTicketData {
  ticket: string | null
  expiresAt: number
  matchCode: string
  qrPayload: string | null
  reused: boolean
  version: number
}

interface IQrStatusData {
  state: string
  version: number
  approved?: { userNameMasked: string } | null
}

interface IQrExchangeData {
  accessToken: string
  sessionKey: string
  clientType?: string
  refreshToken?: string
}

interface IAuthLogRow {
  type: string
  identifier: string
  success: boolean
  client_type: string
  realm: string
  device_id: string
  user_id: string | null
  user_name: string | null
  msg: string | null
}

const APP_REALM_USER_PREFIX = 'qr-q3'

function stateKeyOf(ticket: string): string {
  return getWalnutAdminCacheKey(
    WalnutAdminConstAppCacheKeys.AUTH_INTENT_STATE.replace(
      '{idHash}',
      hashLoginIntentHandle(ticket),
    ),
  )
}

function webIndexKeyOf(webDeviceId: string): string {
  return getWalnutAdminCacheKey(`${WalnutAdminConstAppCacheKeys.AUTH_INTENT_WEB}:${webDeviceId}`)
}

function intentRefOf(ticket: string): string {
  return hashLoginIntentHandle(ticket).slice(0, 12)
}

function safeString(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

describe('Q3 · auth/qr 审计 / 限流 / 40109 / 指标 / canary（真实 HTTP + PG + Redis）', () => {
  let app: NestExpressApplication
  let web: WalnutApiClient
  let confirmer: WalnutApiClient
  let fixture: WalnutRootUserFixture
  let confirmerTokens: WalnutAuthTokens
  let restoreSettings: (() => Promise<void>) | null = null

  const previousAdmissionMode = process.env.AUTH_ADMISSION_MODE
  const seed8 = randomUUID().slice(0, 8)
  const createdUserIds: string[] = []

  beforeAll(async () => {
    process.env.AUTH_ADMISSION_MODE = 'all'

    app = await createApiApp()
    web = await WalnutApiClient.create(app)
    confirmer = await WalnutApiClient.create(app)

    restoreSettings = await overrideAppSettings(app, {
      [WalnutAdminConstAppSettingKeys.APP_AUTH_QR]: '1',
    })

    fixture = await registerRootUserFixture(app, web.pgDataSource, `qr-q3-${seed8}`)
    confirmerTokens = await performHttpOpaqueLoginWithClient(confirmer, app, fixture, {
      'x-client-type': ClientType.ADMIN_DESKTOP,
    })
    confirmer.setAuth(confirmerTokens)
    await confirmer.seedMfaVerifiedCache(fixture.userId)
  })

  beforeEach(async () => {
    // 每个用例从干净窗口开始：限流键按真实 INCR 计数，用例间不共享预算。
    await web.cleanupWalnutCacheKeys('AUTH:INTENT:RATE')
  })

  afterAll(async () => {
    if (restoreSettings !== null) {
      await restoreSettings()
    }

    await restoreAdminWebPolicy()

    if (app !== undefined) {
      const deviceIds = [web.deviceId, confirmer.deviceId].filter((id) => id !== '')

      if (deviceIds.length > 0) {
        await web.pgDataSource.query(
          `DELETE FROM sys_log_auth WHERE type = 'qrcode' AND device_id = ANY($1::text[])`,
          [deviceIds],
        )
      }

      await web.pgDataSource.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [
        fixture.userId,
      ])
      for (const userId of createdUserIds) {
        await web.pgDataSource.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [userId])
        await web.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
        await web.pgDataSource.query('DELETE FROM sys_user_device WHERE user_id = $1', [userId])
        await web.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [userId])
      }
      await web.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [fixture.userId])
      await web.pgDataSource.query('DELETE FROM sys_user_device WHERE user_id = $1', [
        fixture.userId,
      ])
      await web.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await cleanupRootUserFixture(web.pgDataSource, fixture)

      await web.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
        [web.deviceId, confirmer.deviceId],
      ])

      await web.cleanupWalnutCacheKeys('AUTH:INTENT', seed8, APP_REALM_USER_PREFIX)
      await app.close()
    }

    if (previousAdmissionMode === undefined) {
      delete process.env.AUTH_ADMISSION_MODE
    } else {
      process.env.AUTH_ADMISSION_MODE = previousAdmissionMode
    }
  })

  // ── 请求 helpers ──────────────────────────────────────────────────────────────

  async function createTicket(client: WalnutApiClient = web, replace = true) {
    const res = await client.anon('POST', client.apiPath(AuthRoutes.QR_TICKET), { replace })
    expectOk(res, 'qr ticket')
    return bodyOf<IQrTicketData>(res).data
  }

  async function scan(client: WalnutApiClient, ticket: string) {
    return client.root(
      'POST',
      client.apiPath(AuthRoutes.QR_SCAN),
      { ticket },
      { 'x-client-type': ClientType.ADMIN_DESKTOP },
    )
  }

  async function confirm(client: WalnutApiClient, ticket: string, decision: 'approve' | 'deny') {
    return client.root(
      'POST',
      client.apiPath(AuthRoutes.QR_CONFIRM),
      { ticket, decision },
      { 'x-client-type': ClientType.ADMIN_DESKTOP },
    )
  }

  async function status(client: WalnutApiClient, ticket: string) {
    return client.anon('POST', client.apiPath(AuthRoutes.QR_STATUS), { ticket })
  }

  async function exchange(client: WalnutApiClient, ticket: string) {
    return client.anon('POST', client.apiPath(AuthRoutes.QR_EXCHANGE), { ticket })
  }

  async function approvedTicket(client: WalnutApiClient = web) {
    const created = await createTicket(client)
    expect(created.ticket).not.toBeNull()
    expectOk(await scan(confirmer, created.ticket!), 'qr scan')
    expectOk(await confirm(confirmer, created.ticket!, 'approve'), 'qr confirm')
    return created.ticket!
  }

  async function exchangeForSession(
    client: WalnutApiClient,
    ticket: string,
  ): Promise<IQrExchangeData> {
    const res = await exchange(client, ticket)
    expectOk(res, 'qr exchange')
    return bodyOf<IQrExchangeData>(res).data
  }

  async function signOutExchanged(data: IQrExchangeData): Promise<void> {
    web.setAuth({
      userId: fixture.userId,
      userName: fixture.userName,
      accessToken: data.accessToken,
      sessionKey: data.sessionKey,
    })
    expectOk(await web.root('POST', web.apiPath(AuthRoutes.SIGNOUT), undefined), 'signout')
    web.setAuth(null)
  }

  async function loginWeb(): Promise<WalnutAuthTokens> {
    web.setAuth(null)
    const tokens = await performHttpOpaqueLoginWithClient(web, app, fixture)
    web.setAuth(tokens)
    await web.seedMfaVerifiedCache(fixture.userId)
    web.setAuth(null)
    return tokens
  }

  async function signOutWeb(tokens: WalnutAuthTokens): Promise<void> {
    web.setAuth(tokens)
    expectOk(await web.root('POST', web.apiPath(AuthRoutes.SIGNOUT), undefined), 'web signout')
    web.setAuth(null)
  }

  async function activeAdminWebRows(): Promise<Array<{ jti: string }>> {
    return web.pgDataSource.query<Array<{ jti: string }>>(
      `SELECT jti FROM auth_refresh_token
        WHERE user_id = $1 AND device_id = $2 AND client_type = 'admin-web' AND revoked = false`,
      [fixture.userId, web.deviceId],
    )
  }

  async function setAdminWebPolicy(patch: {
    onNewLogin: 'reject' | 'replace' | 'allow'
    maxSessions?: number
  }): Promise<void> {
    await web.pgDataSource.query(
      `UPDATE auth_client_policy
          SET on_new_login = $2,
              max_sessions = COALESCE($3, max_sessions),
              status = true
        WHERE realm = 'admin' AND client_type = $1`,
      ['admin-web', patch.onNewLogin, patch.maxSessions ?? null],
    )
    app.get(AuthClientPolicyService).invalidate()
  }

  async function restoreAdminWebPolicy(): Promise<void> {
    if (app === undefined || web === undefined) return
    // 恢复基线：NULL 继承 contract 默认（replace / same_client / maxSessions=5）。
    await web.pgDataSource.query(
      `UPDATE auth_client_policy
          SET on_new_login = NULL, max_sessions = NULL, status = true
        WHERE realm = 'admin' AND client_type = 'admin-web'`,
    )
    app.get(AuthClientPolicyService).invalidate()
  }

  async function authLogsFor(intentRef: string): Promise<IAuthLogRow[]> {
    return web.pgDataSource.query<IAuthLogRow[]>(
      `SELECT type, identifier, success, client_type, realm, device_id, user_id, user_name, msg
         FROM sys_log_auth
        WHERE type = 'qrcode' AND identifier = $1
        ORDER BY authenticated_at ASC`,
      [`qr:${intentRef}`],
    )
  }

  // ── 用例 ──────────────────────────────────────────────────────────────────────

  it('限流：同设备第 6 次 create → 42901 + meta.retryAfterSec；Redis 键只含摘要', async () => {
    for (let index = 0; index < 5; index += 1) {
      expectOk(
        await web.anon('POST', web.apiPath(AuthRoutes.QR_TICKET), { replace: true }),
        `create #${index + 1}`,
      )
    }

    const blocked = await web.anon('POST', web.apiPath(AuthRoutes.QR_TICKET), { replace: true })

    // 统一响应壳：HTTP 恒 200，限流语义在 body.code=42901（与 OTP 限流同一口径）。
    const blockedBody = bodyOf(blocked)
    expect(blockedBody.code).toBe(WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED)
    const meta = blockedBody.meta as { dimension?: string; retryAfterSec?: number }
    expect(meta.dimension).toBe('create:device')
    expect(meta.retryAfterSec).toBeGreaterThan(0)

    const redis = app.get(AppTechCacheService).redis
    const keys: string[] = []
    for await (const key of redis.scanIterator({
      MATCH: `${walnutCachePrefix()}_AUTH:INTENT:RATE:*`,
      COUNT: 200,
    })) {
      keys.push(...key)
    }

    expect(keys.length).toBeGreaterThan(0)
    for (const key of keys) {
      expect(key).not.toContain(web.deviceId)
      expect(key).toMatch(/:[0-9a-f]{32}$/)
    }
  })

  it('全流程：login_intent_* 审计 + exchange 的 sys_log_auth + 指标可读', async () => {
    const events: IWalnutAdminAuthAuditEvent[] = []
    const emitSpy = vi
      .spyOn(AuthAuditService.prototype, 'emit')
      .mockImplementation((event: IWalnutAdminAuthAuditEvent) => {
        events.push(event)
      })

    let ticket = ''
    let exchanged: IQrExchangeData | null = null

    try {
      const created = await createTicket()
      ticket = created.ticket!
      expectOk(await scan(confirmer, ticket), 'qr scan')
      expectOk(await confirm(confirmer, ticket, 'approve'), 'qr confirm')

      const res = await exchange(web, ticket)
      expectOk(res, 'qr exchange')
      exchanged = bodyOf<IQrExchangeData>(res).data
    } finally {
      emitSpy.mockRestore()
    }

    const intentRef = intentRefOf(ticket)

    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining([
        'login_intent_create',
        'login_intent_attach',
        'login_intent_approve',
        'login_intent_consume',
      ]),
    )

    const createEvent = events.find(
      (event) => event.type === 'login_intent_create' && event.outcome === 'success',
    )
    expect(createEvent).toMatchObject({
      kind: 'qr',
      intentRef,
      clientType: ClientType.ADMIN_WEB,
      deviceId: web.deviceId,
      reason: 'created',
    })

    const attachEvent = events.find(
      (event) => event.type === 'login_intent_attach' && event.outcome === 'success',
    )
    expect(attachEvent).toMatchObject({
      userId: fixture.userId,
      deviceId: confirmer.deviceId,
      clientType: ClientType.ADMIN_DESKTOP,
      intentRef,
    })

    const approveEvent = events.find(
      (event) => event.type === 'login_intent_approve' && event.outcome === 'success',
    )
    expect(approveEvent).toMatchObject({
      userId: fixture.userId,
      deviceId: confirmer.deviceId,
      clientType: ClientType.ADMIN_DESKTOP,
      intentRef,
      meta: { method: 'confirm' },
    })

    const consumeEvent = events.find(
      (event) => event.type === 'login_intent_consume' && event.outcome === 'success',
    )
    expect(consumeEvent).toMatchObject({
      intentRef,
      clientType: ClientType.ADMIN_WEB,
      deviceId: web.deviceId,
      userId: fixture.userId,
    })

    const rows = await authLogsFor(intentRef)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      type: 'qrcode',
      identifier: `qr:${intentRef}`,
      success: true,
      client_type: ClientType.ADMIN_WEB,
      realm: Realm.ADMIN,
      device_id: web.deviceId,
      user_id: fixture.userId,
      user_name: null,
    })
    expect(rows[0]!.msg).toBeTruthy()
    expect(JSON.stringify(rows[0])).not.toContain(ticket)
    expect(JSON.stringify(rows[0])).not.toContain(exchanged.accessToken)
    expect(JSON.stringify(rows[0])).not.toContain(exchanged.sessionKey)

    const rendered = await app.get(MetricsService).render()
    expect(rendered).toContain(`# TYPE ${LOGIN_INTENT_METRIC_NAME} counter`)
    expect(rendered).toMatch(
      new RegExp(
        `${LOGIN_INTENT_METRIC_NAME}\\{kind="qr",action="create",client_type="admin-web",result="success"\\} [1-9]`,
      ),
    )
    expect(rendered).toMatch(
      new RegExp(
        `${LOGIN_INTENT_METRIC_NAME}\\{kind="qr",action="exchange",client_type="admin-web",result="success"\\} [1-9]`,
      ),
    )

    await signOutExchanged(exchanged)
  })

  it('40109 预检：reject + 同设备现役 RT → 40109，票保持 APPROVED 且不签发', async () => {
    // 默认已改为 replace；40109 旧流程需显式 reject 才触发。
    await setAdminWebPolicy({ onNewLogin: 'reject' })
    const tokens = await loginWeb()
    expect((await activeAdminWebRows()).length).toBe(1)

    const ticket = await approvedTicket()
    const beforeExchange = bodyOf<IQrStatusData>(await status(web, ticket)).data
    expect(beforeExchange.state).toBe('APPROVED')

    const blocked = await exchange(web, ticket)
    const blockedBody = bodyOf(blocked)
    expect(blockedBody.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH)

    // 票未被消费：仍是 APPROVED，且现役 RT 行数没有增加。
    const afterBlocked = bodyOf<IQrStatusData>(await status(web, ticket)).data
    expect(afterBlocked.state).toBe('APPROVED')
    expect((await activeAdminWebRows()).length).toBe(1)

    const failureRows = await authLogsFor(intentRefOf(ticket))
    expect(failureRows).toHaveLength(1)
    expect(failureRows[0]).toMatchObject({
      success: false,
      client_type: ClientType.ADMIN_WEB,
      realm: Realm.ADMIN,
      device_id: web.deviceId,
    })

    // 先退出当前会话，再兑换同一张票：成功。
    await signOutWeb(tokens)
    expect((await activeAdminWebRows()).length).toBe(0)

    const retried = await exchange(web, ticket)
    expectOk(retried, 'exchange after signout')
    const retriedData = bodyOf<IQrExchangeData>(retried).data
    expect(typeof retriedData.accessToken).toBe('string')
    expect(web.getCookie(WalnutAdminConstCookieKeys.RT_JTI)).toBeDefined()
    expect((await activeAdminWebRows()).length).toBe(1)

    await signOutExchanged(retriedData)
    await restoreAdminWebPolicy()
  })

  it('40109 预检：policy=replace → 兑换成功并撤销旧会话', async () => {
    await setAdminWebPolicy({ onNewLogin: 'replace' })

    try {
      await loginWeb()
      expect((await activeAdminWebRows()).length).toBe(1)

      const ticket = await approvedTicket()
      const res = await exchange(web, ticket)
      expectOk(res, 'exchange under replace')
      const exchanged = bodyOf<IQrExchangeData>(res).data
      expect(typeof exchanged.accessToken).toBe('string')

      const active = await activeAdminWebRows()
      expect(active).toHaveLength(1)

      const revoked = await web.pgDataSource.query<Array<{ c: number }>>(
        `SELECT count(*)::int AS c FROM auth_refresh_token
          WHERE user_id = $1 AND device_id = $2 AND client_type = 'admin-web' AND revoked = true`,
        [fixture.userId, web.deviceId],
      )
      expect(revoked[0]!.c).toBeGreaterThanOrEqual(1)

      await signOutExchanged(exchanged)
    } finally {
      await restoreAdminWebPolicy()
    }
  })

  it('40109 预检：policy=allow → 兑换成功（同设备旧会话让位）', async () => {
    await setAdminWebPolicy({ onNewLogin: 'allow', maxSessions: 5 })

    try {
      await loginWeb()
      const ticket = await approvedTicket()

      const res = await exchange(web, ticket)
      expectOk(res, 'exchange under allow')
      const exchanged = bodyOf<IQrExchangeData>(res).data
      expect((await activeAdminWebRows()).length).toBe(1)

      await signOutExchanged(exchanged)
    } finally {
      await restoreAdminWebPolicy()
    }
  })

  it('失败审计：过期 → 40051 + login_intent_expire；重复兑换 → 40052 + login_intent_reuse', async () => {
    const events: IWalnutAdminAuthAuditEvent[] = []
    const emitSpy = vi
      .spyOn(AuthAuditService.prototype, 'emit')
      .mockImplementation((event: IWalnutAdminAuthAuditEvent) => {
        events.push(event)
      })

    let expiredTicket = ''
    let reusedTicket = ''
    let reusedSession: IQrExchangeData | null = null

    try {
      // 过期：与 Q1 spec 同一夹具手法（改索引 expiresAt + 删状态键）。
      const created = await createTicket()
      expiredTicket = created.ticket!
      const redis = app.get(AppTechCacheService).redis
      const indexKey = webIndexKeyOf(web.deviceId)
      const index = JSON.parse((await redis.get(indexKey)) ?? '{}') as { expiresAt: number }
      index.expiresAt = Date.now() - 1_000
      await redis.set(indexKey, JSON.stringify(index))
      await redis.del(stateKeyOf(expiredTicket))

      const expired = await exchange(web, expiredTicket)
      expect(bodyOf(expired).code).toBe(WalnutAdminConstAppResponseCode.QR_TICKET_EXPIRED)
      await redis.del(indexKey)

      // 重复兑换：先成功一次，再对同一张票 exchange。
      reusedTicket = await approvedTicket()
      reusedSession = await exchangeForSession(web, reusedTicket)
      const duplicate = await exchange(web, reusedTicket)
      expect(bodyOf(duplicate).code).toBe(WalnutAdminConstAppResponseCode.QR_TICKET_STATE_CONFLICT)
    } finally {
      emitSpy.mockRestore()
    }

    expect(
      events.some(
        (event) =>
          event.type === 'login_intent_expire' && event.intentRef === intentRefOf(expiredTicket),
      ),
    ).toBe(true)
    expect(
      events.some(
        (event) =>
          event.type === 'login_intent_reuse' && event.intentRef === intentRefOf(reusedTicket),
      ),
    ).toBe(true)

    const expiredRows = await authLogsFor(intentRefOf(expiredTicket))
    expect(expiredRows).toHaveLength(1)
    expect(expiredRows[0]).toMatchObject({
      success: false,
      identifier: `qr:${intentRefOf(expiredTicket)}`,
    })

    const reuseRows = await authLogsFor(intentRefOf(reusedTicket))
    expect(reuseRows).toHaveLength(2)
    expect(reuseRows.filter((row) => row.success === true)).toHaveLength(1)
    expect(reuseRows.filter((row) => row.success === false)).toHaveLength(1)

    // 收尾：撤掉 reuse 用例成功兑换的会话。
    if (reusedSession !== null) {
      await signOutExchanged(reusedSession)
    }
  })

  it('日志 canary：QR 成功链路日志 / 审计行不含 ticket / token / cookie / 账号 / 邮箱', async () => {
    const captured: string[] = []
    const levels = ['log', 'warn', 'error', 'debug', 'verbose'] as const
    const spies = levels.map((level) =>
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        captured.push(args.map(safeString).join(' '))
      }),
    )

    let ticket = ''
    let exchanged: IQrExchangeData | null = null

    try {
      const created = await createTicket()
      ticket = created.ticket!
      expectOk(await scan(confirmer, ticket), 'qr scan')
      expectOk(await confirm(confirmer, ticket, 'approve'), 'qr confirm')

      const res = await exchange(web, ticket)
      expectOk(res, 'qr exchange')
      exchanged = bodyOf<IQrExchangeData>(res).data

      // 失败链路也进 canary：重复兑换会走 sign guard + 异常过滤器 + 审计失败分支。
      const duplicate = await exchange(web, ticket)
      expect(bodyOf(duplicate).code).toBe(WalnutAdminConstAppResponseCode.QR_TICKET_STATE_CONFLICT)
    } finally {
      for (const spy of spies) spy.mockRestore()
    }

    const logText = captured.join('\n')
    const rows = await authLogsFor(intentRefOf(ticket))
    const auditText = JSON.stringify(rows)
    const refreshCookie = web.getCookie(WalnutAdminConstCookieKeys.RT_JTI) ?? ''

    for (const secret of [
      ticket,
      exchanged.accessToken,
      exchanged.sessionKey,
      refreshCookie,
      fixture.userName,
    ]) {
      if (secret === '') continue
      expect(logText, `logs leaked ${secret.slice(0, 8)}…`).not.toContain(secret)
      expect(auditText, `sys_log_auth leaked ${secret.slice(0, 8)}…`).not.toContain(secret)
    }

    expect(logText).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/i)
    expect(logText).not.toMatch(/\b1[3-9]\d{9}\b/)

    await signOutExchanged(exchanged)
  })
})

import type { NestExpressApplication } from '@nestjs/platform-express'
import type { IWalnutAdminAuthAuditEvent } from '@walnut-server/auth'
import type { KeyObject } from 'node:crypto'
import type { WalnutAuthTokens } from '../../helpers/api-client'
import type { WalnutRootUserFixture } from '../../helpers/auth-login'
import { Buffer } from 'node:buffer'
import { createHash, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto'
import * as process from 'node:process'
import {
  AuthAuditService,
  AuthDeviceKeyRepositoryService,
  hashLoginIntentHandle,
} from '@walnut-server/auth'
import { AppTechCacheService, getWalnutAdminCacheKey } from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppSettingKeys,
} from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  AuthRoutes,
  ClientType,
  DESKTOP_SUMMARY_SIGN_CONTEXT,
  DESKTOP_SUMMARY_VERSION,
  Realm,
  WalnutAdminConstAppResponseCode,
} from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../../helpers/api-client'
import { overrideAppSettings } from '../../helpers/app-settings'
import { cleanupRootUserFixture, registerRootUserFixture } from '../../helpers/auth-login'
import { decodeJwtPayload, performHttpOpaqueLoginWithClient } from '../../helpers/client-login'
import { createApiApp } from '../../helpers/create-api-app'

/**
 * 本机桌面端一键登录（device intent）真实 HTTP 全链（真实 PG + Redis + Q0 状态机）。
 *
 * 覆盖：create → status/claim(PENDING) → detail → summary（服务端签名验签）→ attach
 * → summary（attach 前后字段一致、无账号）→ approve（设备私钥签名）→ claim（AT/RT）
 * → 重复 claim / verifier 不匹配 / 设备不匹配 / challenge 不匹配 / 未注册 key /
 * 错误签名 / issuedAt 越窗 / 过期 / 开关 50301 / CAP 有与无 / admin-web 不能确认。
 * 摘要私钥是本套件临时生成的 Ed25519 PKCS#8；服务端只读取 env。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

interface IDeviceIntentData {
  intentId: string | null
  challenge: string
  verifier: string | null
  expiresAt: number
  matchCode: string
  pollAfterMs: number
  reused: boolean
  version: number
}

interface IDeviceStatusData {
  state: string
  version: number
  expiresAt: number
  approvedAt?: number | null
}

interface IDeviceDetailData {
  intentId: string
  state: string
  version: number
  expiresAt: number
  matchCode: string
  web: { origin: string; uaLabel: string; region: string | null }
  account: { userNameMasked: string }
}

interface IDeviceSummaryData {
  v: number
  intentId: string
  challenge: string
  origin: string
  uaLabel: string
  region: string
  matchCode: string
  createdAt: number
  expiresAt: number
  sig: string
}

/** 匿名摘要的完整键集合：任何账号 / 凭据字段出现都视为回归 */
const SUMMARY_PAYLOAD_KEYS = [
  'v',
  'intentId',
  'challenge',
  'origin',
  'uaLabel',
  'region',
  'matchCode',
  'createdAt',
  'expiresAt',
  'sig',
] as const

interface IDeviceDecisionData {
  state: string
  version: number
}

interface IDeviceClaimData {
  state: string
  pollAfterMs?: number
  expiresAt?: number
  accessToken?: string
  sessionKey?: string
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

/** 与桌面端 `device-key.ts` 同形的设备材料：base64url 原始 32 字节公钥 + sha256 前 16 字符 */
function newDeviceKeyMaterial() {
  const pair = generateKeyPairSync('ed25519')
  const jwk = pair.publicKey.export({ format: 'jwk' }) as { x?: string }
  const publicKey = jwk.x ?? ''
  const keyId = createHash('sha256')
    .update(Buffer.from(publicKey, 'base64url'))
    .digest('base64url')
    .slice(0, 16)

  return { privateKey: pair.privateKey, publicKey, keyId }
}

/** 与桌面端同形的批准 / 拒绝签名文本（换行分隔、无尾随换行） */
function buildApproveText(input: {
  intentId: string
  challenge: string
  decision: 'approve' | 'deny'
  issuedAt: number
}): string {
  return [
    'walnut-device-approve-v1',
    input.intentId,
    input.challenge,
    input.decision,
    String(input.issuedAt),
  ].join('\n')
}

function signDecision(
  privateKey: KeyObject,
  input: { intentId: string; challenge: string; decision: 'approve' | 'deny'; issuedAt: number },
): string {
  return sign(null, Buffer.from(buildApproveText(input), 'utf8'), privateKey).toString('base64url')
}

function expectNoSessionMaterial(data: unknown, label: string): void {
  const record = (data ?? {}) as Record<string, unknown>
  for (const key of ['accessToken', 'refreshToken', 'sessionKey', 'token']) {
    // 可选字符串字段在 class-transformer 的 booleanString 转换下会把 nil 归一成 null，
    // 所以「没有 token」= undefined 或 null，不能只断言 undefined。
    expect(record[key] ?? null, `${label} 不得返回 ${key}`).toBeNull()
  }
}

describe('device intent · 真实 HTTP + PG + Redis', () => {
  let app: NestExpressApplication
  let web: WalnutApiClient
  let confirmer: WalnutApiClient
  let appClient: WalnutApiClient
  let fixture: WalnutRootUserFixture
  let confirmerTokens: WalnutAuthTokens
  let restoreSettings: (() => Promise<void>) | null = null
  let deviceKey: ReturnType<typeof newDeviceKeyMaterial>
  let summaryKeyPair: { privateKey: KeyObject; publicKey: KeyObject }

  const previousAdmissionMode = process.env.AUTH_ADMISSION_MODE
  const previousSummaryKey = process.env.DESKTOP_SUMMARY_PRIVATE_KEY
  const seed8 = randomUUID().slice(0, 8)

  beforeAll(async () => {
    process.env.AUTH_ADMISSION_MODE = 'all'
    summaryKeyPair = generateKeyPairSync('ed25519')
    process.env.DESKTOP_SUMMARY_PRIVATE_KEY = summaryKeyPair.privateKey
      .export({ format: 'der', type: 'pkcs8' })
      .toString('base64url')

    app = await createApiApp()
    web = await WalnutApiClient.create(app)
    confirmer = await WalnutApiClient.create(app)
    appClient = await WalnutApiClient.create(app)

    // 一键登录默认关闭（seed app.auth.deviceLogin=0）：本套用例显式打开，关闭态另有专项用例。
    restoreSettings = await overrideAppSettings(app, {
      [WalnutAdminConstAppSettingKeys.APP_AUTH_DEVICE_LOGIN]: '1',
    })

    fixture = await registerRootUserFixture(app, web.pgDataSource, `dev-${seed8}`)
    confirmerTokens = await performHttpOpaqueLoginWithClient(confirmer, app, fixture, {
      'x-client-type': ClientType.ADMIN_DESKTOP,
    })
    confirmer.setAuth(confirmerTokens)
    await confirmer.seedMfaVerifiedCache(fixture.userId)

    deviceKey = newDeviceKeyMaterial()
    await app.get(AuthDeviceKeyRepositoryService).create({
      deviceId: confirmer.deviceId,
      keyId: deviceKey.keyId,
      publicKey: deviceKey.publicKey,
      deviceLabel: 'device-intent-spec',
      userId: fixture.userId,
    })
  })

  afterAll(async () => {
    if (restoreSettings !== null) {
      await restoreSettings()
    }

    if (app !== undefined) {
      await web.cleanupWalnutCacheKeys('AUTH:INTENT')

      await web.pgDataSource.query(
        `DELETE FROM sys_log_auth WHERE type = 'device' AND device_id = ANY($1::text[])`,
        [[confirmer.deviceId, web.deviceId, appClient.deviceId]],
      )

      await web.pgDataSource.query(
        'DELETE FROM auth_device_key WHERE device_id = ANY($1::text[])',
        [[confirmer.deviceId, web.deviceId, appClient.deviceId]],
      )
      await web.pgDataSource.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [
        fixture.userId,
      ])
      await web.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [fixture.userId])
      await web.pgDataSource.query('DELETE FROM sys_user_device WHERE user_id = $1', [
        fixture.userId,
      ])
      await web.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await cleanupRootUserFixture(web.pgDataSource, fixture)

      await web.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
        [web.deviceId, confirmer.deviceId, appClient.deviceId],
      ])

      await app.close()
    }

    if (previousAdmissionMode === undefined) {
      delete process.env.AUTH_ADMISSION_MODE
    } else {
      process.env.AUTH_ADMISSION_MODE = previousAdmissionMode
    }

    if (previousSummaryKey === undefined) {
      delete process.env.DESKTOP_SUMMARY_PRIVATE_KEY
    } else {
      process.env.DESKTOP_SUMMARY_PRIVATE_KEY = previousSummaryKey
    }
  })

  // ── 请求助手 ────────────────────────────────────────────────────────────────

  const intentPath = () => web.apiPath(AuthRoutes.DEVICE_INTENT)
  const statusPath = () => web.apiPath(AuthRoutes.DEVICE_INTENT_STATUS)
  const summaryPath = () => web.apiPath(AuthRoutes.DEVICE_INTENT_SUMMARY)
  const detailPath = () => web.apiPath(AuthRoutes.DEVICE_INTENT_DETAIL)
  const attachPath = () => web.apiPath(AuthRoutes.DEVICE_INTENT_ATTACH)
  const approvePath = () => web.apiPath(AuthRoutes.DEVICE_INTENT_APPROVE)
  const denyPath = () => web.apiPath(AuthRoutes.DEVICE_INTENT_DENY)
  const claimPath = () => web.apiPath(AuthRoutes.DEVICE_INTENT_CLAIM)

  async function createIntent(client: WalnutApiClient): Promise<IDeviceIntentData> {
    const res = await client.anon('POST', intentPath(), { replace: true })
    expectOk(res, 'device intent create')
    const data = bodyOf<IDeviceIntentData>(res).data
    expect(data.intentId).not.toBeNull()
    expect(data.verifier).not.toBeNull()
    return data
  }

  async function status(client: WalnutApiClient, intentId: string, verifier: string) {
    return client.anon('POST', statusPath(), { intentId, verifier })
  }

  async function claim(client: WalnutApiClient, intentId: string, verifier: string) {
    return client.anon('POST', claimPath(), { intentId, verifier })
  }

  /**
   * 主进程直连摘要：**没有** DEVICE_ID cookie、没有 x-device-id、没有 AT / 签名 / CAP。
   * 请求助手在整个套件里都临时摘掉设备 cookie —— 带 cookie 的调用会掩盖
   * `@WalnutAdminGuardDeviceFree` 缺失（DeviceGuard 在 cookie 存在时照样放行）。
   */
  async function summary(client: WalnutApiClient, intentId: string, challenge: string) {
    const deviceCookie = client.getCookie(WalnutAdminConstCookieKeys.DEVICE_ID)
    client.dropCookie(WalnutAdminConstCookieKeys.DEVICE_ID)
    try {
      return await client.unsigned(
        'POST',
        summaryPath(),
        { intentId, challenge },
        { 'x-client-type': ClientType.ADMIN_DESKTOP },
      )
    } finally {
      if (deviceCookie !== undefined) {
        client.setCookie(WalnutAdminConstCookieKeys.DEVICE_ID, deviceCookie)
      }
    }
  }

  async function detail(client: WalnutApiClient, intentId: string) {
    return client.root(
      'POST',
      detailPath(),
      { intentId },
      { 'x-client-type': ClientType.ADMIN_DESKTOP },
    )
  }

  async function attach(client: WalnutApiClient, intentId: string, challenge: string) {
    return client.root(
      'POST',
      attachPath(),
      { intentId, challenge },
      { 'x-client-type': ClientType.ADMIN_DESKTOP },
    )
  }

  async function approve(
    client: WalnutApiClient,
    input: {
      intentId: string
      challenge: string
      keyId?: string
      signature?: string
      issuedAt?: number
      decision?: 'approve' | 'deny'
    },
  ) {
    const issuedAt = input.issuedAt ?? Date.now()
    const decision = input.decision ?? 'approve'
    const signature =
      input.signature ??
      signDecision(deviceKey.privateKey, {
        intentId: input.intentId,
        challenge: input.challenge,
        decision,
        issuedAt,
      })

    return client.root(
      'POST',
      approvePath(),
      {
        intentId: input.intentId,
        challenge: input.challenge,
        decision,
        keyId: input.keyId ?? deviceKey.keyId,
        signature,
        issuedAt,
      },
      { 'x-client-type': ClientType.ADMIN_DESKTOP },
    )
  }

  async function deny(
    client: WalnutApiClient,
    input: {
      intentId: string
      challenge: string
      keyId?: string
      signature?: string
      issuedAt?: number
    },
  ) {
    const issuedAt = input.issuedAt ?? Date.now()
    const signature =
      input.signature ??
      signDecision(deviceKey.privateKey, {
        intentId: input.intentId,
        challenge: input.challenge,
        decision: 'deny',
        issuedAt,
      })

    return client.root(
      'POST',
      denyPath(),
      {
        intentId: input.intentId,
        challenge: input.challenge,
        decision: 'deny',
        keyId: input.keyId ?? deviceKey.keyId,
        signature,
        issuedAt,
      },
      { 'x-client-type': ClientType.ADMIN_DESKTOP },
    )
  }

  async function approvedIntent(): Promise<IDeviceIntentData> {
    const created = await createIntent(web)
    expectOk(await attach(confirmer, created.intentId!, created.challenge), 'device attach')
    expectOk(
      await approve(confirmer, { intentId: created.intentId!, challenge: created.challenge }),
      'device approve',
    )
    return created
  }

  /** 释放这次 claim 签发的会话（测试夹具走管理通道撤销 RT 行，避免依赖 CAP 状态的 signout） */
  async function releaseClaimed(client: WalnutApiClient): Promise<void> {
    await web.pgDataSource.query(
      `UPDATE auth_refresh_token
          SET revoked = true, revoke_reason = 'forceQuitOffline'
        WHERE user_id = $1 AND device_id = $2 AND client_type = 'admin-web' AND revoked = false`,
      [fixture.userId, client.deviceId],
    )
    client.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
    client.setAuth(null)
  }

  async function expectCode(
    response: Awaited<ReturnType<WalnutApiClient['anon']>>,
    code: number,
    label: string,
  ): Promise<void> {
    const body = bodyOf(response)
    expect(body.code, `${label}: HTTP ${response.status} body=${JSON.stringify(body)}`).toBe(code)
  }

  /** 直接改 Redis 里的票值（模拟时间边界 / 绑定冲突；与业务代码同一键族） */
  async function patchIntentState(intentId: string, patch: Record<string, unknown>): Promise<void> {
    const redis = app.get(AppTechCacheService).redis
    const key = getWalnutAdminCacheKey(
      WalnutAdminConstAppCacheKeys.AUTH_INTENT_STATE.replace(
        '{idHash}',
        hashLoginIntentHandle(intentId),
      ),
    )
    const raw = await redis.get(key)
    const record = JSON.parse(raw ?? '{}') as Record<string, unknown>
    Object.assign(record, patch)
    await redis.set(key, JSON.stringify(record))
  }

  /** 摘要验签：桌面端按 contract 字段顺序重建 canonical JSON 再验 Ed25519 */
  function verifySummary(data: IDeviceSummaryData, label: string): void {
    const payload: Record<string, unknown> = {
      v: data.v,
      intentId: data.intentId,
      challenge: data.challenge,
      origin: data.origin,
      uaLabel: data.uaLabel,
      region: data.region,
      matchCode: data.matchCode,
      createdAt: data.createdAt,
      expiresAt: data.expiresAt,
    }

    const text = `${DESKTOP_SUMMARY_SIGN_CONTEXT}\n${JSON.stringify(payload)}`
    const publicKey = (summaryKeyPair.publicKey.export({ format: 'jwk' }) as { x?: string }).x ?? ''

    expect(
      verify(
        null,
        Buffer.from(text, 'utf8'),
        summaryKeyPair.publicKey,
        Buffer.from(data.sig, 'base64url'),
      ),
      `${label}: 服务端摘要签名必须能被内置公钥验证（client key ${publicKey.slice(0, 6)}…）`,
    ).toBe(true)
  }

  // ── 主链 ────────────────────────────────────────────────────────────────────

  it('create → status/claim(PENDING) → detail → summary → attach → approve → claim', async () => {
    const created = await createIntent(web)
    expect(created.challenge.length).toBeGreaterThan(30)
    expect(created.verifier!.length).toBeGreaterThan(30)
    expect(created.matchCode).toMatch(/^\d{6}$/)
    expect(created.expiresAt).toBeGreaterThan(Date.now())
    expect(created.reused).toBe(false)
    expect(created.pollAfterMs).toBeGreaterThan(0)
    expectNoSessionMaterial(created, 'create')

    const pending = bodyOf<IDeviceStatusData>(
      await status(web, created.intentId!, created.verifier!),
    ).data
    expect(pending.state).toBe('PENDING')
    expectNoSessionMaterial(pending, 'status')

    // claim 未批准时是 200 PENDING（轮询），不是错误、也不签发 token
    const pendingClaim = bodyOf<IDeviceClaimData>(
      await claim(web, created.intentId!, created.verifier!),
    ).data
    expect(pendingClaim.state).toBe('PENDING')
    expect(pendingClaim.pollAfterMs).toBeGreaterThan(0)
    expectNoSessionMaterial(pendingClaim, 'claim pending')

    const detailRes = await detail(confirmer, created.intentId!)
    expectOk(detailRes, 'device detail')
    const detailData = bodyOf<IDeviceDetailData>(detailRes).data
    expect(detailData.state).toBe('PENDING')
    expect(detailData.matchCode).toBe(created.matchCode)
    expect(detailData.web.origin).toMatch(/^https?:\/\//)
    expect(detailData.web.uaLabel.length).toBeGreaterThan(0)
    expect(detailData.account.userNameMasked).toContain('*')
    expectNoSessionMaterial(detailData, 'detail')

    const summaryBeforeAttach = await summary(web, created.intentId!, created.challenge)
    expectOk(summaryBeforeAttach, 'device summary')
    const beforeData = bodyOf<IDeviceSummaryData>(summaryBeforeAttach).data
    expect(beforeData.v).toBe(DESKTOP_SUMMARY_VERSION)
    expect(beforeData.intentId).toBe(created.intentId)
    expect(beforeData.challenge).toBe(created.challenge)
    expect(beforeData.matchCode).toBe(created.matchCode)
    verifySummary(beforeData, 'summary before attach')
    expectNoSessionMaterial(beforeData, 'summary')
    expect(Object.keys(beforeData).sort()).toEqual([...SUMMARY_PAYLOAD_KEYS].sort())
    // 匿名摘要只含展示信息：账号（原文 / 掩码）、userId、verifier、Web deviceId 都不能出现
    expect(beforeData).not.toHaveProperty('confirmer')
    expect(JSON.stringify(beforeData)).not.toContain('userNameMasked')
    expect(JSON.stringify(beforeData)).not.toContain(created.verifier!)
    expect(JSON.stringify(beforeData)).not.toContain(web.deviceId)

    const attachRes = await attach(confirmer, created.intentId!, created.challenge)
    expectOk(attachRes, 'device attach')
    const attached = bodyOf<IDeviceDecisionData>(attachRes).data
    expect(attached.state).toBe('ATTACHED')
    expectNoSessionMaterial(attached, 'attach')

    const summaryAfterAttach = bodyOf<IDeviceSummaryData>(
      await summary(web, created.intentId!, created.challenge),
    ).data
    // attach 只影响状态机（approve 需要），不改变匿名摘要的任何字段。
    expect(summaryAfterAttach).toEqual(beforeData)
    expect(Object.keys(summaryAfterAttach).sort()).toEqual([...SUMMARY_PAYLOAD_KEYS].sort())
    expect(summaryAfterAttach).not.toHaveProperty('confirmer')
    expect(JSON.stringify(summaryAfterAttach)).not.toContain('userNameMasked')
    verifySummary(summaryAfterAttach, 'summary after attach')

    const approveRes = await approve(confirmer, {
      intentId: created.intentId!,
      challenge: created.challenge,
    })
    expectOk(approveRes, 'device approve')
    const approved = bodyOf<IDeviceDecisionData>(approveRes).data
    expect(approved.state).toBe('APPROVED')
    expectNoSessionMaterial(approved, 'approve')

    const approvedStatus = bodyOf<IDeviceStatusData>(
      await status(web, created.intentId!, created.verifier!),
    ).data
    expect(approvedStatus.state).toBe('APPROVED')
    expect(typeof approvedStatus.approvedAt).toBe('number')

    const claimRes = await claim(web, created.intentId!, created.verifier!)
    expectOk(claimRes, 'device claim')
    const claimed = bodyOf<IDeviceClaimData>(claimRes).data
    expect(claimed.state).toBe('CLAIMED')
    expect(typeof claimed.accessToken).toBe('string')
    expect(typeof claimed.sessionKey).toBe('string')
    expect(claimed.clientType).toBe(ClientType.ADMIN_WEB)
    expect(claimed.refreshToken).toBeUndefined()
    expect(web.getCookie(WalnutAdminConstCookieKeys.RT_JTI)).toBeDefined()

    const claims = decodeJwtPayload(claimed.accessToken!)
    expect(claims.realm).toBe(Realm.ADMIN)
    expect(claims.ct).toBe(ClientType.ADMIN_WEB)

    // 重复 claim：票已 CONSUMED → 40062
    await expectCode(
      await claim(web, created.intentId!, created.verifier!),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_STATE_CONFLICT,
      'duplicate claim',
    )

    // 用掉这次会话，后续用例可复用同一设备
    await releaseClaimed(web)
  })

  it('审计全链：login_intent_*（kind=device）+ sys_log_auth(type=device、identifier=device:<ref>)', async () => {
    const events: IWalnutAdminAuthAuditEvent[] = []
    const emitSpy = vi
      .spyOn(AuthAuditService.prototype, 'emit')
      .mockImplementation((event: IWalnutAdminAuthAuditEvent) => {
        events.push(event)
      })

    let created: IDeviceIntentData | null = null
    let claimed: IDeviceClaimData | null = null
    let duplicateCode: number | undefined

    try {
      created = await createIntent(web)
      expectOk(await attach(confirmer, created.intentId!, created.challenge), 'audit attach')
      expectOk(
        await approve(confirmer, { intentId: created.intentId!, challenge: created.challenge }),
        'audit approve',
      )
      const claimRes = await claim(web, created.intentId!, created.verifier!)
      expectOk(claimRes, 'audit claim')
      claimed = bodyOf<IDeviceClaimData>(claimRes).data

      // 重放已消费票：应在审计里留下 consume failure + login_intent_reuse + sys_log_auth 失败行
      duplicateCode = bodyOf(await claim(web, created.intentId!, created.verifier!)).code
    } finally {
      emitSpy.mockRestore()
    }

    expect(created).not.toBeNull()
    expect(claimed?.state).toBe('CLAIMED')
    expect(duplicateCode).toBe(WalnutAdminConstAppResponseCode.DEVICE_INTENT_STATE_CONFLICT)

    const intentRef = hashLoginIntentHandle(created.intentId!).slice(0, 12)
    const intentEvents = events.filter((event) => String(event.type).startsWith('login_intent_'))

    expect(intentEvents.map((event) => `${event.type}:${event.outcome}`)).toEqual(
      expect.arrayContaining([
        'login_intent_create:success',
        'login_intent_attach:success',
        'login_intent_approve:success',
        'login_intent_consume:success',
        'login_intent_consume:failure',
        'login_intent_reuse:failure',
      ]),
    )

    for (const event of intentEvents) {
      expect(event.kind, `${event.type} kind`).toBe('device')
      expect(event.intentRef, `${event.type} intentRef`).toBe(intentRef)
    }

    expect(
      intentEvents.find(
        (event) => event.type === 'login_intent_create' && event.outcome === 'success',
      ),
    ).toMatchObject({
      kind: 'device',
      intentRef,
      clientType: ClientType.ADMIN_WEB,
      deviceId: web.deviceId,
      realm: Realm.ADMIN,
      reason: 'created',
    })
    expect(
      intentEvents.find(
        (event) => event.type === 'login_intent_attach' && event.outcome === 'success',
      ),
    ).toMatchObject({
      userId: fixture.userId,
      deviceId: confirmer.deviceId,
      clientType: ClientType.ADMIN_DESKTOP,
      intentRef,
    })
    expect(
      intentEvents.find(
        (event) => event.type === 'login_intent_approve' && event.outcome === 'success',
      ),
    ).toMatchObject({
      userId: fixture.userId,
      deviceId: confirmer.deviceId,
      clientType: ClientType.ADMIN_DESKTOP,
      intentRef,
      meta: { method: 'signature' },
    })
    expect(
      intentEvents.find(
        (event) => event.type === 'login_intent_consume' && event.outcome === 'success',
      ),
    ).toMatchObject({
      intentRef,
      clientType: ClientType.ADMIN_WEB,
      deviceId: web.deviceId,
      userId: fixture.userId,
      realm: Realm.ADMIN,
      reason: 'issued',
    })

    const rows = await web.pgDataSource.query<IAuthLogRow[]>(
      `SELECT type, identifier, success, client_type, realm, device_id, user_id, user_name, msg
         FROM sys_log_auth
        WHERE type = 'device' AND identifier = $1
        ORDER BY authenticated_at ASC`,
      [`device:${intentRef}`],
    )

    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      type: 'device',
      identifier: `device:${intentRef}`,
      success: true,
      client_type: ClientType.ADMIN_WEB,
      realm: Realm.ADMIN,
      device_id: web.deviceId,
      user_id: fixture.userId,
      user_name: null,
    })
    expect(rows[1]).toMatchObject({
      type: 'device',
      identifier: `device:${intentRef}`,
      success: false,
      client_type: ClientType.ADMIN_WEB,
      realm: Realm.ADMIN,
      device_id: web.deviceId,
      user_id: fixture.userId,
      user_name: null,
    })
    expect(rows[0]!.msg).toBeTruthy()
    expect(rows[1]!.msg).toBeTruthy()

    // 审计行只落摘要 / 枚举 / id：不得出现 intentId、verifier、challenge、token 原文。
    const serializedRows = JSON.stringify(rows)
    for (const secret of [
      created.intentId!,
      created.verifier!,
      created.challenge,
      claimed.accessToken!,
      claimed.sessionKey!,
    ]) {
      expect(serializedRows, 'sys_log_auth must not leak secrets').not.toContain(secret)
    }

    await releaseClaimed(web)
  })

  it('summary：无 DEVICE_ID cookie / 无 x-device-id 的主进程直连 → 200 + 可验签', async () => {
    const created = await createIntent(web)
    const deviceCookie = web.getCookie(WalnutAdminConstCookieKeys.DEVICE_ID)
    expect(deviceCookie).toBeTruthy()

    // 真实主进程形态：不发送任何设备身份（cookie 与 x-device-id 都没有），只声明端。
    web.dropCookie(WalnutAdminConstCookieKeys.DEVICE_ID)
    try {
      const response = await web.unsigned(
        'POST',
        summaryPath(),
        { intentId: created.intentId, challenge: created.challenge },
        { 'x-client-type': ClientType.ADMIN_DESKTOP },
      )
      expectOk(response, 'device summary without device identity')
      const data = bodyOf<IDeviceSummaryData>(response).data
      expect(data.v).toBe(DESKTOP_SUMMARY_VERSION)
      expect(data.intentId).toBe(created.intentId)
      expect(Object.keys(data).sort()).toEqual([...SUMMARY_PAYLOAD_KEYS].sort())
      expect(JSON.stringify(data)).not.toContain('userNameMasked')
      verifySummary(data, 'summary without device identity')
      expectNoSessionMaterial(data, 'summary without device identity')
    } finally {
      web.setCookie(WalnutAdminConstCookieKeys.DEVICE_ID, deviceCookie!)
    }
  })

  it('未知 intent / verifier 不匹配 / Web 设备不匹配统一 40060', async () => {
    const unknownId = `never-issued-${randomUUID()}`
    const dummyVerifier = 'never-issued-verifier'

    await expectCode(
      await status(web, unknownId, dummyVerifier),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
      'unknown status',
    )
    await expectCode(
      await claim(web, unknownId, dummyVerifier),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
      'unknown claim',
    )
    await expectCode(
      await summary(web, unknownId, 'x'.repeat(32)),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
      'unknown summary',
    )
    await expectCode(
      await detail(confirmer, unknownId),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
      'unknown detail',
    )
    await expectCode(
      await attach(confirmer, unknownId, 'x'.repeat(32)),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
      'unknown attach',
    )
    await expectCode(
      await approve(confirmer, { intentId: unknownId, challenge: 'x'.repeat(32) }),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
      'unknown approve',
    )

    // verifier 不匹配：与「不存在」同一个码，不区分原因
    const created = await createIntent(web)
    await expectCode(
      await status(web, created.intentId!, 'wrong-verifier'),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
      'status verifier mismatch',
    )
    await expectCode(
      await claim(web, created.intentId!, 'wrong-verifier'),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
      'claim verifier mismatch',
    )
    // challenge 不匹配同样统一 40060（summary 在未 attach 前不区分存在性）
    await expectCode(
      await summary(web, created.intentId!, 'wrong-challenge'),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
      'summary challenge mismatch',
    )

    // 另一个 Web 设备（不同 DEVICE_ID）看不到这张票
    await expectCode(
      await status(appClient, created.intentId!, created.verifier!),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
      'status web device mismatch',
    )
    await expectCode(
      await claim(appClient, created.intentId!, created.verifier!),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
      'claim web device mismatch',
    )
  })

  it('attach：challenge 不匹配 40060；不同设备重复绑定 40063', async () => {
    const created = await createIntent(web)

    await expectCode(
      await attach(confirmer, created.intentId!, 'wrong-challenge'),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID,
      'attach challenge mismatch',
    )
    expectOk(await attach(confirmer, created.intentId!, created.challenge), 'attach first binding')

    // 模拟「另一台桌面端已绑定」：直接改票内 attach.deviceId（测试夹具）
    await patchIntentState(created.intentId!, {
      attach: {
        userId: fixture.userId,
        realm: Realm.ADMIN,
        deviceId: 'd1_other_desktop',
        clientType: ClientType.ADMIN_DESKTOP,
        sid: 'other-sid',
        at: Date.now(),
      },
    })

    await expectCode(
      await attach(confirmer, created.intentId!, created.challenge),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_ALREADY_ATTACHED,
      'attach second binding',
    )
  })

  it('approve / deny 必须先 attach：PENDING 直接确认 → 40062，attach 后同一票可批准', async () => {
    const created = await createIntent(web)

    await expectCode(
      await approve(confirmer, { intentId: created.intentId!, challenge: created.challenge }),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_STATE_CONFLICT,
      'approve before attach',
    )
    await expectCode(
      await deny(confirmer, { intentId: created.intentId!, challenge: created.challenge }),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_STATE_CONFLICT,
      'deny before attach',
    )

    const pending = bodyOf<IDeviceStatusData>(
      await status(web, created.intentId!, created.verifier!),
    ).data
    expect(pending.state).toBe('PENDING')

    // attach 后同一 intent 可正常批准：摘要去账号不改变「确认以 attach 为前提」。
    expectOk(
      await attach(confirmer, created.intentId!, created.challenge),
      'attach after failed decision',
    )
    const approved = bodyOf<IDeviceDecisionData>(
      await approve(confirmer, { intentId: created.intentId!, challenge: created.challenge }),
    ).data
    expect(approved.state).toBe('APPROVED')
  })

  it('approve：未注册 key 40065；错误签名 / challenge / issuedAt / decision 40064', async () => {
    const created = await createIntent(web)
    expectOk(await attach(confirmer, created.intentId!, created.challenge), 'attach for approve')

    const otherKey = newDeviceKeyMaterial()
    await expectCode(
      await approve(confirmer, {
        intentId: created.intentId!,
        challenge: created.challenge,
        keyId: otherKey.keyId,
      }),
      WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID,
      'approve unregistered key',
    )

    await expectCode(
      await approve(confirmer, {
        intentId: created.intentId!,
        challenge: created.challenge,
        signature: signDecision(otherKey.privateKey, {
          intentId: created.intentId!,
          challenge: created.challenge,
          decision: 'approve',
          issuedAt: Date.now(),
        }),
      }),
      WalnutAdminConstAppResponseCode.DEVICE_SIGNATURE_INVALID,
      'approve wrong signature',
    )

    await expectCode(
      await approve(confirmer, {
        intentId: created.intentId!,
        challenge: 'wrong-challenge',
      }),
      WalnutAdminConstAppResponseCode.DEVICE_SIGNATURE_INVALID,
      'approve challenge mismatch',
    )

    await expectCode(
      await approve(confirmer, {
        intentId: created.intentId!,
        challenge: created.challenge,
        issuedAt: Date.now() - 61_000,
      }),
      WalnutAdminConstAppResponseCode.DEVICE_SIGNATURE_INVALID,
      'approve issuedAt out of window',
    )

    await expectCode(
      await approve(confirmer, {
        intentId: created.intentId!,
        challenge: created.challenge,
        decision: 'deny',
      }),
      WalnutAdminConstAppResponseCode.DEVICE_SIGNATURE_INVALID,
      'approve decision mismatch',
    )

    // 失败尝试不改变票状态，也不签发任何 token
    const stillAttached = bodyOf<IDeviceStatusData>(
      await status(web, created.intentId!, created.verifier!),
    ).data
    expect(stillAttached.state).toBe('ATTACHED')

    // 已吊销的 key 不再是 active（40065）；换一把新 active key 供后续用例继续走正常路径
    const repository = app.get(AuthDeviceKeyRepositoryService)
    const revokedKeyId = deviceKey.keyId
    expect(await repository.revokeByKeyId(revokedKeyId)).toBe(true)
    await expectCode(
      await approve(confirmer, {
        intentId: created.intentId!,
        challenge: created.challenge,
        keyId: revokedKeyId,
      }),
      WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID,
      'approve revoked key',
    )

    deviceKey = newDeviceKeyMaterial()
    await repository.create({
      deviceId: confirmer.deviceId,
      keyId: deviceKey.keyId,
      publicKey: deviceKey.publicKey,
      deviceLabel: 'device-intent-spec-2',
      userId: fixture.userId,
    })
  })

  it('deny：设备签名落地 DENIED；之后 claim 40062', async () => {
    const created = await createIntent(web)
    expectOk(await attach(confirmer, created.intentId!, created.challenge), 'attach for deny')

    const res = await deny(confirmer, {
      intentId: created.intentId!,
      challenge: created.challenge,
    })
    expectOk(res, 'device deny')
    const data = bodyOf<IDeviceDecisionData>(res).data
    expect(data.state).toBe('DENIED')
    expectNoSessionMaterial(data, 'deny')

    await expectCode(
      await claim(web, created.intentId!, created.verifier!),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_STATE_CONFLICT,
      'claim denied intent',
    )
  })

  it('过期：summary / attach / approve 明确 40061（不消费、不签发）', async () => {
    const summaryIntent = await createIntent(web)
    await patchIntentState(summaryIntent.intentId!, { expiresAt: Date.now() - 1_000 })
    await expectCode(
      await summary(web, summaryIntent.intentId!, summaryIntent.challenge),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_EXPIRED,
      'expired summary',
    )

    const attachIntent = await createIntent(web)
    await patchIntentState(attachIntent.intentId!, { attachDeadline: Date.now() - 1_000 })
    await expectCode(
      await attach(confirmer, attachIntent.intentId!, attachIntent.challenge),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_EXPIRED,
      'expired attach',
    )

    const approveIntent = await createIntent(web)
    expectOk(
      await attach(confirmer, approveIntent.intentId!, approveIntent.challenge),
      'attach before expiry',
    )
    await patchIntentState(approveIntent.intentId!, { attachDeadline: Date.now() - 1_000 })
    await expectCode(
      await approve(confirmer, {
        intentId: approveIntent.intentId!,
        challenge: approveIntent.challenge,
      }),
      WalnutAdminConstAppResponseCode.DEVICE_INTENT_EXPIRED,
      'expired approve',
    )
  })

  it('admin-web 会话不能做确认端（40122），票保持 PENDING', async () => {
    const adminWebTokens = await performHttpOpaqueLoginWithClient(appClient, app, fixture)
    appClient.setAuth(adminWebTokens)
    await appClient.seedMfaVerifiedCache(fixture.userId)

    const created = await createIntent(web)
    await expectCode(
      await detail(appClient, created.intentId!),
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
      'admin-web detail',
    )

    const current = bodyOf<IDeviceStatusData>(
      await status(web, created.intentId!, created.verifier!),
    ).data
    expect(current.state).toBe('PENDING')

    expectOk(
      await appClient.root('POST', appClient.apiPath(AuthRoutes.SIGNOUT)),
      'signout admin-web',
    )
    appClient.setAuth(null)
  })

  it('claim：带 CAP 与完全不带 CAP 都成功；普通 admin-web 端点仍要求 CAP', async () => {
    // 带 CAP（web 握手期已拿到 CAPJS_TOKEN）
    const withCap = await approvedIntent()
    const capped = bodyOf<IDeviceClaimData>(
      await claim(web, withCap.intentId!, withCap.verifier!),
    ).data
    expect(capped.state).toBe('CLAIMED')
    expect(web.getCookie(WalnutAdminConstCookieKeys.RT_JTI)).toBeDefined()
    await releaseClaimed(web)

    // 普通 admin-web 端点仍要求 CAP：另起一个 admin-web 会话，丢掉 CAP cookie → 40116 / 40117
    const adminWebTokens = await performHttpOpaqueLoginWithClient(appClient, app, fixture)
    appClient.setAuth(adminWebTokens)
    await appClient.seedMfaVerifiedCache(fixture.userId)
    const capCookie = appClient.getCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN)
    expect(capCookie).toBeDefined()
    appClient.dropCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN)
    const permissionsBody = bodyOf(
      await appClient.root('GET', appClient.apiPath('/auth/permissions')),
    )
    expect([40116, 40117]).toContain(permissionsBody.code)
    if (capCookie !== undefined) {
      appClient.setCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN, capCookie)
    }
    await releaseClaimed(appClient)

    // 完全不带 CAP token：claim 的 CAP 意图 `login-intent` 让端点免 CAP
    const withoutCap = await approvedIntent()
    const dropped = web.getCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN)
    expect(dropped).toBeDefined()
    web.dropCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN)
    try {
      const res = await claim(web, withoutCap.intentId!, withoutCap.verifier!)
      expectOk(res, 'claim without cap token')
      const data = bodyOf<IDeviceClaimData>(res).data
      expect(data.state).toBe('CLAIMED')
      expect(data.accessToken).toBeTruthy()
      await releaseClaimed(web)
    } finally {
      if (dropped !== undefined) {
        web.setCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN, dropped)
      }
    }
  })

  it('摘要篡改：改动任一被签字段后签名校验失败', async () => {
    const created = await createIntent(web)
    const res = await summary(web, created.intentId!, created.challenge)
    expectOk(res, 'summary for tamper')
    const data = bodyOf<IDeviceSummaryData>(res).data

    const tampered: IDeviceSummaryData = {
      ...data,
      matchCode: data.matchCode === '000000' ? '111111' : '000000',
    }
    const payload = {
      v: tampered.v,
      intentId: tampered.intentId,
      challenge: tampered.challenge,
      origin: tampered.origin,
      uaLabel: tampered.uaLabel,
      region: tampered.region,
      matchCode: tampered.matchCode,
      createdAt: tampered.createdAt,
      expiresAt: tampered.expiresAt,
    }
    const text = `${DESKTOP_SUMMARY_SIGN_CONTEXT}\n${JSON.stringify(payload)}`

    expect(
      verify(
        null,
        Buffer.from(text, 'utf8'),
        summaryKeyPair.publicKey,
        Buffer.from(tampered.sig, 'base64url'),
      ),
      '篡改 matchCode 后签名必须失败',
    ).toBe(false)
  })

  it('开关关闭：所有 device 端点 50301，且不消费票、不签发 token', async () => {
    const approved = await approvedIntent()
    const offRestore = await overrideAppSettings(app, {
      [WalnutAdminConstAppSettingKeys.APP_AUTH_DEVICE_LOGIN]: '0',
    })

    try {
      const issuedAt = Date.now()
      const cases: Array<{
        label: string
        response: Awaited<ReturnType<WalnutApiClient['anon']>>
      }> = [
        { label: 'create', response: await web.anon('POST', intentPath(), { replace: true }) },
        {
          label: 'status',
          response: await status(web, approved.intentId!, approved.verifier!),
        },
        {
          label: 'summary',
          response: await summary(web, approved.intentId!, approved.challenge),
        },
        { label: 'detail', response: await detail(confirmer, approved.intentId!) },
        {
          label: 'attach',
          response: await attach(confirmer, approved.intentId!, approved.challenge),
        },
        {
          label: 'approve',
          response: await approve(confirmer, {
            intentId: approved.intentId!,
            challenge: approved.challenge,
            issuedAt,
          }),
        },
        {
          label: 'deny',
          response: await deny(confirmer, {
            intentId: approved.intentId!,
            challenge: approved.challenge,
            issuedAt,
          }),
        },
        {
          label: 'claim',
          response: await claim(web, approved.intentId!, approved.verifier!),
        },
      ]

      for (const { label, response } of cases) {
        await expectCode(
          response,
          WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN,
          `deviceLogin=0 ${label}`,
        )
        expectNoSessionMaterial(bodyOf(response).data, `deviceLogin=0 ${label}`)
      }
    } finally {
      await offRestore()
    }

    // 开关恢复后同一张票仍可领取（关闭期间没有被消费）
    const res = await claim(web, approved.intentId!, approved.verifier!)
    expectOk(res, 'claim after switch restore')
    const data = bodyOf<IDeviceClaimData>(res).data
    expect(data.state).toBe('CLAIMED')
    await releaseClaimed(web)
  })
})

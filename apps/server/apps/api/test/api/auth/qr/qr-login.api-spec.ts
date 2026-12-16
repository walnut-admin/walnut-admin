import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutAuthTokens } from '../../helpers/api-client'
import type { WalnutRootUserFixture } from '../../helpers/auth-login'
import { createHmac, randomUUID } from 'node:crypto'
import * as process from 'node:process'
import { AuthSharedService, hashLoginIntentHandle } from '@walnut-server/auth'
import {
  AppTechCacheAppSettingsService,
  AppTechCacheService,
  getWalnutAdminCacheKey,
} from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
  WalnutAdminConstAppSettingKeys,
} from '@walnut-server/const/app/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { SysUserSharedService } from '@walnut-server/identity'
import { AuthRoutes, ClientType, Realm } from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { buildSignRaw, MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../../helpers/api-client'
import { overrideAppSettings } from '../../helpers/app-settings'
import { cleanupRootUserFixture, registerRootUserFixture } from '../../helpers/auth-login'
import { decodeJwtPayload, performHttpOpaqueLoginWithClient } from '../../helpers/client-login'
import { createApiApp } from '../../helpers/create-api-app'
import { generateNonce } from '../../helpers/sign-handshake'

/**
 * Q1 · QR 登录真实 HTTP 全链（计划 self-built-qr-device-login-plan §3.1 / §3.2 / §7.3）。
 *
 * 真实 PG + 真实 Redis + 真实 Q0 状态机，不 mock：
 * create → scan（admin-desktop）→ confirm → status → exchange；重复兑换 / 过期 / 取消 /
 * Web device 不匹配 / 跨 realm / CAP 有和无 / 开关关闭。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

interface IQrTicketData {
  ticket: string | null
  expiresAt: number
  matchCode: string
  qrPayload: string | null
  reused: boolean
  version: number
  targetRealm: string | null
}

interface IQrStatusData {
  state: string
  version: number
  targetRealm: string | null
  approved?: { userNameMasked: string } | null
}

interface IQrScanData {
  state: string
  version: number
  matchCode: string
  origin: string
  uaLabel: string
  region: string | null
  createdAt: number
  expiresAt: number
  targetRealm: string | null
  account: { userNameMasked: string }
}

interface IQrExchangeData {
  accessToken: string
  sessionKey: string
  clientType?: string
  refreshToken?: string
}

const APP_REALM_USER_PREFIX = 'qr-app'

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

function expectNoSessionMaterial(data: unknown, label: string): void {
  const record = (data ?? {}) as Record<string, unknown>
  for (const key of ['accessToken', 'refreshToken', 'sessionKey', 'token']) {
    expect(record[key], `${label} 不得返回 ${key}`).toBeUndefined()
  }
}

describe('Q1 · auth/qr 扫码登录（真实 HTTP + PG + Redis）', () => {
  let app: NestExpressApplication
  let web: WalnutApiClient
  let confirmer: WalnutApiClient
  let appClient: WalnutApiClient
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
    appClient = await WalnutApiClient.create(app)

    // QR 默认关闭（seed app.auth.qrcode=0）：本套用例显式打开，关闭态另有专项用例。
    restoreSettings = await overrideAppSettings(app, {
      [WalnutAdminConstAppSettingKeys.APP_AUTH_QR]: '1',
    })

    fixture = await registerRootUserFixture(app, web.pgDataSource, `qr-${seed8}`)
    confirmerTokens = await performHttpOpaqueLoginWithClient(confirmer, app, fixture, {
      'x-client-type': ClientType.ADMIN_DESKTOP,
    })
    confirmer.setAuth(confirmerTokens)
    await confirmer.seedMfaVerifiedCache(fixture.userId)
  })

  afterAll(async () => {
    if (restoreSettings !== null) {
      await restoreSettings()
    }

    if (app !== undefined) {
      await web.cleanupWalnutCacheKeys('AUTH:INTENT', seed8, APP_REALM_USER_PREFIX)

      for (const userId of createdUserIds) {
        await web.pgDataSource.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [userId])
        await web.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
        await web.pgDataSource.query('DELETE FROM sys_user_device WHERE user_id = $1', [userId])
        await web.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [userId])
      }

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
      await web.pgDataSource.query(
        `DELETE FROM sys_log_auth WHERE type = 'qrcode' AND device_id = ANY($1::text[])`,
        [[web.deviceId, confirmer.deviceId, appClient.deviceId]],
      )

      await app.close()
    }

    if (previousAdmissionMode === undefined) {
      delete process.env.AUTH_ADMISSION_MODE
    } else {
      process.env.AUTH_ADMISSION_MODE = previousAdmissionMode
    }
  })

  async function createTicket(
    client: WalnutApiClient,
    replace = true,
    targetRealm?: 'admin' | 'app',
  ): Promise<IQrTicketData> {
    // Q3 起 create 有 5 次/分钟的设备维度限流；本套用例是功能回归，不重复测限流
    // （42901 / Retry-After 由 qr-q3.api-spec 覆盖），每次建票前清掉本设备的计数窗口。
    await client.cleanupWalnutCacheKeys('AUTH:INTENT:RATE')
    const res = await client.anon('POST', client.apiPath(AuthRoutes.QR_TICKET), {
      replace,
      ...(targetRealm === undefined ? {} : { targetRealm }),
    })
    expectOk(res, 'qr ticket')
    return bodyOf<IQrTicketData>(res).data
  }

  async function scan(
    client: WalnutApiClient,
    ticket: string,
    clientType: string = ClientType.ADMIN_DESKTOP,
  ) {
    return client.root(
      'POST',
      client.apiPath(AuthRoutes.QR_SCAN),
      { ticket },
      { 'x-client-type': clientType },
    )
  }

  async function confirm(
    client: WalnutApiClient,
    ticket: string,
    decision: 'approve' | 'deny' = 'approve',
    clientType: string = ClientType.ADMIN_DESKTOP,
  ) {
    return client.root(
      'POST',
      client.apiPath(AuthRoutes.QR_CONFIRM),
      { ticket, decision },
      { 'x-client-type': clientType },
    )
  }

  async function status(client: WalnutApiClient, ticket: string) {
    return client.anon('POST', client.apiPath(AuthRoutes.QR_STATUS), { ticket })
  }

  async function exchange(client: WalnutApiClient, ticket: string) {
    return client.anon('POST', client.apiPath(AuthRoutes.QR_EXCHANGE), { ticket })
  }

  async function approvedTicket(client: WalnutApiClient) {
    const created = await createTicket(client)
    expect(created.ticket).not.toBeNull()
    expectOk(await scan(confirmer, created.ticket!), 'qr scan')
    expectOk(await confirm(confirmer, created.ticket!), 'qr confirm')
    return created.ticket!
  }

  async function expectCode(
    response: Awaited<ReturnType<WalnutApiClient['anon']>>,
    code: number,
    label: string,
  ): Promise<void> {
    const body = bodyOf(response)
    expect(body.code, `${label}: HTTP ${response.status} body=${JSON.stringify(body)}`).toBe(code)
  }

  it('create → scan → confirm → status → exchange：确认端无 token，兑换端拿 Web 会话', async () => {
    const created = await createTicket(web)
    expect(created.ticket).toMatch(/^[\w-]{40,}$/)
    expect(created.qrPayload).toBe(`walnut-admin://auth/qr#t=${created.ticket}`)
    expect(created.matchCode).toMatch(/^\d{6}$/)
    expect(created.expiresAt).toBeGreaterThan(Date.now())
    expect(created.reused).toBe(false)

    const scanRes = await scan(confirmer, created.ticket!)
    expectOk(scanRes, 'qr scan')
    const scanData = bodyOf<IQrScanData>(scanRes).data
    expect(scanData.state).toBe('ATTACHED')
    expect(scanData.matchCode).toBe(created.matchCode)
    expect(scanData.origin).toMatch(/^https?:\/\//)
    expect(scanData.account.userNameMasked).toContain('*')
    expectNoSessionMaterial(scanData, 'scan')

    const attachedStatus = bodyOf<IQrStatusData>(await status(web, created.ticket!)).data
    expect(attachedStatus.state).toBe('ATTACHED')
    expectNoSessionMaterial(attachedStatus, 'status')

    const confirmRes = await confirm(confirmer, created.ticket!)
    expectOk(confirmRes, 'qr confirm')
    const confirmData = bodyOf<{ state: string; version: number }>(confirmRes).data
    expect(confirmData.state).toBe('APPROVED')
    expectNoSessionMaterial(confirmData, 'confirm')

    const approvedStatus = bodyOf<IQrStatusData>(await status(web, created.ticket!)).data
    expect(approvedStatus.state).toBe('APPROVED')
    expect(approvedStatus.approved?.userNameMasked).toBe(
      `${fixture.userName[0]}${'*'.repeat(fixture.userName.length - 2)}${fixture.userName.at(-1)}`,
    )
    expectNoSessionMaterial(approvedStatus, 'status')

    // 带 CAP token 的兑换（web 握手期已拿到 CAPJS_TOKEN）
    const exchangeRes = await exchange(web, created.ticket!)
    expectOk(exchangeRes, 'qr exchange')
    const exchanged = bodyOf<IQrExchangeData>(exchangeRes).data
    expect(typeof exchanged.accessToken).toBe('string')
    expect(typeof exchanged.sessionKey).toBe('string')
    expect(exchanged.clientType).toBe(ClientType.ADMIN_WEB)
    // 浏览器端 RT 只走 HttpOnly cookie，不在 body
    expect(exchanged.refreshToken).toBeUndefined()
    expect(web.getCookie(WalnutAdminConstCookieKeys.RT_JTI)).toBeDefined()

    const claims = decodeJwtPayload(exchanged.accessToken)
    expect(claims.realm).toBe(Realm.ADMIN)
    expect(claims.ct).toBe(ClientType.ADMIN_WEB)
    expect(typeof claims.sid).toBe('string')

    // 重复兑换：票已 CONSUMED → 40052
    await expectCode(
      await exchange(web, created.ticket!),
      WalnutAdminConstAppResponseCode.QR_TICKET_STATE_CONFLICT,
      'duplicate exchange',
    )

    // 普通 admin-web 端点仍要求 CAP：登录后丢掉 CAP cookie → 40116 / 40117
    web.setAuth({
      userId: fixture.userId,
      userName: fixture.userName,
      accessToken: exchanged.accessToken,
      sessionKey: exchanged.sessionKey,
    })
    const capCookie = web.getCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN)
    expect(capCookie).toBeDefined()
    web.dropCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN)

    const permissionsRes = await web.root('GET', web.apiPath('/auth/permissions'))
    const permissionsBody = bodyOf(permissionsRes)
    expect(
      [40116, 40117],
      `普通 admin-web 端点必须仍要求 CAP，实际 code=${permissionsBody.code}`,
    ).toContain(permissionsBody.code)

    if (capCookie !== undefined) {
      web.setCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN, capCookie)
    }

    // 撤掉本设备 RT：后续「admin-web 确认端」用例还要用同一 Web 设备兑换新的票
    // （同设备二次登录默认 40109）。
    await web.root('POST', web.apiPath(AuthRoutes.SIGNOUT), undefined)

    // 后续用例仍以匿名单因子签名调用 ticket/status（api-client 的签名档位看 auth 是否为空）
    web.setAuth(null)
  })

  it('admin-web 确认端（Q2 确认页）可以 scan + confirm，响应无会话材料', async () => {
    // Q2 确认页在 admin-web：复用 appClient 设备登录为 admin-web（不额外造设备，避免
    // device/initial 限流）；用例结束即 signout，后续用例仍是匿名客户端。
    const tokens = await performHttpOpaqueLoginWithClient(appClient, app, fixture)
    appClient.setAuth(tokens)
    await appClient.seedMfaVerifiedCache(fixture.userId)

    const created = await createTicket(web)

    const scanRes = await scan(appClient, created.ticket!, ClientType.ADMIN_WEB)
    expectOk(scanRes, 'admin-web qr scan')
    const scanData = bodyOf<IQrScanData>(scanRes).data
    expect(scanData.state).toBe('ATTACHED')
    expect(scanData.matchCode).toBe(created.matchCode)
    expect(scanData.account.userNameMasked).toContain('*')
    expectNoSessionMaterial(scanData, 'admin-web scan')

    const confirmRes = await confirm(appClient, created.ticket!, 'approve', ClientType.ADMIN_WEB)
    expectOk(confirmRes, 'admin-web qr confirm')
    expect(bodyOf<{ state: string }>(confirmRes).data.state).toBe('APPROVED')
    expectNoSessionMaterial(bodyOf(confirmRes), 'admin-web confirm')

    await appClient.root('POST', appClient.apiPath(AuthRoutes.SIGNOUT), undefined)
    appClient.setAuth(null)

    const approved = bodyOf<IQrStatusData>(await status(web, created.ticket!)).data
    expect(approved.state).toBe('APPROVED')

    // 收尾：兑换消费票，避免活跃票跨用例残留（上一用例已撤本设备 RT）。
    expectOk(await exchange(web, created.ticket!), 'exchange after admin-web confirm')
  })

  it('不带 CAP token 的 exchange 仍通过（@CapFree 等价表达）', async () => {
    const ticket = await approvedTicket(appClient)

    const capCookie = appClient.getCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN)
    expect(capCookie).toBeDefined()
    appClient.dropCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN)

    const res = await exchange(appClient, ticket)
    expectOk(res, 'qr exchange without cap token')
    const data = bodyOf<IQrExchangeData>(res).data
    expect(data.accessToken).toBeTruthy()
    expect(data.sessionKey).toBeTruthy()

    // 后面的跨 realm 用例仍按默认 CAP 档位（legacy pre-auth 按 admin-web）走，
    // 把握手期的 CAP token 放回 cookie jar。
    if (capCookie !== undefined) {
      appClient.setCookie(WalnutAdminConstCookieKeys.CAPJS_TOKEN, capCookie)
    }
  })

  it('过期票兑换 → 40051；未知票 → 40050', async () => {
    const created = await createTicket(web)
    const redis = app.get(AppTechCacheService).redis
    const indexKey = webIndexKeyOf(web.deviceId)
    const indexRaw = await redis.get(indexKey)
    expect(indexRaw).not.toBeNull()

    const index = JSON.parse(indexRaw ?? '{}') as { expiresAt: number }
    index.expiresAt = Date.now() - 1_000
    await redis.set(indexKey, JSON.stringify(index))
    await redis.del(stateKeyOf(created.ticket!))

    await expectCode(
      await exchange(web, created.ticket!),
      WalnutAdminConstAppResponseCode.QR_TICKET_EXPIRED,
      'expired exchange',
    )
    await redis.del(indexKey)

    await expectCode(
      await status(web, 'never-issued-ticket'),
      WalnutAdminConstAppResponseCode.QR_TICKET_INVALID,
      'unknown ticket status',
    )
  })

  it('取消：CANCELLED 幂等；取消后兑换 40052', async () => {
    const created = await createTicket(web)

    const first = await web.anon('POST', web.apiPath(AuthRoutes.QR_CANCEL), {
      ticket: created.ticket,
    })
    expectOk(first, 'qr cancel')
    expect(bodyOf<{ state: string }>(first).data.state).toBe('CANCELLED')

    const second = await web.anon('POST', web.apiPath(AuthRoutes.QR_CANCEL), {
      ticket: created.ticket,
    })
    expectOk(second, 'qr cancel idempotent')
    expect(bodyOf<{ state: string }>(second).data.state).toBe('CANCELLED')

    expectOk(await status(web, created.ticket!), 'qr status after cancel')
    expect(bodyOf<IQrStatusData>(await status(web, created.ticket!)).data.state).toBe('CANCELLED')

    await expectCode(
      await exchange(web, created.ticket!),
      WalnutAdminConstAppResponseCode.QR_TICKET_STATE_CONFLICT,
      'exchange after cancel',
    )
  })

  it('Web device 不匹配 → 40056（其它设备不能兑换）', async () => {
    const ticket = await approvedTicket(web)

    await expectCode(
      await exchange(appClient, ticket),
      WalnutAdminConstAppResponseCode.QR_EXCHANGE_DEVICE_MISMATCH,
      'exchange from another web device',
    )

    // 收尾：原设备取消，避免活跃票跨用例残留
    expectOk(
      await web.anon('POST', web.apiPath(AuthRoutes.QR_CANCEL), { ticket }),
      'cleanup cancel',
    )
  })

  it('P1 双域矩阵：中立票 app 确认 → exchange 签发 app 会话（审计 realm=app）；跨域 / legacy 票 40054', async () => {
    const userShared = app.get(SysUserSharedService)
    const authShared = app.get(AuthSharedService)

    const appUser = await userShared.createForAuthUser(
      { userName: `${APP_REALM_USER_PREFIX}-${seed8}` },
      undefined,
      Realm.APP,
    )
    createdUserIds.push(appUser.id)

    const payload = await userShared.getAccessTokenPayloadWhenUserExisted(
      appUser,
      appClient.deviceId,
      undefined,
      ClientType.MINIAPP,
    )
    const appTokens = await authShared.generateAuthTokens(
      payload,
      appClient.deviceId,
      undefined,
      undefined,
      {
        clientType: ClientType.MINIAPP,
        isBrowser: false,
        declared: true,
      },
    )

    // 先用 SignFree 端点拿 per-session signKey，再把 scan / confirm 签成真实 miniapp 形态
    const keyRes = await appClient.unsigned(
      'POST',
      appClient.apiPath('/security/sign/miniapp/key'),
      undefined,
      {
        authorization: `Bearer ${appTokens.accessToken}`,
        'x-client-type': ClientType.MINIAPP,
        'x-device-id': appClient.deviceId,
      },
    )
    expectOk(keyRes, 'miniapp signKey')
    const keyData = bodyOf<{ signKey: string; signKeyId: string }>(keyRes).data

    async function miniappSignedPost(path: string, body: unknown) {
      const timestamp = Date.now()
      const nonce = generateNonce()
      const raw = buildSignRaw({
        method: 'POST',
        path,
        body,
        timestamp,
        nonce,
        ua: MINIAPP_SIGN_UA,
      })
      const sign = createHmac('sha256', keyData.signKey).update(raw, 'utf8').digest('hex')

      return appClient.unsigned('POST', appClient.apiPath(path), body, {
        authorization: `Bearer ${appTokens.accessToken}`,
        'x-client-type': ClientType.MINIAPP,
        'x-device-id': appClient.deviceId,
        'x-sign-mode': 'miniapp',
        'x-sign-key-id': keyData.signKeyId,
        'x-sign': sign,
        'x-nonce': nonce,
        'x-timestamp': String(timestamp),
      })
    }

    // 1) 显式 target=admin：app 会话 scan → 40054，票仍 PENDING
    const adminTarget = await createTicket(web, true, Realm.ADMIN)
    expect(adminTarget.targetRealm).toBe(Realm.ADMIN)
    await expectCode(
      await miniappSignedPost(AuthRoutes.QR_SCAN, { ticket: adminTarget.ticket }),
      WalnutAdminConstAppResponseCode.QR_TICKET_SCANNER_MISMATCH,
      'app scan admin-target ticket',
    )
    expect(bodyOf<IQrStatusData>(await status(web, adminTarget.ticket!)).data.state).toBe('PENDING')
    expectOk(
      await web.anon('POST', web.apiPath(AuthRoutes.QR_CANCEL), { ticket: adminTarget.ticket }),
      'cleanup admin-target cancel',
    )

    // 2) 显式 target=app：admin 会话 scan → 40054
    const appTarget = await createTicket(web, true, Realm.APP)
    expect(appTarget.targetRealm).toBe(Realm.APP)
    await expectCode(
      await scan(confirmer, appTarget.ticket!),
      WalnutAdminConstAppResponseCode.QR_TICKET_SCANNER_MISMATCH,
      'admin scan app-target ticket',
    )
    expect(bodyOf<IQrStatusData>(await status(web, appTarget.ticket!)).data.state).toBe('PENDING')
    expectOk(
      await web.anon('POST', web.apiPath(AuthRoutes.QR_CANCEL), { ticket: appTarget.ticket }),
      'cleanup app-target cancel',
    )

    // 3) 中立票（缺省 targetRealm=null）：app 会话 scan + confirm + exchange → app 会话
    const neutral = await createTicket(web)
    expect(neutral.targetRealm).toBeNull()

    const scanRes = await miniappSignedPost(AuthRoutes.QR_SCAN, { ticket: neutral.ticket })
    expectOk(scanRes, 'app scan neutral ticket')
    const scanData = bodyOf<IQrScanData>(scanRes).data
    expect(scanData.targetRealm).toBeNull()
    expect(scanData.state).toBe('ATTACHED')
    expectNoSessionMaterial(scanData, 'app scan')

    const confirmRes = await miniappSignedPost(AuthRoutes.QR_CONFIRM, {
      ticket: neutral.ticket,
      decision: 'approve',
    })
    expectOk(confirmRes, 'app confirm neutral ticket')
    expectNoSessionMaterial(bodyOf(confirmRes), 'app confirm')

    const approvedStatus = bodyOf<IQrStatusData>(await status(web, neutral.ticket!)).data
    expect(approvedStatus.state).toBe('APPROVED')
    expect(approvedStatus.targetRealm).toBeNull()

    const exchangeRes = await exchange(web, neutral.ticket!)
    expectOk(exchangeRes, 'app session exchange')
    const exchanged = bodyOf<IQrExchangeData>(exchangeRes).data
    expect(exchanged.clientType).toBe(ClientType.ADMIN_WEB)
    expect(exchanged.refreshToken).toBeUndefined()
    expect(web.getCookie(WalnutAdminConstCookieKeys.RT_JTI)).toBeDefined()

    const claims = decodeJwtPayload(exchanged.accessToken)
    expect(claims.realm).toBe(Realm.APP)
    expect(claims.ct).toBe(ClientType.ADMIN_WEB)

    const rtRows: Array<{ client_type: string; realm: string; revoked: boolean }> =
      await web.pgDataSource.query(
        `SELECT client_type, realm, revoked FROM auth_refresh_token
          WHERE user_id = $1 AND device_id = $2 AND client_type = $3
          ORDER BY created_at DESC LIMIT 1`,
        [appUser.id, web.deviceId, ClientType.ADMIN_WEB],
      )
    expect(rtRows).toEqual([{ client_type: ClientType.ADMIN_WEB, realm: 'app', revoked: false }])

    const intentRef = hashLoginIntentHandle(neutral.ticket!).slice(0, 12)
    const logRows: Array<{ realm: string; user_id: string | null; success: boolean }> =
      await web.pgDataSource.query(
        `SELECT realm, user_id, success FROM sys_log_auth
          WHERE type = 'qrcode' AND identifier = $1`,
        [`qr:${intentRef}`],
      )
    expect(logRows).toEqual([{ realm: Realm.APP, user_id: appUser.id, success: true }])

    // 清理此次 app 会话
    web.setAuth({
      userId: appUser.id,
      userName: appUser.userName ?? '',
      accessToken: exchanged.accessToken,
      sessionKey: exchanged.sessionKey,
    })
    expectOk(await web.root('POST', web.apiPath(AuthRoutes.SIGNOUT)), 'app qr signout')
    web.setAuth(null)
    web.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)

    // 4) legacy v1 票（缺 targetRealm / allowedRealms）：app 会话 scan → 40054（fail-safe admin-only）
    const legacy = await createTicket(web)
    const redis = app.get(AppTechCacheService).redis
    const legacyKey = stateKeyOf(legacy.ticket!)
    const legacyRaw = JSON.parse((await redis.get(legacyKey)) ?? '{}') as Record<string, unknown>
    delete legacyRaw.targetRealm
    delete legacyRaw.allowedRealms
    await redis.set(legacyKey, JSON.stringify(legacyRaw))

    await expectCode(
      await miniappSignedPost(AuthRoutes.QR_SCAN, { ticket: legacy.ticket }),
      WalnutAdminConstAppResponseCode.QR_TICKET_SCANNER_MISMATCH,
      'app scan legacy ticket',
    )
    expect(bodyOf<IQrStatusData>(await status(web, legacy.ticket!)).data.state).toBe('PENDING')
    expectOk(
      await web.anon('POST', web.apiPath(AuthRoutes.QR_CANCEL), { ticket: legacy.ticket }),
      'cleanup legacy cancel',
    )
  })

  it('开关：显式 0 / 未配置都 fail-closed 50301', async () => {
    const offRestore = await overrideAppSettings(app, {
      [WalnutAdminConstAppSettingKeys.APP_AUTH_QR]: '0',
    })
    try {
      await expectCode(
        await web.anon('POST', web.apiPath(AuthRoutes.QR_TICKET), { replace: true }),
        WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN,
        'qrcode=0 ticket',
      )
    } finally {
      await offRestore()
    }

    // 未配置：把 key 从 setting 快照里拿掉，同样 50301
    const settingsService = app.get(AppTechCacheAppSettingsService)
    const original = await settingsService.getAppSettings()
    expect(original).not.toBeNull()
    const withoutQr = { ...((original ?? {}) as Record<string, string>) }
    delete withoutQr[WalnutAdminConstAppSettingKeys.APP_AUTH_QR]
    await settingsService.setAppSettings(withoutQr, { t: WalnutAdminConstAppCacheType.BUILT_IN })

    try {
      await expectCode(
        await web.anon('POST', web.apiPath(AuthRoutes.QR_TICKET), { replace: true }),
        WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN,
        'qrcode missing ticket',
      )
    } finally {
      await settingsService.setAppSettings(original, {
        t: WalnutAdminConstAppCacheType.BUILT_IN,
      })
    }
  })
})

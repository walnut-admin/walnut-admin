import type { NestExpressApplication } from '@nestjs/platform-express'
import type { DataSource } from 'typeorm'
import type { TestSessionKeyRegistration } from '../../helpers/sign-handshake'
import { randomBytes } from 'node:crypto'
import * as http from 'node:http'
import * as process from 'node:process'
import { ConfigService } from '@nestjs/config'
import { AppSettingRepositoryService } from '@walnut-server/app-domain'
import {
  AuthClientPolicyService,
  PolicyCenterRuntimeCache,
  PolicyCenterService,
} from '@walnut-server/auth'
import { AppTechRedisService } from '@walnut-server/cache'
import { WalnutAdminConstAppRealmDefaultRole } from '@walnut-server/const/role'
import {
  SysUserIdentityRepositoryService,
  SysUserIdentitySharedService,
  SysUserRepositoryService,
  WalnutAdminConstSysUserIdentityPurpose,
  WalnutAdminConstSysUserIdentityType,
} from '@walnut-server/identity'
import { ClientType, Realm, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { AuthWechatMiniapp1793490000000 } from '../../../../migrations/1793490000000-AuthWechatMiniapp'
import { getWalnutPgAdminDataSource } from '../../../integration/helpers/create-integration-app'
import { bodyOf, WalnutApiClient } from '../../helpers/api-client'
import { decodeJwtPayload } from '../../helpers/client-login'
import { createApiApp } from '../../helpers/create-api-app'
import { buildSignV3TestHeaders } from '../../helpers/sign-handshake'

/**
 * 小程序微信 Auth（Batch A）定向集成测试：真实 PG/Redis + 本地微信 HTTP stub。
 * 覆盖：未绑定 `/login` 只发 phone_required（不建号、Redis 只存 hash）；`/phone` 首登
 * 建 app 用户 + identity + openid + app-user；已绑定直接签发；一手机号多微信；admin 手机号
 * 40136；openid/phone 冲突 40133；newUserSignup=0 → 40108；browser-style 签名未签名/错签/重放/越窗拒绝。
 * 微信 API 全部打到本地 stub（`WECHAT_MINIAPP_API_BASE_URL`），不发真实请求。
 */

const APP_ID = 'wx-it-appid'
const STUB_SECRET = 'fake-secret-for-tests'

/** API 前缀 / 版本（beforeAll 从 ConfigService 读取；v3 canonical 剥前缀需要） */
let apiPrefix = ''
let apiVersion: string | number = ''

interface IWechatStub {
  server: http.Server
  baseUrl: string
  /** loginCode → openid 映射（未命中按 code 派生） */
  openids: Map<string, string>
  /** loginCode → unionid 映射（未命中 = 响应里没有 unionid） */
  unionids: Map<string, string>
  /** phoneCode → phone_info 映射 */
  phones: Map<string, { phoneNumber: string; purePhoneNumber: string; countryCode: string }>
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += String(chunk)
    })
    req.on('end', () => {
      try {
        resolve(raw === '' ? {} : (JSON.parse(raw) as Record<string, unknown>))
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
  })
}

async function startWechatStub(): Promise<IWechatStub> {
  const openids = new Map<string, string>()
  const unionids = new Map<string, string>()
  const phones = new Map<
    string,
    { phoneNumber: string; purePhoneNumber: string; countryCode: string }
  >()

  const server = http.createServer((req, res) => {
    void handleStubRequest(req, res)
  })

  async function handleStubRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')

    const json = (payload: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload))
    }

    if (url.pathname === '/sns/jscode2session') {
      const code = url.searchParams.get('js_code') ?? ''
      const openid = openids.get(code) ?? `openid-${code}`
      const unionid = unionids.get(code)
      json({
        openid,
        session_key: 'STUB-SESSION-KEY-MUST-NOT-LEAK',
        ...(unionid === undefined ? {} : { unionid }),
      })
      return
    }

    if (url.pathname === '/cgi-bin/stable_token') {
      json({ access_token: 'stub-access-token', expires_in: 7200 })
      return
    }

    if (url.pathname === '/wxa/business/getuserphonenumber') {
      const body = await readJsonBody(req)
      const code = String(body.code ?? '')
      const phone = phones.get(code)

      if (phone === undefined) {
        json({ errcode: 40029, errmsg: 'invalid code' })
        return
      }

      json({
        errcode: 0,
        errmsg: 'ok',
        phone_info: {
          ...phone,
          watermark: { timestamp: Math.floor(Date.now() / 1000), appid: APP_ID },
        },
      })
      return
    }

    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ errcode: -1, errmsg: 'not found' }))
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') {
    throw new Error('wechat stub did not bind a port')
  }

  return { server, baseUrl: `http://127.0.0.1:${address.port}`, openids, unionids, phones }
}

/**
 * miniapp Sign v3 请求头（v3-only）：
 * - `reg` 为已登记 sk1 → `v3.<sk1>.<sig>`（canonical 含 AT 的 sid）；
 * - `reg` 为 null（登记被拒 / 负路径）→ 设备 pk1 的 v3-pre（`v3.<pk1>.<sig>`，canonical 含 deviceId）。
 * canonical 的 UA 固定 MINIAPP_SIGN_UA。
 */
function miniAppV3Headers(options: {
  client: WalnutApiClient
  method: 'GET' | 'POST'
  path?: string
  body?: unknown
  reg: TestSessionKeyRegistration | null
  timestamp?: number
  nonce?: string
}): Record<string, string> {
  const method = options.method
  const path = options.path ?? '/auth/wechat/status'
  return buildSignV3TestHeaders({
    method,
    url: `/${apiPrefix}/v${apiVersion}${path}`,
    ...(options.body === undefined ? {} : { body: options.body }),
    ...(options.reg === null
      ? { key: options.client.getTestPreAuthKey(), deviceId: options.client.deviceId }
      : { key: options.reg.key, sid: options.reg.sid }),
    ...(options.timestamp === undefined ? {} : { timestamp: options.timestamp }),
    ...(options.nonce === undefined ? {} : { nonce: options.nonce }),
    ua: MINIAPP_SIGN_UA,
    apiPrefix,
    apiVersion,
  }).headers
}

interface IWechatTokensLike {
  status?: string
  accessToken?: string
  refreshToken?: string
  sessionKey?: string
  clientType?: string
  bindTicket?: string
  bindTicketExpiresIn?: number
}

describe('小程序微信 Auth（真实 PG/Redis + 微信 HTTP stub）', () => {
  let app: NestExpressApplication
  let client: WalnutApiClient
  let stub: IWechatStub
  let dataSource: DataSource
  let userRepo: SysUserRepositoryService
  let identityRepo: SysUserIdentityRepositoryService
  let identityShared: SysUserIdentitySharedService

  /** 每个 AT 的 sk1 登记结果（null = 登记被拒 → 退回 v3-pre 头）。 */
  const sessionKeyRegs = new Map<string, TestSessionKeyRegistration | null>()

  async function registrationFor(accessToken: string): Promise<TestSessionKeyRegistration | null> {
    if (sessionKeyRegs.has(accessToken)) return sessionKeyRegs.get(accessToken) ?? null
    const reg = await client.ensureTestSessionKey(accessToken)
    sessionKeyRegs.set(accessToken, reg)
    return reg
  }

  // 纯数字 run 后缀：用例用 `1370000${runSuffix.slice(0, 4)}` 拼手机号，hex 后缀含字母
  // 会被登录标识规范化按 40099 拒绝（B2 起手机号必须形态合法）。
  const runSuffix = String(randomBytes(3).readUIntBE(0, 3)).padStart(8, '0')

  async function enableWechat(options: { newUserSignup?: number } = {}): Promise<void> {
    // app.auth.wechat 已迁移 Policy Center：经统一策略写通道更新（schema/校验/投影）
    await app.get(PolicyCenterService).updateFamilyValueSystem({
      key: 'app.auth.wechat',
      value: {
        authEnable: 1,
        newUserSignup: options.newUserSignup ?? 1,
        loginLimit: 10_000,
        loginTtl: 60,
      },
      reason: 'wechat api spec enable',
    })
  }

  function miniClientHeaders(client: WalnutApiClient): Record<string, string> {
    return { 'x-client-type': ClientType.MINIAPP, 'x-device-id': client.deviceId }
  }

  async function login(client: WalnutApiClient, code: string): Promise<IWechatTokensLike> {
    const res = await client.unsigned(
      'POST',
      client.apiPath('/auth/wechat/login'),
      { code },
      miniClientHeaders(client),
    )
    return bodyOf<IWechatTokensLike>(res).data
  }

  async function phoneLogin(
    client: WalnutApiClient,
    payload: { phoneCode: string; bindTicket?: string; loginCode?: string },
  ): Promise<{ code: number; data: IWechatTokensLike }> {
    const res = await client.unsigned(
      'POST',
      client.apiPath('/auth/wechat/phone'),
      payload,
      miniClientHeaders(client),
    )
    return bodyOf<IWechatTokensLike>(res)
  }

  function setPhone(code: string, pure: string): void {
    stub.phones.set(code, {
      phoneNumber: pure,
      purePhoneNumber: pure,
      countryCode: '86',
    })
  }

  interface ISignedTokens {
    accessToken?: string
    sessionKey?: string
  }

  /** 已登录的小程序请求：AT + Sign v3 签名（无 cookie / 无旧 signKey） */
  async function signedRequest<T>(
    method: 'GET' | 'POST',
    path: string,
    body: Record<string, unknown> | undefined,
    tokens: ISignedTokens,
  ): Promise<{ code: number; data: T }> {
    const accessToken = tokens.accessToken as string
    const reg = await registrationFor(accessToken)
    const res = await client.unsigned(method, client.apiPath(path), body, {
      Authorization: `Bearer ${accessToken}`,
      ...miniClientHeaders(client),
      ...miniAppV3Headers({
        client,
        method,
        path,
        ...(body === undefined ? {} : { body }),
        reg,
      }),
    })
    return bodyOf<T>(res)
  }

  async function bindingCount(userId: string): Promise<number> {
    const rows = await dataSource.query(
      `SELECT count(*)::int AS n FROM sys_user_wechat WHERE user_id = $1`,
      [userId],
    )
    return rows[0].n as number
  }

  async function loginPhoneIdentityRows(
    userId: string,
  ): Promise<Array<{ value_hash: string; masked_value: string }>> {
    return dataSource.query(
      `SELECT value_hash, masked_value FROM sys_user_identity
        WHERE user_id = $1 AND type = 'phoneNumber' AND purpose = 'login'`,
      [userId],
    )
  }

  async function createAppUserWithPhone(userName: string, phone: string) {
    const user = await userRepo.createUser({
      userName: `${userName}-${runSuffix}`,
      realm: Realm.APP,
      roles: [WalnutAdminConstAppRealmDefaultRole.ID],
      currentRole: WalnutAdminConstAppRealmDefaultRole.ID,
      roleMode: 'switchable',
    })
    const prepared = identityShared.prepareIdentityValue(
      WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
      phone,
    )
    await identityRepo.createIdentity({
      userId: user.id,
      type: WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
      purpose: WalnutAdminConstSysUserIdentityPurpose.LOGIN,
      value: prepared.value,
      valueHash: prepared.valueHash,
      maskedValue: prepared.maskedValue,
      verified: true,
      verifiedAt: new Date(),
      isPrimary: true,
      status: true,
      metadata: { source: 'test-fixture' },
    })
    return user
  }

  beforeAll(async () => {
    stub = await startWechatStub()

    // 配置必须在 ConfigModule 初始化前写入 process.env
    process.env.WECHAT_MINIAPP_APPID = APP_ID
    process.env.WECHAT_MINIAPP_SECRET = STUB_SECRET
    process.env.WECHAT_MINIAPP_API_BASE_URL = stub.baseUrl
    process.env.WECHAT_MINIAPP_TIMEOUT_MS = '2000'

    app = await createApiApp()
    const configService = app.get(ConfigService)
    apiPrefix = configService.get<string>('app.api.prefix')!
    apiVersion = configService.get<string>('app.api.version')!
    client = await WalnutApiClient.create(app)
    // 注册表（sys_user 等）受 RLS 约束：断言/fixture 读必须走管理通道
    dataSource = getWalnutPgAdminDataSource(app)
    userRepo = app.get(SysUserRepositoryService)
    identityRepo = app.get(SysUserIdentityRepositoryService)
    identityShared = app.get(SysUserIdentitySharedService)

    await enableWechat({ newUserSignup: 1 })
  })

  /**
   * 失败登录风控按 `(identifier, deviceId)` 计数，threshold=5 时把 IP 拉黑 15 分钟。
   * 本 spec 的负路径全部落在同一 device + 固定 identifier（`wechat-miniapp`），
   * 用例间累计会触发 40603（IP blocked）把后面的正常登录也拦掉 —— 每例重置风控键
   * 只影响本轮隔离 Redis，不是放宽业务断言。
   */
  beforeEach(async () => {
    if (app === undefined) return
    const redis = app.get(AppTechRedisService).getClient()
    const failedLoginKeys = await redis.keys('risk:failed_login:*')
    const blacklistKeys = await redis.keys('risk:ip_blacklist:*')
    const keys = [...failedLoginKeys, ...blacklistKeys]
    if (keys.length > 0) await redis.del(keys)
  })

  afterAll(async () => {
    if (app !== undefined) {
      // 恢复 app.auth.wechat 到 fresh-seed 默认态：本 spec 经 Policy Center 写入启用配置，
      // 不清理会让后续依赖 fresh policy 表的 spec（如 policy-center-fresh-defaults）顺序相关失败。
      await dataSource.query('DELETE FROM sys_policy_revision WHERE policy_key = $1', [
        'app.auth.wechat',
      ])
      await dataSource.query('DELETE FROM sys_policy_mode WHERE policy_key = $1', [
        'app.auth.wechat',
      ])
      await dataSource.query('DELETE FROM sys_policy_value WHERE policy_key = $1', [
        'app.auth.wechat',
      ])
      app.get(PolicyCenterRuntimeCache).clear()
      await app.get(AppSettingRepositoryService).extractAppSettingIntoCache()
    }
    await app?.close()
    await new Promise<void>((resolve, reject) => {
      stub.server.close((error) => (error === undefined ? resolve() : reject(error)))
    })
  })

  it('未绑定 openid：/login 只回 phone_required + bindTicket，不建号；Redis 只存票据 hash', async () => {
    const beforeUsers = await dataSource.query(`SELECT count(*)::int AS n FROM sys_user`)

    const result = await login(client, `unbound-${runSuffix}`)

    expect(result.status).toBe('phone_required')
    expect(result.bindTicket).toBeTruthy()
    expect(result.bindTicketExpiresIn).toBe(300)
    expect(result.accessToken).toBeUndefined()

    const afterUsers = await dataSource.query(`SELECT count(*)::int AS n FROM sys_user`)
    expect(afterUsers[0].n).toBe(beforeUsers[0].n)
    expect(
      await dataSource.query(`SELECT count(*)::int AS n FROM sys_user_wechat WHERE openid = $1`, [
        `openid-unbound-${runSuffix}`,
      ]),
    ).toEqual([{ n: 0 }])

    // Redis 键里只有 SHA-256，不含票据原文
    const keys = await app.get(AppTechRedisService).getClient().keys('*AUTH:WECHAT:BIND_TICKET*')
    expect(keys.length).toBeGreaterThan(0)
    for (const key of keys) {
      expect(key).not.toContain(result.bindTicket as string)
    }
  })

  it('首登：/phone 建 app 用户 + 手机号 identity + openid + app-user 角色，并签发 AT/RT/sessionKey', async () => {
    const phone = `1370000${runSuffix.slice(0, 4)}`
    const phoneCode = `phone-${phone}`
    setPhone(phoneCode, phone)

    const ticketResult = await login(client, `first-${runSuffix}`)
    const bound = await phoneLogin(client, {
      phoneCode,
      bindTicket: ticketResult.bindTicket,
    })

    expect(bound.code).toBe(20000)
    expect(bound.data.status).toBe('bound')
    expect(bound.data.accessToken).toBeTruthy()
    expect(bound.data.refreshToken).toBeTruthy()
    expect(bound.data.sessionKey).toBeTruthy()

    const payload = decodeJwtPayload(bound.data.accessToken as string)
    expect(payload.realm).toBe(Realm.APP)
    expect(payload.ct).toBe(ClientType.MINIAPP)

    const userId = String(payload.userId)
    const userRows = await dataSource.query(`SELECT realm FROM sys_user WHERE id = $1`, [userId])
    expect(userRows[0].realm).toBe(Realm.APP)

    const roleRows = await dataSource.query(
      `SELECT role_id FROM sys_user_role WHERE user_id = $1`,
      [userId],
    )
    expect(roleRows.map((row: { role_id: string }) => row.role_id)).toContain(
      WalnutAdminConstAppRealmDefaultRole.ID,
    )

    const identityRows = await dataSource.query(
      `SELECT verified, status FROM sys_user_identity WHERE user_id = $1 AND type = 'phoneNumber' AND purpose = 'login'`,
      [userId],
    )
    expect(identityRows).toEqual([{ verified: true, status: true }])

    const bindingRows = await dataSource.query(
      `SELECT app_id, openid FROM sys_user_wechat WHERE user_id = $1`,
      [userId],
    )
    expect(bindingRows).toEqual([{ app_id: APP_ID, openid: `openid-first-${runSuffix}` }])
  })

  it('已绑定 openid：再次 /login 直接签发（不再需要手机号 code）', async () => {
    const phone = `1360000${runSuffix.slice(0, 4)}`
    const phoneCode = `phone-${phone}`
    const loginCode = `second-${runSuffix}`
    setPhone(phoneCode, phone)

    const ticket = await login(client, loginCode)
    const first = await phoneLogin(client, { phoneCode, bindTicket: ticket.bindTicket })
    expect(first.code).toBe(20000)

    const again = await login(client, loginCode)
    expect(again.status).toBe('bound')
    expect(again.accessToken).toBeTruthy()
    expect(again.sessionKey).toBeTruthy()
    expect(again.refreshToken).toBeTruthy()
  })

  it('同手机号第二个 openid：绑定到同一用户，不新建用户', async () => {
    // 同一设备即可：openid 与设备无关，bindTicket 绑定的是本设备
    const clientA = client
    const clientB = client
    const phone = `1350000${runSuffix.slice(0, 4)}`
    const phoneCode = `phone-${phone}`
    setPhone(phoneCode, phone)

    const loginA = `multi-a-${runSuffix}`
    const ticketA = await login(clientA, loginA)
    const first = await phoneLogin(clientA, { phoneCode, bindTicket: ticketA.bindTicket })
    expect(first.code).toBe(20000)

    const ticketB = await login(clientB, `multi-b-${runSuffix}`)
    const second = await phoneLogin(clientB, { phoneCode, bindTicket: ticketB.bindTicket })
    expect(second.code).toBe(20000)

    const userIdA = decodeJwtPayload(first.data.accessToken as string).userId
    const userIdB = decodeJwtPayload(second.data.accessToken as string).userId
    expect(userIdB).toBe(userIdA)

    const bindingCount = await dataSource.query(
      `SELECT count(*)::int AS n FROM sys_user_wechat WHERE user_id = $1`,
      [String(userIdA)],
    )
    expect(bindingCount[0].n).toBe(2)
  })

  it('手机号属于 admin 用户 → 40136（不建号、不绑定）', async () => {
    const adminPhone = `1340000${runSuffix.slice(0, 4)}`
    const admin = await userRepo.createUser({
      userName: `it-wechat-admin-${runSuffix}`,
      realm: Realm.ADMIN,
    })
    const prepared = identityShared.prepareIdentityValue(
      WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
      adminPhone,
    )
    await identityRepo.createIdentity({
      userId: admin.id,
      type: WalnutAdminConstSysUserIdentityType.PHONE_NUMBER,
      purpose: WalnutAdminConstSysUserIdentityPurpose.LOGIN,
      value: prepared.value,
      valueHash: prepared.valueHash,
      maskedValue: prepared.maskedValue,
      verified: true,
      verifiedAt: new Date(),
      status: true,
    })

    const phoneCode = `phone-${adminPhone}`
    setPhone(phoneCode, adminPhone)

    const ticket = await login(client, `admin-conflict-${runSuffix}`)
    const result = await phoneLogin(client, { phoneCode, bindTicket: ticket.bindTicket })

    expect(result.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_REALM_CONFLICT)
    expect(
      await dataSource.query(`SELECT count(*)::int AS n FROM sys_user_wechat WHERE openid = $1`, [
        `openid-admin-conflict-${runSuffix}`,
      ]),
    ).toEqual([{ n: 0 }])
  })

  it('openid 已绑定用户 A + 手机号属于用户 B → 40133（不自动合并）', async () => {
    // A 先通过手机号登录建立绑定
    const clientA = client
    const phoneA = `1330000${runSuffix.slice(0, 4)}`
    const phoneCodeA = `phone-${phoneA}`
    const loginA = `bound-a-${runSuffix}`
    setPhone(phoneCodeA, phoneA)
    const ticketA = await login(clientA, loginA)
    expect(
      (await phoneLogin(clientA, { phoneCode: phoneCodeA, bindTicket: ticketA.bindTicket })).code,
    ).toBe(20000)

    // B 是另一个 app 用户（带自己的手机号）
    const phoneB = `1320000${runSuffix.slice(0, 4)}`
    await createAppUserWithPhone('it-wechat-b', phoneB)
    const phoneCodeB = `phone-${phoneB}`
    setPhone(phoneCodeB, phoneB)

    const clientB = client
    const result = await phoneLogin(clientB, {
      phoneCode: phoneCodeB,
      loginCode: loginA,
    })

    expect(result.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_BINDING_CONFLICT)
  })

  it('newUserSignup=0：手机号全新 → 40108，且不建号/不绑定', async () => {
    await enableWechat({ newUserSignup: 0 })
    try {
      const phone = `1310000${runSuffix.slice(0, 4)}`
      const phoneCode = `phone-${phone}`
      setPhone(phoneCode, phone)
      const loginCode = `signup-off-${runSuffix}`

      const ticket = await login(client, loginCode)
      const beforeUsers = await dataSource.query(`SELECT count(*)::int AS n FROM sys_user`)
      const result = await phoneLogin(client, { phoneCode, bindTicket: ticket.bindTicket })

      expect(result.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_SIGNUP_BANNED)
      expect(await dataSource.query(`SELECT count(*)::int AS n FROM sys_user`)).toEqual(beforeUsers)
      expect(
        await dataSource.query(`SELECT count(*)::int AS n FROM sys_user_wechat WHERE openid = $1`, [
          `openid-${loginCode}`,
        ]),
      ).toEqual([{ n: 0 }])
    } finally {
      await enableWechat({ newUserSignup: 1 })
    }
  })

  it('手机号 identity 停用 / 未验证 → 40104，恢复后可登录', async () => {
    const phone = `1399000${runSuffix.slice(0, 4)}`
    const phoneCode = `phone-${phone}`
    setPhone(phoneCode, phone)
    const user = await createAppUserWithPhone('it-wechat-identity-status', phone)

    const setPhoneFlags = async (flags: { status?: boolean; verified?: boolean }) => {
      await dataSource.query(
        `UPDATE sys_user_identity SET status = COALESCE($2, status), verified = COALESCE($3, verified)
          WHERE user_id = $1 AND type = 'phoneNumber' AND purpose = 'login'`,
        [user.id, flags.status ?? null, flags.verified ?? null],
      )
    }

    const attempt = async (loginCode: string) => {
      const ticket = await login(client, loginCode)
      return phoneLogin(client, { phoneCode, bindTicket: ticket.bindTicket })
    }

    try {
      await setPhoneFlags({ status: false })
      const disabled = await attempt(`wechat-phone-disabled-${runSuffix}`)
      expect(disabled.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_BANNED)

      await setPhoneFlags({ status: true, verified: false })
      const unverified = await attempt(`wechat-phone-unverified-${runSuffix}`)
      expect(unverified.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_BANNED)

      // 未建立任何 wechat 绑定
      expect(
        await dataSource.query(
          `SELECT count(*)::int AS n FROM sys_user_wechat WHERE user_id = $1`,
          [user.id],
        ),
      ).toEqual([{ n: 0 }])

      await setPhoneFlags({ status: true, verified: true })
      const restored = await attempt(`wechat-phone-restored-${runSuffix}`)
      expect(restored.code).toBe(20000)
      expect(restored.data.status).toBe('bound')
    } finally {
      await setPhoneFlags({ status: true, verified: true })
    }
  })

  it('迁移幂等 / 回滚：up → 重复 up → down → up', async () => {
    const migration = new AuthWechatMiniapp1793490000000()
    const runner = dataSource.createQueryRunner()
    await runner.connect()
    try {
      // 串行全量跑时共享集成库已积累新登录类型的审计行（如 password / device），
      // 而本用例重放的是旧迁移 1793490000000：其 CHECK 值集只到 wechat，ADD CONSTRAINT
      // 会校验存量行并报 ck_log_auth_type 违约 —— 先清掉旧值集之外的行（测试库隔离，非业务问题）。
      await dataSource.query(
        `DELETE FROM sys_log_auth
          WHERE type NOT IN ('opaque', 'qrcode', 'otp', 'emailAddress', 'phoneNumber', 'github', 'gitee', 'googleFedCM', 'wechat')`,
      )
      await migration.up(runner)
      await migration.up(runner)

      // DOWN 会因现存 type='wechat' 审计行而响亮失败（有意的数据保护）——
      // 这是测试库，先清掉本轮登录审计再验证回滚。
      await dataSource.query(`DELETE FROM sys_log_auth WHERE type = 'wechat'`)
      await migration.down(runner)

      const dropped = await dataSource.query(`SELECT to_regclass('public.sys_user_wechat') AS name`)
      expect(dropped[0].name).toBeNull()

      await migration.up(runner)
      const recreated = await dataSource.query(
        `SELECT to_regclass('public.sys_user_wechat') AS name`,
      )
      expect(recreated[0].name).toBe('sys_user_wechat')

      // 迁移已不写 app_setting 的 app.auth.wechat（Policy Center 族）；把测试通道重新打开
      await enableWechat({ newUserSignup: 1 })
    } finally {
      await runner.release()
      // 179349 up 会把 app:miniapp 写成 replace_scope='same_client'；共享集成库的基线由
      // 179350 归一为 replace_scope=NULL，重放结束后必须还原，避免污染后续 spec。
      await dataSource.query(
        `UPDATE auth_client_policy
            SET on_new_login = 'replace', replace_scope = NULL, updated_at = now()
          WHERE realm = 'app' AND client_type = 'miniapp'`,
      )
      app.get(AuthClientPolicyService).invalidate()
    }
  })

  it('miniapp v3 签名：未签名 / 错用 pk1 / 重放 nonce / 时间戳越窗全部拒绝；正确 sk1 签名通过', async () => {
    const phone = `1300000${runSuffix.slice(0, 4)}`
    const phoneCode = `phone-${phone}`
    setPhone(phoneCode, phone)
    const loginCode = `sign-${runSuffix}`
    const ticket = await login(client, loginCode)
    const bound = await phoneLogin(client, { phoneCode, bindTicket: ticket.bindTicket })
    expect(bound.code).toBe(20000)

    const accessToken = bound.data.accessToken as string
    const statusUrl = client.apiPath('/auth/wechat/status')
    const reg = await registrationFor(accessToken)
    expect(reg, 'app 会话 sk1 必须登记成功').not.toBeNull()

    const unsigned = await client.unsigned('GET', statusUrl, undefined, {
      Authorization: `Bearer ${accessToken}`,
      ...miniClientHeaders(client),
    })
    expect(bodyOf(unsigned).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE,
    )

    // 已认证请求拿设备 pk1（v3-pre 信封）冒充 sk1 → 40126（不降级为单因子）
    const wrongKey = await client.unsigned('GET', statusUrl, undefined, {
      Authorization: `Bearer ${accessToken}`,
      ...miniClientHeaders(client),
      ...miniAppV3Headers({ client, method: 'GET', path: '/auth/wechat/status', reg: null }),
    })
    expect(bodyOf(wrongKey).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_KEY_INVALID,
    )

    const nonce = randomBytes(16).toString('hex')
    const okHeaders = {
      Authorization: `Bearer ${accessToken}`,
      ...miniClientHeaders(client),
      ...miniAppV3Headers({ client, method: 'GET', path: '/auth/wechat/status', reg, nonce }),
    }
    const ok = await client.unsigned('GET', statusUrl, undefined, okHeaders)
    const okBody = bodyOf<{
      bound: boolean
      appId: string
      openidMasked: string | null
      phoneMasked: string | null
    }>(ok)
    expect(okBody.code).toBe(20000)
    expect(okBody.data.bound).toBe(true)
    expect(okBody.data.appId).toBe(APP_ID)
    expect(okBody.data.openidMasked).toContain('*')
    expect(okBody.data.phoneMasked).toContain('*')

    // 重放同一 nonce（即使签名相同）→ 40126 nonce_replay
    const replay = await client.unsigned('GET', statusUrl, undefined, okHeaders)
    expect(bodyOf(replay).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_KEY_INVALID,
    )

    // 时间戳越窗 → 40113（v3 时间窗，越窗只重签）
    const expired = await client.unsigned('GET', statusUrl, undefined, {
      Authorization: `Bearer ${accessToken}`,
      ...miniClientHeaders(client),
      ...miniAppV3Headers({
        client,
        method: 'GET',
        path: '/auth/wechat/status',
        reg,
        timestamp: Date.now() - 6 * 60 * 1000,
      }),
    })
    expect(bodyOf(expired).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE,
    )
  })

  it('bindTicket 重放 → 40135；手机号 code 无效 → 40131（票据一次性）', async () => {
    const phone = `1290000${runSuffix.slice(0, 4)}`
    const phoneCode = `phone-${phone}`
    setPhone(phoneCode, phone)

    const ticket = await login(client, `replay-${runSuffix}`)
    const first = await phoneLogin(client, { phoneCode, bindTicket: ticket.bindTicket })
    expect(first.code).toBe(20000)

    const replay = await phoneLogin(client, { phoneCode, bindTicket: ticket.bindTicket })
    expect(replay.code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_BIND_TICKET_INVALID,
    )

    const badTicket = await login(client, `bad-phone-code-${runSuffix}`)
    const badPhone = await phoneLogin(client, {
      phoneCode: `unknown-phone-code-${runSuffix}`,
      bindTicket: badTicket.bindTicket,
    })
    expect(badPhone.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_CODE_INVALID)
  })

  it('换绑手机号：新号未被占用 → identity 原地更新、全端下线、新 AT/RT/sessionKey 可用', async () => {
    const oldPhone = `1280000${runSuffix.slice(0, 4)}`
    const newPhone = `1270000${runSuffix.slice(0, 4)}`
    const oldCode = `change-old-${runSuffix}`
    const newCode = `change-new-${runSuffix}`
    setPhone(oldCode, oldPhone)
    setPhone(newCode, newPhone)

    const ticket = await login(client, `change-phone-${runSuffix}`)
    const first = await phoneLogin(client, { phoneCode: oldCode, bindTicket: ticket.bindTicket })
    expect(first.code).toBe(20000)
    const userId = String(decodeJwtPayload(first.data.accessToken as string).userId)

    const changed = await signedRequest<IWechatTokensLike>(
      'POST',
      '/auth/wechat/phone/change',
      { newPhoneCode: newCode, oldPhoneCode: oldCode },
      first.data,
    )
    expect(changed.code).toBe(20000)
    expect(changed.data.accessToken).toBeTruthy()
    expect(changed.data.refreshToken).toBeTruthy()
    expect(changed.data.sessionKey).toBeTruthy()

    // 唯一 login 手机号行被**更新**（不是插入第二行 → uq_identity 不炸）
    const identityRows = await loginPhoneIdentityRows(userId)
    expect(identityRows).toHaveLength(1)
    expect(identityRows[0]?.value_hash).toBe(identityShared.generateValueHash(newPhone))

    // 旧 AT 的会话已被撤销
    const oldStatus = await signedRequest<unknown>(
      'GET',
      '/auth/wechat/status',
      undefined,
      first.data,
    )
    expect(oldStatus.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED)

    // 新 AT + 新 sessionKey 可用，且 phoneMasked 指向新号
    const newStatus = await signedRequest<{ bound: boolean; phoneMasked: string | null }>(
      'GET',
      '/auth/wechat/status',
      undefined,
      changed.data,
    )
    expect(newStatus.code).toBe(20000)
    expect(newStatus.data.bound).toBe(true)
    expect(newStatus.data.phoneMasked).toContain('*')
  })

  it('换绑手机号：新号属于他人 → 40133，且 identity 不变', async () => {
    const myPhone = `1260000${runSuffix.slice(0, 4)}`
    const otherPhone = `1250000${runSuffix.slice(0, 4)}`
    const myCode = `change-conflict-old-${runSuffix}`
    const otherCode = `change-conflict-other-${runSuffix}`
    setPhone(myCode, myPhone)
    setPhone(otherCode, otherPhone)

    await createAppUserWithPhone('it-wechat-change-owner', otherPhone)

    const ticket = await login(client, `change-conflict-${runSuffix}`)
    const first = await phoneLogin(client, { phoneCode: myCode, bindTicket: ticket.bindTicket })
    expect(first.code).toBe(20000)
    const userId = String(decodeJwtPayload(first.data.accessToken as string).userId)
    const before = await loginPhoneIdentityRows(userId)

    const conflict = await signedRequest<unknown>(
      'POST',
      '/auth/wechat/phone/change',
      { newPhoneCode: otherCode, oldPhoneCode: myCode },
      first.data,
    )
    expect(conflict.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_BINDING_CONFLICT)
    expect(await loginPhoneIdentityRows(userId)).toEqual(before)
  })

  it('解绑微信：step-up 不符 → 40134 且绑定保留；成功后绑定删除、会话撤销、再登录要手机号', async () => {
    const myPhone = `1240000${runSuffix.slice(0, 4)}`
    const otherPhone = `1230000${runSuffix.slice(0, 4)}`
    const myCode = `unbind-phone-${runSuffix}`
    const otherCode = `unbind-other-${runSuffix}`
    setPhone(myCode, myPhone)
    setPhone(otherCode, otherPhone)
    await createAppUserWithPhone('it-wechat-unbind-other', otherPhone)

    const loginCode = `unbind-${runSuffix}`
    const ticket = await login(client, loginCode)
    const bound = await phoneLogin(client, { phoneCode: myCode, bindTicket: ticket.bindTicket })
    expect(bound.code).toBe(20000)
    const userId = String(decodeJwtPayload(bound.data.accessToken as string).userId)
    expect(await bindingCount(userId)).toBe(1)

    const wrongStepUp = await signedRequest<unknown>(
      'POST',
      '/auth/wechat/unbind',
      { phoneCode: otherCode },
      bound.data,
    )
    expect(wrongStepUp.code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_PHONE_REQUIRED,
    )
    expect(await bindingCount(userId)).toBe(1)

    const unbound = await signedRequest<boolean>(
      'POST',
      '/auth/wechat/unbind',
      { phoneCode: myCode },
      bound.data,
    )
    expect(unbound.code).toBe(20000)
    expect(unbound.data).toBe(true)
    expect(await bindingCount(userId)).toBe(0)

    // 解绑撤销全部会话：旧 AT 下一次请求 40101
    const oldStatus = await signedRequest<unknown>(
      'GET',
      '/auth/wechat/status',
      undefined,
      bound.data,
    )
    expect(oldStatus.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED)

    // 该 openid 不再绑定 → 重新登录回到 phone_required
    const again = await login(client, loginCode)
    expect(again.status).toBe('phone_required')
  })

  it('绑定第二个微信：成功；openid 已被他人绑定 → 40133', async () => {
    const phone = `1220000${runSuffix.slice(0, 4)}`
    const phoneCode = `phone-${phone}`
    setPhone(phoneCode, phone)

    const ownerTicket = await login(client, `bind-owner-${runSuffix}`)
    const owner = await phoneLogin(client, {
      phoneCode,
      bindTicket: ownerTicket.bindTicket,
    })
    expect(owner.code).toBe(20000)
    const userId = String(decodeJwtPayload(owner.data.accessToken as string).userId)

    const secondLoginCode = `bind-second-${runSuffix}`
    const boundSecond = await signedRequest<{ bound: boolean }>(
      'POST',
      '/auth/wechat/bind',
      { loginCode: secondLoginCode, phoneCode },
      owner.data,
    )
    expect(boundSecond.code).toBe(20000)
    expect(boundSecond.data.bound).toBe(true)
    expect(await bindingCount(userId)).toBe(2)

    // 另一个 app 用户已绑定自己的微信（直接种 fixture，避免同设备再登录替换掉 owner 会话）
    const otherPhone = `1210000${runSuffix.slice(0, 4)}`
    const otherPhoneCode = `phone-${otherPhone}`
    setPhone(otherPhoneCode, otherPhone)
    const otherLoginCode = `bind-other-${runSuffix}`
    const otherOpenid = `openid-bind-other-${runSuffix}`
    stub.openids.set(otherLoginCode, otherOpenid)
    const otherUser = await createAppUserWithPhone('it-wechat-bind-other', otherPhone)
    await dataSource.query(
      `INSERT INTO sys_user_wechat (user_id, app_id, openid, status) VALUES ($1, $2, $3, true)`,
      [otherUser.id, APP_ID, otherOpenid],
    )

    const conflict = await signedRequest<unknown>(
      'POST',
      '/auth/wechat/bind',
      { loginCode: otherLoginCode, phoneCode },
      owner.data,
    )
    expect(conflict.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_BINDING_CONFLICT)
    expect(await bindingCount(userId)).toBe(2)
  })

  it('unionid 指向一个已有手机号的 app 用户 + 手机号全新 → 40133（不静默换绑、不撞唯一键）', async () => {
    const ownerPhone = `1200000${runSuffix.slice(0, 4)}`
    const ownerCode = `union-owner-${runSuffix}`
    const newPhone = `1190000${runSuffix.slice(0, 4)}`
    const newPhoneCode = `union-new-phone-${runSuffix}`
    setPhone(ownerCode, ownerPhone)
    setPhone(newPhoneCode, newPhone)

    const ownerTicket = await login(client, `union-owner-login-${runSuffix}`)
    const owner = await phoneLogin(client, {
      phoneCode: ownerCode,
      bindTicket: ownerTicket.bindTicket,
    })
    expect(owner.code).toBe(20000)
    const userId = String(decodeJwtPayload(owner.data.accessToken as string).userId)

    // 同一 unionid 的另一个 openid（多小程序 / 数据订正场景）：直接种绑定行
    const unionid = `union-${runSuffix}`
    await dataSource.query(
      `INSERT INTO sys_user_wechat (user_id, app_id, openid, unionid, status)
       VALUES ($1, $2, $3, $4, true)`,
      [userId, APP_ID, `openid-union-other-${runSuffix}`, unionid],
    )

    const newLoginCode = `union-new-${runSuffix}`
    stub.openids.set(newLoginCode, `openid-union-new-${runSuffix}`)
    stub.unionids.set(newLoginCode, unionid)
    const ticket = await login(client, newLoginCode)
    expect(ticket.status).toBe('phone_required')

    const result = await phoneLogin(client, {
      phoneCode: newPhoneCode,
      bindTicket: ticket.bindTicket,
    })
    expect(result.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_WECHAT_BINDING_CONFLICT)
    expect(
      await dataSource.query(`SELECT count(*)::int AS n FROM sys_user_wechat WHERE openid = $1`, [
        `openid-union-new-${runSuffix}`,
      ]),
    ).toEqual([{ n: 0 }])
  })
})

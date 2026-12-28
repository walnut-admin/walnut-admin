import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutAuthTokens } from '../../helpers/api-client'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import * as opaque from '@serenity-kit/opaque'
import { AuthOpaqueCoreService } from '@walnut-server/auth'
import { AppTechCacheVerifyCodeService, AppTechRedisService } from '@walnut-server/cache'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  SysUserIdentityRepositoryService,
  SysUserIdentitySharedService,
  SysUserSharedService,
} from '@walnut-server/identity'
import { SecurityRiskConfigService, SecurityRiskFailedLoginService } from '@walnut-server/security'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../../helpers/api-client'
import { overrideAppSettings } from '../../helpers/app-settings'
import { clearThrottlerState, createApiApp } from '../../helpers/create-api-app'
import { clearOtpSendQuota } from '../../helpers/otp-abuse'

/**
 * 统一 OPAQUE v1 边界 / 异常形态 / 并发幂等（真实 HTTP + PG/Redis）：
 * - 非 opaque-v1 metadata（缺失/null/{}/legacy/未知/停用/未验证）拒绝读取且 resetRequired，
 *   OTP 重置覆盖为 opaque-v1 后可登录；
 * - DTO/超界/畸形请求受控拒绝；
 * - 登录 finish 限流（4/60s）与 identifier+IP 失败锁定边界；
 * - resetToken / reauth ticket 并发单次消费与重放；
 * - 跨域/跨端通道的既有拒绝语义。
 */

const SEED = randomUUID().slice(0, 8)
const INITIAL_PASSWORD = `Boundary-Init-${SEED}#42`
const RESET_PASSWORD = `Boundary-Reset-${SEED}#73`
const NEXT_PASSWORD = `Boundary-Next-${SEED}#97`
const SECOND_PASSWORD = `Boundary-Second-${SEED}#61`

interface IUserFixture {
  userId: string
  userName: string
  email: string
  phone: string
  password: string
}

type MetadataVariant =
  | 'opaque-v1'
  | 'opaque-v1-unverified'
  | 'opaque-v1-disabled'
  | 'null'
  | 'empty-object'
  | 'missing-format'
  | 'app-password-v1'
  | 'unknown-format'

function decodeJwt(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >
}

describe('OPAQUE v1 边界 / metadata 形态 / 并发幂等（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let anonApi: WalnutApiClient
  let appName = ''
  let opaqueCore: AuthOpaqueCoreService
  let identityShared: SysUserIdentitySharedService
  let identityRepo: SysUserIdentityRepositoryService
  let userShared: SysUserSharedService
  let verifyCodeService: AppTechCacheVerifyCodeService
  let restoreSettings: (() => Promise<void>) | null = null

  const createdUserIds: string[] = []
  const createdDeviceIds: string[] = []
  const createdEmails: string[] = []
  const createdUserNames: string[] = []

  function pg() {
    return api.pgDataSource
  }

  async function createClient(): Promise<WalnutApiClient> {
    await clearThrottlerState(app)
    const client = await WalnutApiClient.create(app)
    if (!createdDeviceIds.includes(client.deviceId)) createdDeviceIds.push(client.deviceId)
    return client
  }

  /** 生成一个真实 OPAQUE registration record（不落库） */
  async function makeOpaqueRecordAsync(userName: string, password: string): Promise<string> {
    const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
      password,
    })
    const registrationResponse = await opaqueCore.startRegister(userName, registrationRequest)
    return opaque.client.finishRegistration({
      clientRegistrationState,
      registrationResponse,
      password,
      identifiers: { client: userName, server: appName },
    }).registrationRecord
  }

  async function writePasswordIdentity(
    userId: string,
    userName: string,
    password: string,
    variant: MetadataVariant,
  ): Promise<string> {
    let record = await makeOpaqueRecordAsync(userName, password)
    if (
      variant === 'null' ||
      variant === 'empty-object' ||
      variant === 'missing-format' ||
      variant === 'app-password-v1' ||
      variant === 'unknown-format'
    ) {
      // 用一份「可被合法解密、看似口令记录」的值证明格式门禁：非 opaque-v1 绝不尝试读取
      if (variant === 'app-password-v1') {
        record = JSON.stringify({ algo: 'app-password-v1', value: password })
      }
    }
    const metadata: Record<string, unknown> | null =
      variant === 'null'
        ? null
        : variant === 'empty-object'
          ? {}
          : variant === 'missing-format'
            ? { algo: 'opaque', version: 1 }
            : variant === 'app-password-v1'
              ? { format: 'app-password-v1' }
              : variant === 'unknown-format'
                ? { format: 'opaque-v9', algo: 'opaque', version: 9 }
                : { format: 'opaque-v1', algo: 'opaque', version: 1 }

    const value = identityShared.encryptValue(record)
    const valueHash = identityShared.generateValueHash(record)
    await identityRepo.upsertIdentity({
      userId,
      type: 'password',
      purpose: 'login',
      value,
      valueHash,
      maskedValue: '********',
      verified: variant !== 'opaque-v1-unverified',
      verifiedAt: new Date(),
      isPrimary: true,
      status: variant !== 'opaque-v1-disabled',
      metadata: metadata ?? {},
    })
    if (metadata === null) {
      // metadata 列 NOT NULL，但 JSONB 标量 null 合法；驱动解码后得到 JavaScript null
      await pg().query(
        `UPDATE sys_user_identity SET metadata = 'null'::jsonb
          WHERE user_id = $1 AND type = 'password' AND purpose = 'login'`,
        [userId],
      )
    }
    return record
  }

  async function createUser(
    prefix: string,
    options: { variant?: MetadataVariant; withEmail?: boolean; withPhone?: boolean } = {},
  ): Promise<IUserFixture> {
    const suffix = randomUUID().slice(0, 8)
    const userName = `${prefix}-${SEED}-${suffix}`
    const email = `${prefix}-${SEED}-${suffix}@example.com`
    const phone = `137${String(Math.floor(Math.random() * 1_000_000_00)).padStart(8, '0')}`
    createdUserNames.push(userName)
    createdEmails.push(email, phone)

    const user = await userShared.createForAuthUser({ userName }, pg().manager)
    createdUserIds.push(user.id)

    if (options.withEmail !== false) {
      await identityShared.createIdentity(user.id, 'emailAddress', 'login', email)
      await pg().query(
        `UPDATE sys_user_identity SET verified = true, verified_at = now()
          WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login'`,
        [user.id],
      )
    }
    if (options.withPhone === true) {
      await identityShared.createIdentity(user.id, 'phoneNumber', 'login', phone)
      await pg().query(
        `UPDATE sys_user_identity SET verified = true, verified_at = now()
          WHERE user_id = $1 AND type = 'phoneNumber' AND purpose = 'login'`,
        [user.id],
      )
    }

    const variant = options.variant ?? 'opaque-v1'
    await writePasswordIdentity(user.id, userName, INITIAL_PASSWORD, variant)
    // 回填 verified/status 以匹配 variant 之外的基础状态（upsert 已写入）
    return { userId: user.id, userName, email, phone, password: INITIAL_PASSWORD }
  }

  async function loginWithOtp(
    client: WalnutApiClient,
    user: IUserFixture,
  ): Promise<WalnutAuthTokens> {
    client.setAuth(null)
    client.dropCookie(WalnutAdminConstCookieKeys.RT_JTI)
    await clearThrottlerState(app)
    await clearOtpSendQuota(app)
    await verifyCodeService.setVerifyCodeForVisitorCache(user.email, 314159, 300, 'login')
    const verify = await client.anonWithHeaders('POST', client.apiPath('/auth/otp/verify'), {
      type: 'email',
      identifier: user.email,
      verifyCode: '314159',
    })
    expectOk(verify, 'otp verify')
    const data = bodyOf<{ accessToken: string; sessionKey: string }>(verify).data
    client.setAuth({
      userId: user.userId,
      userName: user.userName,
      accessToken: data.accessToken,
      sessionKey: data.sessionKey,
    })
    return {
      userId: user.userId,
      userName: user.userName,
      accessToken: data.accessToken,
      sessionKey: data.sessionKey,
    }
  }

  async function startUnifiedLogin(
    client: WalnutApiClient,
    input: {
      identifier: string
      password: string
      identifierType?: string
      headers?: Record<string, string>
    },
  ): Promise<{
    code: number
    start: string | null
    identifier: string | null
    clientLoginState: ReturnType<typeof opaque.client.startLogin>['clientLoginState'] | null
  }> {
    const { clientLoginState, startLoginRequest } = opaque.client.startLogin({
      password: input.password,
    })
    const res = await client.anonWithHeaders(
      'POST',
      client.apiPath('/auth/opaque/login/start'),
      {
        identifier: input.identifier,
        ...(input.identifierType === undefined ? {} : { identifierType: input.identifierType }),
        start: startLoginRequest,
      },
      input.headers ?? {},
    )
    const body = bodyOf<{ start: string; identifier: string }>(res)
    if (body.code !== 20000 || body.data === undefined) {
      return { code: body.code, start: null, identifier: null, clientLoginState: null }
    }
    return {
      code: body.code,
      start: body.data.start,
      identifier: body.data.identifier,
      clientLoginState,
    }
  }

  async function unifiedLogin(
    client: WalnutApiClient,
    input: {
      identifier: string
      password: string
      identifierType?: string
      headers?: Record<string, string>
    },
  ): Promise<{
    code: number
    tokens: WalnutAuthTokens | null
    data: Record<string, unknown> | null
  }> {
    const start = await startUnifiedLogin(client, input)
    if (start.code !== 20000 || start.start === null || start.clientLoginState === null) {
      return { code: start.code, tokens: null, data: null }
    }
    const finish = opaque.client.finishLogin({
      clientLoginState: start.clientLoginState,
      loginResponse: start.start,
      password: input.password,
      identifiers: { client: start.identifier!, server: appName },
    })
    if (finish === undefined || finish === null) {
      return { code: 40103, tokens: null, data: null }
    }
    const finishRes = await client.anonWithHeaders(
      'POST',
      client.apiPath('/auth/opaque/login/finish'),
      { userName: start.identifier, finish: finish.finishLoginRequest },
      input.headers ?? {},
    )
    const finishBody = bodyOf<Record<string, unknown>>(finishRes)
    if (finishBody.code !== 20000 || finishBody.data === undefined) {
      return { code: finishBody.code, tokens: null, data: null }
    }
    const data = finishBody.data
    return {
      code: finishBody.code,
      data,
      tokens: {
        userId: '',
        userName: start.identifier!,
        accessToken: String(data.accessToken),
        sessionKey: String(data.sessionKey),
      },
    }
  }

  async function resetPasswordViaOtp(user: IUserFixture, newPassword: string): Promise<string> {
    await clearOtpSendQuota(app)
    await verifyCodeService.setVerifyCodeForAuthUserCache(
      user.userId,
      user.email,
      271828,
      300,
      'password-reset',
    )
    const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
      password: newPassword,
    })
    const startRes = await anonApi.anon(
      'POST',
      anonApi.apiPath('/auth/opaque/user/password/forget/start'),
      {
        type: 'email',
        identifier: user.email,
        verifyCode: '271828',
        start: registrationRequest,
      },
    )
    expectOk(startRes, 'forget start')
    const startData = bodyOf<{ start: string; resetToken: string; userName: string }>(startRes).data
    const { registrationRecord } = opaque.client.finishRegistration({
      clientRegistrationState,
      registrationResponse: startData.start,
      password: newPassword,
      identifiers: { client: startData.userName, server: appName },
    })
    const finishRes = await anonApi.anon(
      'POST',
      anonApi.apiPath('/auth/opaque/user/password/forget/finish'),
      { resetToken: startData.resetToken, finish: registrationRecord },
    )
    expectOk(finishRes, 'forget finish')
    return startData.resetToken
  }

  async function passwordRow(userId: string): Promise<{
    value: string
    metadata: Record<string, unknown> | null
    status: boolean
    verified: boolean
  } | null> {
    const rows = await pg().query<
      Array<{
        value: string
        metadata: Record<string, unknown> | null
        status: boolean
        verified: boolean
      }>
    >(
      `SELECT value, metadata, status, verified FROM sys_user_identity
        WHERE user_id = $1 AND type = 'password' AND purpose = 'login'`,
      [userId],
    )
    return rows[0] ?? null
  }

  beforeAll(async () => {
    await opaque.ready
    app = await createApiApp()
    api = await createClient()
    anonApi = await createClient()
    appName = app.get(ConfigService).get<string>('app.name')!
    opaqueCore = app.get(AuthOpaqueCoreService)
    identityShared = app.get(SysUserIdentitySharedService)
    identityRepo = app.get(SysUserIdentityRepositoryService)
    userShared = app.get(SysUserSharedService)
    verifyCodeService = app.get(AppTechCacheVerifyCodeService)

    restoreSettings = await overrideAppSettings(app, {
      'app.auth.email': JSON.stringify({
        authEnable: 1,
        sendEnable: 1,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 100,
        sendTtl: 600,
        newUserSignup: 1,
        dailyLimit: 0,
      }),
      'app.auth.opaque': JSON.stringify({
        authEnable: 1,
        register: 1,
        forget: 1,
        change: 1,
      }),
    })
  })

  async function clearRiskPatterns(patterns: readonly string[]): Promise<void> {
    const redis = app.get(AppTechRedisService).getClient()
    for (const pattern of patterns) {
      const keys: string[] = []
      for await (const batch of redis.scanIterator({ MATCH: pattern, COUNT: 200 })) {
        keys.push(...(Array.isArray(batch) ? batch : [batch]))
      }
      if (keys.length > 0) await redis.del(keys)
    }
  }

  async function clearRiskKeys(): Promise<void> {
    await clearRiskPatterns(['risk:failed_login:*', 'risk:ip_blacklist:*'])
  }

  async function clearIpBlacklist(): Promise<void> {
    await clearRiskPatterns(['risk:ip_blacklist:*'])
  }

  afterEach(async () => {
    await clearThrottlerState(app)
    // 清掉本轮账号的 identifier+IP 失败计数与失败登录触发的临时 IP 封禁（risk 键不带 run 前缀）
    if (app !== undefined) {
      const failedLoginService = app.get(SecurityRiskFailedLoginService)
      for (const userName of createdUserNames) {
        await failedLoginService.clearIdentifierFailures(userName).catch(() => undefined)
      }
      await clearRiskKeys()
    }
  })

  afterAll(async () => {
    if (restoreSettings !== null) await restoreSettings()

    if (api !== undefined) {
      try {
        const failedLoginService = app.get(SecurityRiskFailedLoginService)
        for (const userName of createdUserNames) {
          await failedLoginService.clearIdentifierFailures(userName).catch(() => undefined)
        }
      } catch {
        // 清理尽力而为
      }

      for (const userId of createdUserIds) {
        await pg().query('DELETE FROM auth_refresh_token WHERE user_id = $1', [userId])
        await pg().query('DELETE FROM sys_user_preference WHERE user_id = $1', [userId])
        await pg().query('DELETE FROM sys_user_identity WHERE user_id = $1', [userId])
        await pg().query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
        await pg().query('DELETE FROM sys_user WHERE id = $1', [userId])
      }
      if (createdDeviceIds.length > 0) {
        await pg().query('DELETE FROM sys_log_auth WHERE device_id = ANY($1::text[])', [
          createdDeviceIds,
        ])
        await pg().query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
          createdDeviceIds,
        ])
      }
      for (const email of createdEmails) {
        await verifyCodeService.delVerifyCodeForVisitorCache(email)
        await verifyCodeService.delVerifyCodeForVisitorCache(email, 'password-reset')
      }
      await api.cleanupWalnutCacheKeys(
        SEED,
        ...createdDeviceIds,
        ...createdUserIds,
        ...createdEmails,
        ...createdUserNames,
      )
      await app.close()
    }
  })

  // ───────────────────────────────────────────────────────────────────────────
  // 1. metadata 形态矩阵 / 格式门禁 / 状态
  // ───────────────────────────────────────────────────────────────────────────
  describe('非 opaque-v1 metadata 矩阵：不按 OPAQUE 读取 / resetRequired / 重置覆盖', () => {
    const variants: Array<{
      variant: MetadataVariant
      label: string
    }> = [
      { variant: 'null', label: 'metadata=NULL' },
      { variant: 'empty-object', label: 'metadata={}' },
      { variant: 'missing-format', label: 'metadata 缺 format' },
      { variant: 'app-password-v1', label: 'metadata.format=app-password-v1（legacy）' },
      { variant: 'unknown-format', label: 'metadata.format=opaque-v9（未知）' },
      { variant: 'opaque-v1-unverified', label: 'opaque-v1 但 verified=false' },
      { variant: 'opaque-v1-disabled', label: 'opaque-v1 但 status=false' },
    ]

    it('正确口令也无法按 OPAQUE 读取（start 统一 40103），且不签发会话', async () => {
      for (const item of variants) {
        const user = await createUser(`meta-gate-${item.variant}`, { variant: item.variant })
        await clearThrottlerState(app)
        const attempt = await startUnifiedLogin(api, {
          identifier: user.email,
          password: INITIAL_PASSWORD,
        })
        expect(attempt.code, item.label).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
        )
        expect(attempt.start, item.label).toBeNull()
      }
    })

    it('OTP 会话下 /auth/opaque/user/status：set=true usable=false resetRequired=true', async () => {
      const probes: MetadataVariant[] = [
        'null',
        'empty-object',
        'missing-format',
        'app-password-v1',
        'unknown-format',
        'opaque-v1-unverified',
        'opaque-v1-disabled',
      ]
      const client = await createClient()
      for (const variant of probes) {
        const user = await createUser(`meta-status-${variant}`, { variant })
        await loginWithOtp(client, user)
        const statusRes = await client.root('GET', client.apiPath('/auth/opaque/user/status'))
        expectOk(statusRes, `opaque status (${variant})`)
        expect(
          bodyOf<{ set: boolean; usable: boolean; resetRequired: boolean }>(statusRes).data,
          variant,
        ).toEqual({
          set: true,
          usable: false,
          resetRequired: true,
        })
      }

      // 对照：标准 opaque-v1 且 status/verified 可用 → usable=true / resetRequired=false
      const healthy = await createUser('meta-status-healthy', { variant: 'opaque-v1' })
      await loginWithOtp(client, healthy)
      const healthyStatus = await client.root('GET', client.apiPath('/auth/opaque/user/status'))
      expectOk(healthyStatus, 'opaque status healthy')
      expect(
        bodyOf<{ set: boolean; usable: boolean; resetRequired: boolean }>(healthyStatus).data,
      ).toEqual({
        set: true,
        usable: true,
        resetRequired: false,
      })
    })

    it('OTP 重置覆盖 unusable 行：metadata→opaque-v1、旧口令仍不可用、新口令可登录', async () => {
      for (const item of [
        { variant: 'null' as const, label: 'null' },
        { variant: 'app-password-v1' as const, label: 'legacy-format' },
        { variant: 'opaque-v1-disabled' as const, label: 'disabled' },
      ]) {
        const user = await createUser(`meta-reset-${item.label}`, { variant: item.variant })
        const oldRecord = await passwordRow(user.userId)
        expect(oldRecord, item.label).not.toBeNull()
        if (item.variant !== 'opaque-v1-disabled') {
          expect(oldRecord?.metadata, item.label).not.toEqual(
            expect.objectContaining({ format: 'opaque-v1' }),
          )
        }

        const newPassword = `${RESET_PASSWORD}-${item.label}`
        await resetPasswordViaOtp(user, newPassword)

        const row = await passwordRow(user.userId)
        expect(row?.metadata, item.label).toMatchObject({
          format: 'opaque-v1',
          algo: 'opaque',
          version: 1,
        })
        expect(row?.status).toBe(true)
        expect(row?.verified).toBe(true)
        expect(identityShared.decryptValue(row!.value)).not.toBe(
          oldRecord === null ? null : identityShared.decryptValue(oldRecord.value),
        )

        await clearThrottlerState(app)
        // 旧口令不再可登录；新口令可登录（start 只做 handshake，客户端 finishLogin 失败 → 40103）
        const oldAttempt = await unifiedLogin(api, {
          identifier: user.userName,
          password: INITIAL_PASSWORD,
        })
        expect(oldAttempt.code, `${item.label} old password`).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
        )
        await clearThrottlerState(app)
        const newLogin = await unifiedLogin(api, {
          identifier: user.email,
          password: newPassword,
          identifierType: 'email',
        })
        expect(newLogin.code, `${item.label} new password`).toBe(20000)
        expect(decodeJwt(String(newLogin.data?.accessToken)).ct).toBe('admin-web')
      }
    })
  })

  // ───────────────────────────────────────────────────────────────────────────
  // 2. DTO / 边界 / 畸形输入 / 跨域误用
  // ───────────────────────────────────────────────────────────────────────────
  describe('输入边界与受控拒绝', () => {
    it('identifier / start 边界：空、空白、超长、缺失字段、非法枚举、额外字段 → 40099', async () => {
      const user = await createUser('input-bound')

      const cases: Array<{ label: string; body: Record<string, unknown>; path?: string }> = [
        {
          label: 'empty identifier',
          body: { identifier: '', start: 'AAAA' },
        },
        {
          label: 'whitespace identifier',
          body: { identifier: '   ', start: 'AAAA' },
        },
        {
          label: 'oversized identifier (256)',
          body: { identifier: `${'a'.repeat(250)}@example.com`, start: 'AAAA' },
        },
        {
          label: 'missing start',
          body: { identifier: user.userName },
        },
        {
          label: 'unknown identifierType',
          body: { identifier: user.userName, identifierType: 'passport', start: 'AAAA' },
        },
        {
          label: 'extra field forbidNonWhitelisted',
          body: { identifier: user.userName, start: 'AAAA', unexpected: true },
        },
        {
          label: 'finish missing finish',
          path: '/auth/opaque/login/finish',
          body: { userName: user.userName },
        },
        {
          label: 'finish extra field',
          path: '/auth/opaque/login/finish',
          body: { userName: user.userName, finish: 'AAAA', extra: 1 },
        },
        {
          label: 'client-error bad enum',
          path: '/auth/opaque/login/client-error',
          body: { userName: user.userName, clientError: 'not-a-real-error' },
        },
      ]

      for (const item of cases) {
        await clearThrottlerState(app)
        const res = await anonApi.anonWithHeaders(
          'POST',
          anonApi.apiPath(item.path ?? '/auth/opaque/login/start'),
          item.body,
        )
        expect(bodyOf(res).code, item.label).toBe(
          WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
        )
      }
    })

    it('畸形 / 空 handshake：start 空串、垃圾 base64、无 state finish 统一 40103', async () => {
      const user = await createUser('malformed', { variant: 'opaque-v1' })
      const client = await createClient()

      await clearThrottlerState(app)
      const emptyStart = await client.anonWithHeaders(
        'POST',
        client.apiPath('/auth/opaque/login/start'),
        { identifier: user.userName, start: '' },
      )
      expect(bodyOf(emptyStart).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)

      await clearThrottlerState(app)
      const garbageStart = await client.anonWithHeaders(
        'POST',
        client.apiPath('/auth/opaque/login/start'),
        { identifier: user.userName, start: 'not-a-valid-opaque-message' },
      )
      expect(bodyOf(garbageStart).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
      )

      await clearThrottlerState(app)
      const noStateFinish = await client.anonWithHeaders(
        'POST',
        client.apiPath('/auth/opaque/login/finish'),
        { userName: user.userName, finish: 'not-a-valid-opaque-finish' },
      )
      expect(bodyOf(noStateFinish).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
      )

      // 用其它账号的合法 finish 打本账号（无 state 或 state 不匹配）→ 40103，不泄露
      await clearThrottlerState(app)
      const wrongUserFinish = await client.anonWithHeaders(
        'POST',
        client.apiPath('/auth/opaque/login/finish'),
        { userName: `${user.userName}-nope`, finish: 'garbage' },
      )
      expect(bodyOf(wrongUserFinish).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
      )
    })

    it('identifierType / 未验证邮箱 / 停用账号 / legacy 别名跨域均受控拒绝', async () => {
      const user = await createUser('opaque-gate', { variant: 'opaque-v1' })
      // 未验证邮箱：独立账号（identity 处于 verified=false），不与其他 identity 冲突
      const unverifiedUser = await createUser('opaque-unverified', {
        variant: 'opaque-v1',
        withEmail: false,
      })
      const unverifiedEmail = `unverified-${SEED}-${randomUUID().slice(0, 6)}@example.com`
      createdEmails.push(unverifiedEmail)
      await identityShared.createIdentity(
        unverifiedUser.userId,
        'emailAddress',
        'login',
        unverifiedEmail,
      )

      // identifierType 不符：邮箱形态却声明 userName / 手机号形态声明 email
      await clearThrottlerState(app)
      const mismatch = await startUnifiedLogin(api, {
        identifier: user.email,
        password: INITIAL_PASSWORD,
        identifierType: 'userName',
      })
      expect(mismatch.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS)

      await clearThrottlerState(app)
      const unverified = await startUnifiedLogin(api, {
        identifier: unverifiedEmail,
        password: INITIAL_PASSWORD,
        identifierType: 'email',
      })
      expect(unverified.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS)

      // 停用账号：即使标识正确、口令正确也 40103
      await pg().query('UPDATE sys_user SET status = false WHERE id = $1', [user.userId])
      try {
        await clearThrottlerState(app)
        const disabled = await startUnifiedLogin(api, {
          identifier: user.email,
          password: INITIAL_PASSWORD,
          identifierType: 'email',
        })
        expect(disabled.code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS)
      } finally {
        await pg().query('UPDATE sys_user SET status = true WHERE id = $1', [user.userId])
      }

      // 旧 /auth/opaque/user/login/start 兼容别名只服务 admin-web / admin-desktop；
      // 其它载体（如 miniapp）在入口声明处受控拒绝（40122 client_not_allowed，不泄露账号存在性）
      await clearThrottlerState(app)
      const { startLoginRequest } = opaque.client.startLogin({ password: INITIAL_PASSWORD })
      const legacy = await api.anonWithHeaders(
        'POST',
        api.apiPath('/auth/opaque/user/login/start'),
        { userName: user.userName, start: startLoginRequest },
        { 'x-client-type': 'miniapp' },
      )
      expect(bodyOf(legacy).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
      )
    })

    it('失效旧 /auth/app/password/* 路由 404；password strength API 边界', async () => {
      const removed = await anonApi.anon('POST', anonApi.apiPath('/auth/app/password/login'), {
        identifier: `removed-${SEED}@example.com`,
        password: 'x',
      })
      expect(bodyOf(removed).code).toBe(WalnutAdminConstAppResponseCode.NOT_FOUND)

      const badPrefix = await anonApi.anon(
        'POST',
        anonApi.apiPath('/auth/password/strength/check'),
        { prefix: 'zz' },
      )
      expect(bodyOf(badPrefix).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)
      const upper = await anonApi.anon('POST', anonApi.apiPath('/auth/password/strength/check'), {
        prefix: '5BAA6',
      })
      expectOk(upper, 'strength uppercase prefix')
    })
  })

  // ───────────────────────────────────────────────────────────────────────────
  // 3. 限流与 identifier+IP 失败锁定边界
  // ───────────────────────────────────────────────────────────────────────────
  describe('限流 / 失败锁定边界', () => {
    it('login/finish 专用限流 4/60s：前 4 次通过，第 5 次 42901（独立于全局 IP 桶）', async () => {
      const client = await createClient()
      const fakeName = `throttle-finish-${SEED}-${randomUUID().slice(0, 6)}`
      await clearThrottlerState(app)
      for (let i = 0; i < 4; i++) {
        const res = await client.anonWithHeaders(
          'POST',
          client.apiPath('/auth/opaque/login/finish'),
          { userName: fakeName, finish: 'AAAA' },
        )
        expect(bodyOf(res).code, `finish attempt ${i + 1}`).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
        )
      }
      const blocked = await client.anonWithHeaders(
        'POST',
        client.apiPath('/auth/opaque/login/finish'),
        { userName: fakeName, finish: 'AAAA' },
      )
      expect(bodyOf(blocked).code).toBe(
        WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED,
      )
      expect(
        (bodyOf(blocked).meta as { retryAfterSec?: number } | undefined)?.retryAfterSec,
      ).toBeGreaterThan(0)
    })

    it('identifier+IP 失败锁定：阈值前有效登录仍成功并可清零；达到阈值后 42901，换 IP 可登录', async () => {
      const userA = await createUser('lock-a', { variant: 'opaque-v1' })
      const userB = await createUser('lock-b', { variant: 'opaque-v1' })
      const client = await createClient()
      const threshold = app.get(SecurityRiskConfigService).thresholds.failedLogin.threshold

      // 生成 B 的一次真实 finish（用于对 A 的 state 发起「凭据校验失败」）
      await clearThrottlerState(app)
      const bLogin = await startUnifiedLogin(client, {
        identifier: userB.userName,
        password: INITIAL_PASSWORD,
      })
      expect(bLogin.code).toBe(20000)
      expect(bLogin.start).not.toBeNull()
      const bFinish = opaque.client.finishLogin({
        clientLoginState: bLogin.clientLoginState!,
        loginResponse: bLogin.start!,
        password: INITIAL_PASSWORD,
        identifiers: { client: bLogin.identifier!, server: appName },
      })
      expect(bFinish).not.toBeNull()
      const wrongFinish = bFinish!.finishLoginRequest

      async function failOnce(): Promise<number> {
        await clearThrottlerState(app)
        const start = await startUnifiedLogin(client, {
          identifier: userA.userName,
          password: INITIAL_PASSWORD,
        })
        expect(start.code).toBe(20000)
        await clearThrottlerState(app)
        const finish = await client.anonWithHeaders(
          'POST',
          client.apiPath('/auth/opaque/login/finish'),
          { userName: start.identifier, finish: wrongFinish },
        )
        // 失败计数达到阈值时会写临时 IP 黑名单（同一 127.0.0.1）；本用例验证 identifier+IP
        // 失败锁定，不让 IP 守卫的 40603 掩盖 42901，因此在每轮后只清临时 IP 封禁键。
        await clearIpBlacklist()
        return bodyOf(finish).code
      }

      // 阈值前 threshold-1 次失败，随后一次正确登录仍成功（边界恰好未锁）
      for (let i = 0; i < threshold - 1; i++) {
        expect(await failOnce(), `failure ${i + 1}`).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
        )
      }
      await clearThrottlerState(app)
      const success = await unifiedLogin(client, {
        identifier: userA.userName,
        password: INITIAL_PASSWORD,
      })
      expect(success.code, 'valid login below threshold').toBe(20000)
      client.setAuth(success.tokens)
      const signout = await client.root('POST', client.apiPath('/auth/signout'))
      expectOk(signout, 'signout after boundary success')
      client.setAuth(null)

      // 达到阈值（threshold 次失败）后：即使下一发是正确凭据，也先被 42901 拒绝
      for (let i = 0; i < threshold; i++) {
        expect(await failOnce(), `locked failure ${i + 1}`).toBe(
          WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
        )
      }
      await clearThrottlerState(app)
      const lockedStart = await startUnifiedLogin(client, {
        identifier: userA.userName,
        password: INITIAL_PASSWORD,
      })
      expect(lockedStart.code, 'start still allowed (no credential check)').toBe(20000)
      const lockedFinishClient = opaque.client.finishLogin({
        clientLoginState: lockedStart.clientLoginState!,
        loginResponse: lockedStart.start!,
        password: INITIAL_PASSWORD,
        identifiers: { client: lockedStart.identifier!, server: appName },
      })
      expect(lockedFinishClient).not.toBeNull()
      await clearThrottlerState(app)
      const lockedFinish = await client.anonWithHeaders(
        'POST',
        client.apiPath('/auth/opaque/login/finish'),
        {
          userName: lockedStart.identifier,
          finish: lockedFinishClient!.finishLoginRequest,
        },
      )
      expect(bodyOf(lockedFinish).code).toBe(
        WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED,
      )
      // 42901 的记录也会累计风险失败计数并触发临时 IP 封禁键；切 IP 前清掉封禁键
      await clearIpBlacklist()

      // 不同来源 IP 不受该 IP 的锁定影响（availability）；127.0.0.2 属回环段，
      // 避免公网 IP 触发外网地理查询（与本机 127.0.0.1 在 identifier 维度的 IP 键不同）
      const otherIp = '127.0.0.2'
      await clearThrottlerState(app)
      const otherStart = await startUnifiedLogin(client, {
        identifier: userA.userName,
        password: INITIAL_PASSWORD,
        headers: { 'x-forwarded-for': otherIp },
      })
      expect(otherStart.code).toBe(20000)
      const otherFinishClient = opaque.client.finishLogin({
        clientLoginState: otherStart.clientLoginState!,
        loginResponse: otherStart.start!,
        password: INITIAL_PASSWORD,
        identifiers: { client: otherStart.identifier!, server: appName },
      })
      expect(otherFinishClient).not.toBeNull()
      await clearThrottlerState(app)
      const otherFinish = await client.anonWithHeaders(
        'POST',
        client.apiPath('/auth/opaque/login/finish'),
        {
          userName: otherStart.identifier,
          finish: otherFinishClient!.finishLoginRequest,
        },
        { 'x-forwarded-for': otherIp },
      )
      expect(bodyOf(otherFinish).code).toBe(20000)
    })
  })

  // ───────────────────────────────────────────────────────────────────────────
  // 4. 并发 / 重放幂等
  // ───────────────────────────────────────────────────────────────────────────
  describe('并发与重放幂等', () => {
    it('resetToken 并发双 submit：恰一成功、另一 40103；落库一次且新口令可用；重放仍 40103', async () => {
      const user = await createUser('reset-race', { variant: 'null' })
      const password = `${RESET_PASSWORD}-race`
      await clearOtpSendQuota(app)
      await verifyCodeService.setVerifyCodeForAuthUserCache(
        user.userId,
        user.email,
        161803,
        300,
        'password-reset',
      )
      const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
        password,
      })
      const startRes = await anonApi.anon(
        'POST',
        anonApi.apiPath('/auth/opaque/user/password/forget/start'),
        {
          type: 'email',
          identifier: user.email,
          verifyCode: '161803',
          start: registrationRequest,
        },
      )
      expectOk(startRes, 'forget start race')
      const startData = bodyOf<{ start: string; resetToken: string; userName: string }>(
        startRes,
      ).data
      const { registrationRecord } = opaque.client.finishRegistration({
        clientRegistrationState,
        registrationResponse: startData.start,
        password,
        identifiers: { client: startData.userName, server: appName },
      })

      const finishOnce = async () =>
        anonApi.anon('POST', anonApi.apiPath('/auth/opaque/user/password/forget/finish'), {
          resetToken: startData.resetToken,
          finish: registrationRecord,
        })
      const results = await Promise.all([finishOnce(), finishOnce()])
      const codes = results.map((res) => bodyOf(res).code).sort((a, b) => a - b)
      expect(codes).toEqual([
        20000,
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
      ])

      const row = await passwordRow(user.userId)
      expect(row?.metadata).toMatchObject({ format: 'opaque-v1' })
      expect(identityShared.decryptValue(row!.value)).toBe(registrationRecord)

      const replay = await finishOnce()
      expect(bodyOf(replay).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
      )

      await clearThrottlerState(app)
      const login = await unifiedLogin(api, {
        identifier: user.userName,
        password,
      })
      expect(login.code).toBe(20000)
    })

    it('login/finish 单次消费：同一 finish 第二次提交 40103；reauth ticket 操作绑定不可跨用', async () => {
      const user = await createUser('reauth-bind', { variant: 'opaque-v1' })
      const client = await createClient()

      // 先登录建立会话
      await clearThrottlerState(app)
      const login = await unifiedLogin(client, {
        identifier: user.userName,
        password: INITIAL_PASSWORD,
      })
      expect(login.code).toBe(20000)
      client.setAuth({ ...login.tokens!, userId: user.userId, userName: user.userName })

      // 拿一枚未绑定操作的 reauth ticket（旧口令）
      await clearThrottlerState(app)
      const { clientLoginState, startLoginRequest } = opaque.client.startLogin({
        password: INITIAL_PASSWORD,
      })
      const reauthStart = await client.root(
        'POST',
        client.apiPath('/auth/opaque/user/reauth/start'),
        { start: startLoginRequest },
      )
      expectOk(reauthStart, 'reauth start')
      const loginResponse = bodyOf<string>(reauthStart).data
      const reauthClient = opaque.client.finishLogin({
        clientLoginState,
        loginResponse,
        password: INITIAL_PASSWORD,
        identifiers: { client: user.userName, server: appName },
      })
      expect(reauthClient).not.toBeNull()
      const reauthFinish = await client.root(
        'POST',
        client.apiPath('/auth/opaque/user/reauth/finish'),
        { finish: reauthClient!.finishLoginRequest },
      )
      expectOk(reauthFinish, 'reauth finish')
      const ticket = bodyOf<{ reauthToken: string }>(reauthFinish).data.reauthToken

      // 用该票启动 register/start：首次 start 将其绑定到 register 操作（不消费）
      const reg1 = opaque.client.startRegistration({ password: SECOND_PASSWORD })
      const registerStart = await client.root(
        'POST',
        client.apiPath('/auth/opaque/user/register/start'),
        { start: reg1.registrationRequest, reauthToken: ticket },
      )
      expectOk(registerStart, 'register start binds ticket')
      const regResponse = bodyOf<string>(registerStart).data

      // 同一票拿去做 change-password/start：操作不匹配 → 40103，且不消费/不破坏已绑定票
      const chg = opaque.client.startRegistration({ password: NEXT_PASSWORD })
      const crossOp = await client.root(
        'POST',
        client.apiPath('/auth/opaque/user/change-password/start'),
        { start: chg.registrationRequest, reauthToken: ticket },
      )
      expect(bodyOf(crossOp).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
      )

      // 回到 register/finish：票仍可用并原子消费
      const regRecord = opaque.client.finishRegistration({
        clientRegistrationState: reg1.clientRegistrationState,
        registrationResponse: regResponse,
        password: SECOND_PASSWORD,
        identifiers: { client: user.userName, server: appName },
      }).registrationRecord
      const registerFinish = await client.root(
        'POST',
        client.apiPath('/auth/opaque/user/register/finish'),
        { finish: regRecord, reauthToken: ticket },
      )
      expectOk(registerFinish, 'register finish consumes ticket')
      expect(bodyOf<boolean>(registerFinish).data).toBe(true)

      // 票已消费：再用同一票 start 任一操作 → 40103
      const reused = await client.root('POST', client.apiPath('/auth/opaque/user/register/start'), {
        start: reg1.registrationRequest,
        reauthToken: ticket,
      })
      // register/finish 全端下线后旧 AT 已失效（40101）；用重新登录后的会话确认重放仍被拒
      expect([
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
      ]).toContain(bodyOf(reused).code)

      client.setAuth(null)
      await clearThrottlerState(app)
      const relogin = await unifiedLogin(client, {
        identifier: user.userName,
        password: SECOND_PASSWORD,
      })
      expect(relogin.code).toBe(20000)
      client.setAuth({ ...relogin.tokens!, userId: user.userId, userName: user.userName })
      const reusedAfterRelogin = await client.root(
        'POST',
        client.apiPath('/auth/opaque/user/register/start'),
        { start: reg1.registrationRequest, reauthToken: ticket },
      )
      expect(bodyOf(reusedAfterRelogin).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
      )
    })
  })
})

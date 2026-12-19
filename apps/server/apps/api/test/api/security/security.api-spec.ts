import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { AppTechCacheVerifyCodeService, AppTechRedisService } from '@walnut-server/cache'
import { SysUserIdentitySharedService } from '@walnut-server/identity'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'
import { solveCapChallenge } from '../helpers/sign-handshake'

/**
 * D 段：`security` 系（真实 HTTP 全链）。sign 两步握手由 helpers（api-client 引导） 常态覆盖 —— 本文件补：
 * `GET /security/rsa/public-key`：Sign/Jwt/Cap 全 Free（Device guard 仍在）——返回 app_key 表 current RSA_PAIR（version 最大 ACTIVE 行）的 meta.publicKeyPem；用例自插高 version 目标行做数据自洽（与 app_key.int-spec / key.api-spec 双向隔离），afterAll 清行还原；
 * `POST /security/cap/challenge` + `/redeem`：FreeResponse 无响应壳 —— challenge 回 cap.js `{challenge:{c,s,d},token,expires}`，redeem 本地 PoW 求解后 `{success:true,...}`（helpers 的求解器再走一遍，钉 challenge/redeem 语义）；错解 → success:false；
 * `GET /security/sensitive/check` + `POST /security/sensitive/verify`（修复面）：① 缺 security 身份的用户 → 探测腿容错跳过（不再 40401），无任何可用方式 → 受控 40000（business.auth.noVerifyMethodAvailable）；② 造 security email/phone 身份后 check 列出 sms/email（password 通道已摘除）、首选 sms；③ verify email 通道对码 → 授权（sensitive_op:* 键）→ check 翻转 needsVerification=false；④ password 通道不可用（已从 availableMethods 摘除）→ 40000 verifyMethodNotAllowed；⑤ 错码 → 40000 且不授权。
 */

interface CapChallengeBody {
  challenge: { c: number; s: number; d: number }
  token: string
  expires: number
}

describe('D 段：security rsa/public-key + cap challenge/redeem + sensitive check/verify（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  let fixture: WalnutRootUserFixture | null = null
  let securityEmail = ''
  /** 自插的高 version RSA_PAIR 目标行（afterAll 清，还原 app_key 现场） */
  const seededKeyIds: string[] = []
  let verifyCodeService: AppTechCacheVerifyCodeService

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    api.enableSensitiveAutoStepUp(false)
    verifyCodeService = app.get(AppTechCacheVerifyCodeService)

    fixture = await registerRootUserFixture(app, api.pgDataSource, `security-${seed8}`, {
      seedSecurityEmail: false,
    })
    securityEmail = `security-${seed8}@walnut.local`

    const tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)
  })

  afterAll(async () => {
    if (api !== undefined && fixture !== null) {
      // 自插 app_key 行清场（restore：清掉后 current 回到进入前的 max version 行）
      for (const id of seededKeyIds) {
        await api.pgDataSource.query('DELETE FROM app_key WHERE id = $1', [id])
      }
      // sensitive 授权键（裸 Redis 键，无 WALNUT_CACHE_ 前缀，逐键显式清）
      const redis = app.get(AppTechRedisService).getClient()
      await redis.del(`sensitive_op:${fixture.userId}:${api.deviceId}:basic`)
      await redis.del(`sensitive_op:${fixture.userId}:${api.deviceId}:account_critical`)
      await api.pgDataSource.query('DELETE FROM sys_user_identity WHERE user_id = $1', [
        fixture.userId,
      ])
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await cleanupRootUserFixture(api.pgDataSource, fixture)
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
      await api.cleanupWalnutCacheKeys(seed8, api.deviceId, fixture.userId, securityEmail)
    }
    await app.close()
  })

  it('rsa/public-key → 与 app_key 表 current RSA_PAIR 行（自插高 version）的 publicKeyPem 一致', async () => {
    // 数据自洽：插一行 version 远高于现网 max 的 ACTIVE RSA_PAIR（PEM 用真实格式占位即可，
    // 端点只回读 meta.publicKeyPem 字符串，不做密码学校验）
    const maxRows: Array<{ max_version: number }> = await api.pgDataSource.query(
      `SELECT COALESCE(MAX(version), 0) AS max_version FROM app_key WHERE type = 'RSA_PAIR'`,
    )
    const highVersion = Number(maxRows[0]?.max_version) + 1000
    const publicKeyPem = `-----BEGIN PUBLIC KEY-----\nsecurity-spec-${seed8}\n-----END PUBLIC KEY-----`
    const inserted: Array<{ id: string }> = await api.pgDataSource.query(
      `INSERT INTO app_key (key, type, version, status, valid_start, meta)
       VALUES ($1, 'RSA_PAIR', $2, 'ACTIVE', now(), $3::jsonb)
       RETURNING id`,
      [
        `security-spec-${seed8}`,
        highVersion,
        JSON.stringify({ publicKeyPem, privateKeyPem: 'unused' }),
      ],
    )
    const [insertedKey] = inserted
    if (!insertedKey) throw new Error('app_key 行应已插入')
    seededKeyIds.push(insertedKey.id)

    const res = await api.root('GET', api.apiPath('/security/rsa/public-key'))
    expectOk(res, 'security rsa public-key')
    expect(bodyOf<string>(res).data).toBe(publicKeyPem)
  })

  it('cap challenge/redeem → FreeResponse 无响应壳：challenge 形状 + 本地 PoW 对解 success:true', async () => {
    const challengeRes = await api.anon('POST', api.apiPath('/security/cap/challenge'))
    // FreeResponse：body 即 cap.js 形态（无 {code,data} 壳）
    const challengeBody = challengeRes.body as CapChallengeBody
    expect(challengeBody.challenge.c).toBeGreaterThan(0)
    expect(challengeBody.challenge.s).toBeGreaterThan(0)
    expect(challengeBody.challenge.d).toBeGreaterThan(0)
    expect(typeof challengeBody.token).toBe('string')
    expect(challengeBody.expires).toBeGreaterThan(Date.now())

    const solutions = solveCapChallenge(challengeBody.challenge, challengeBody.token)
    const redeemRes = await api.anon('POST', api.apiPath('/security/cap/redeem'), {
      token: challengeBody.token,
      solutions,
    })
    const redeemBody = redeemRes.body as { success?: boolean; token?: string; expires?: number }
    expect(redeemBody.success).toBe(true)
    expect(typeof redeemBody.token).toBe('string')
    expect(redeemBody.expires).toBeGreaterThan(Date.now())
  })

  it('cap redeem 错解 → FreeResponse success:false', async () => {
    const challengeRes = await api.anon('POST', api.apiPath('/security/cap/challenge'))
    const challengeBody = challengeRes.body as CapChallengeBody

    const redeemRes = await api.anon('POST', api.apiPath('/security/cap/redeem'), {
      token: challengeBody.token,
      solutions: challengeBody.challenge.c > 0 ? [999999] : [1],
    })
    const redeemBody = redeemRes.body as { success?: boolean; message?: string }
    expect(redeemBody.success).toBe(false)
  })

  it('sensitive check（无 security 身份）→ 40000（P1-5：探测腿容错跳过，无可用方式走受控 noVerifyMethodAvailable）', async () => {
    const res = await api.root('GET', api.apiPath('/security/sensitive/check?level=basic'))
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
    expect((bodyOf(res) as unknown as { _devMsg?: string })._devMsg).toBe(
      'business.auth.noVerifyMethodAvailable',
    )
  })

  it('sensitive check 枚举外 level/type → 40099（管道闸：修复前裸 query 直进 getOperationStrategy 解引用 undefined → 兜底 50000）', async () => {
    const bogusLevel = await api.root('GET', api.apiPath('/security/sensitive/check?level=bogus'))
    expect(bodyOf(bogusLevel).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)

    // 可选 type 给了值也要过枚举（缺省不传仍放行 —— 下一用例的 level=basic 无 type 即该形态）
    const bogusType = await api.root(
      'GET',
      api.apiPath('/security/sensitive/check?level=basic&type=bogus'),
    )
    expect(bodyOf(bogusType).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)
  })

  it('造 security email/phone 身份后 check → needsVerification + availableMethods(sms/email，password 已摘除) + 首选 sms', async () => {
    // 探测腿容错后单腿即可（email 一处）；phone 一并造出以覆盖 SMS 方式的列表
    const identityShared = app.get(SysUserIdentitySharedService)
    await identityShared.createIdentity(fixture!.userId, 'emailAddress', 'security', securityEmail)
    await identityShared.verifyIdentity(fixture!.userId, 'emailAddress', 'security')
    await identityShared.createIdentity(
      fixture!.userId,
      'phoneNumber',
      'security',
      `138${seed8.replaceAll('-', '').slice(0, 8)}`,
    )
    await identityShared.verifyIdentity(fixture!.userId, 'phoneNumber', 'security')

    const res = await api.root('GET', api.apiPath('/security/sensitive/check?level=basic'))
    expectOk(res, 'sensitive check')

    const data = bodyOf<{
      needsVerification: boolean
      availableMethods?: string[]
      preferredMethod?: string
    }>(res).data
    expect(data.needsVerification).toBe(true)
    // password 通道摘除（identity value 是 opaque record，无法明文比对）
    expect(data.availableMethods).not.toContain('password')
    expect(data.availableMethods).toContain('sms')
    expect(data.availableMethods).toContain('email')
    // C10-1：mfa 只在用户已绑定启用中 TOTP 时下发 —— 本用户未绑定，恒不列
    expect(data.availableMethods).not.toContain('mfa')
    expect(data.preferredMethod).toBe('sms')
  })

  it('sensitive verify：password 通道不可用 → 40000 verifyMethodNotAllowed（需带有效 challengeId）', async () => {
    // 先对受保护端点发起请求拿 challenge（email_status_toggle：策略 [email, mfa]）
    const denied = await api.root(
      'PUT',
      api.apiPath('/system/user/identity/status/emailAddress/security'),
      { status: false },
    )
    const challenge = bodyOf<null>(denied).meta as { challengeId: string }
    expect(challenge.challengeId).toMatch(/^sc_/)

    const res = await api.root('POST', api.apiPath('/security/sensitive/verify'), {
      level: 'account_critical',
      operationType: 'email_status_toggle',
      method: 'password',
      credential: fixture!.password,
      challengeId: challenge.challengeId,
    })
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
    expect((bodyOf(res) as unknown as { _devMsg?: string })._devMsg).toBe(
      'business.auth.verifyMethodNotAllowed',
    )

    const redis = app.get(AppTechRedisService).getClient()
    expect(await redis.exists(`sensitive_op:${fixture!.userId}:${api.deviceId}:basic`)).toBe(0)
    // 不可用方式不消费 challenge
    expect(await redis.exists(`SECURITY:SENSITIVE:CHALLENGE:${challenge.challengeId}`)).toBe(1)
  })

  it('sensitive verify email 错码 → 40000 且不发 ticket、不写授权键；challenge 保留可重试', async () => {
    await verifyCodeService.setVerifyCodeForAuthUserCache(
      fixture!.userId,
      securityEmail,
      456789,
      300,
      'identity:security',
    )

    const denied = await api.root(
      'PUT',
      api.apiPath('/system/user/identity/status/emailAddress/security'),
      { status: false },
    )
    const { challengeId } = bodyOf<null>(denied).meta as { challengeId: string }

    const res = await api.root('POST', api.apiPath('/security/sensitive/verify'), {
      level: 'account_critical',
      operationType: 'email_status_toggle',
      method: 'email',
      credential: '111222',
      challengeId,
    })
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    const redis = app.get(AppTechRedisService).getClient()
    expect(await redis.exists(`sensitive_op:${fixture!.userId}:${api.deviceId}:basic`)).toBe(0)
    expect(await redis.exists(`SECURITY:SENSITIVE:CHALLENGE:${challengeId}`)).toBe(1)
  })

  it('sensitive verify email 对码 → {ticket, expiresAt}（45s、Redis 只存 hash）→ 目标请求带 X-Sign-Ticket 成功；重放被拒', async () => {
    await verifyCodeService.setVerifyCodeForAuthUserCache(
      fixture!.userId,
      securityEmail,
      778899,
      300,
      'identity:security',
    )

    const denied = await api.root(
      'PUT',
      api.apiPath('/system/user/identity/status/emailAddress/security'),
      { status: false },
    )
    const { challengeId } = bodyOf<null>(denied).meta as { challengeId: string }

    const res = await api.root('POST', api.apiPath('/security/sensitive/verify'), {
      level: 'account_critical',
      operationType: 'email_status_toggle',
      method: 'email',
      credential: '778899',
      challengeId,
    })
    expectOk(res, 'sensitive verify')
    const issued = bodyOf<{ ticket: string; expiresAt: number }>(res).data
    expect(issued.ticket).toMatch(/^st_[0-9a-z]{1,12}_[\w-]{43}$/)
    expect(issued.expiresAt).toBeGreaterThan(Date.now())
    expect(Object.keys(bodyOf(res).data)).toEqual(['ticket', 'expiresAt'])

    const redis = app.get(AppTechRedisService).getClient()
    // 旧 15 分钟设备级授权不写；ticket hash 落库（TTL ≤ 45s）
    expect(await redis.exists(`sensitive_op:${fixture!.userId}:${api.deviceId}:basic`)).toBe(0)
    expect(await redis.exists(`SECURITY:SENSITIVE:TICKET:${issued.ticket}`)).toBe(0)
    expect(await redis.ttl(`SECURITY:SENSITIVE:TICKET:${issued.ticket}`)).toBeLessThanOrEqual(0)
    expect(await redis.keys('SECURITY:SENSITIVE:TICKET:*')).toContainEqual(
      expect.stringMatching(/^SECURITY:SENSITIVE:TICKET:[0-9a-f]{64}$/),
    )

    // check 恒 needsVerification=true（ticket 一次一证，不是设备级持久授权）
    const checkRes = await api.root('GET', api.apiPath('/security/sensitive/check?level=basic'))
    expectOk(checkRes, 'sensitive check after verify')
    const afterCheck = bodyOf<{ needsVerification: boolean }>(checkRes).data
    expect(afterCheck.needsVerification).toBe(true)

    // 目标请求带 ticket → 20000（不是旧式「无票重放原请求」）
    const targetPath = '/system/user/identity/status/emailAddress/security'
    const noTicketReplay = await api.root('PUT', api.apiPath(targetPath), { status: false })
    expect(bodyOf(noTicketReplay).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
    )

    const okRes = await api.root(
      'PUT',
      api.apiPath(targetPath),
      { status: false },
      { 'X-Sign-Ticket': issued.ticket },
    )
    expectOk(okRes, 'identity status with one-time ticket')

    const identityRows: Array<{ status: boolean }> = await api.pgDataSource.query(
      'SELECT status FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
      [fixture!.userId, 'emailAddress', 'security'],
    )
    expect(identityRows[0]?.status).toBe(false)

    // 恢复 security email 启用：email_status_toggle 的策略只支持 email/mfa（本用户未绑 TOTP）；
    // 关闭后若不恢复，后续用例的 40119 挑战会因「无可用验证方式」落到 40000。
    await api.pgDataSource.query(
      `UPDATE sys_user_identity SET status = true
        WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'security'`,
      [fixture!.userId],
    )

    // 同一 ticket 重放 → 40119 meta.reason=ticket_replayed
    const replay = await api.root(
      'PUT',
      api.apiPath(targetPath),
      { status: false },
      { 'X-Sign-Ticket': issued.ticket },
    )
    const replayBody = bodyOf<null>(replay)
    expect(replayBody.code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
    )
    expect((replayBody.meta as { reason?: string }).reason).toBe('ticket_replayed')
    expect((replayBody.meta as { challengeId?: string }).challengeId).toMatch(/^sc_/)
  })

  it('sensitive verify 参数面：basic 策略不含 mfa 且用户未绑定 ⇒ 40000 verifyMethodNotAllowed', async () => {
    // 拿一个 identity_manage challenge（策略含 mfa，但本用户未绑定 TOTP → 不可用）
    const denied = await api.root(
      'DELETE',
      api.apiPath('/system/user/identity/unbind/emailAddress/security'),
    )
    const { challengeId } = bodyOf<null>(denied).meta as { challengeId: string }
    const res = await api.root('POST', api.apiPath('/security/sensitive/verify'), {
      level: 'account_critical',
      operationType: 'identity_manage',
      method: 'mfa',
      credential: '000000',
      challengeId,
    })
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
    expect((bodyOf(res) as unknown as { _devMsg?: string })._devMsg).toBe(
      'business.auth.verifyMethodNotAllowed',
    )
  })

  it('ticket 绑定本次操作：同 level 的 A 操作 ticket 不能用于 B 操作（binding mismatch → 已焚）；L1：缺 challengeId → 40000', async () => {
    // 为 email_status_toggle 签发票
    await verifyCodeService.setVerifyCodeForAuthUserCache(
      fixture!.userId,
      securityEmail,
      667788,
      300,
      'identity:security',
    )
    const denied = await api.root(
      'PUT',
      api.apiPath('/system/user/identity/status/emailAddress/security'),
      { status: true },
    )
    const { challengeId } = bodyOf<null>(denied).meta as { challengeId: string }
    const verifyRes = await api.root('POST', api.apiPath('/security/sensitive/verify'), {
      level: 'account_critical',
      operationType: 'email_status_toggle',
      method: 'email',
      credential: '667788',
      challengeId,
    })
    expectOk(verifyRes, 'sensitive verify for binding test')
    const { ticket } = bodyOf<{ ticket: string }>(verifyRes).data

    // ① A ticket 打 B 操作（同 account_critical，但 action/resource/operationType 不同）→ 40119 + binding mismatch
    const mismatch = await api.root(
      'DELETE',
      api.apiPath('/system/user/identity/unbind/phoneNumber/security'),
      undefined,
      { 'X-Sign-Ticket': ticket },
    )
    const mismatchBody = bodyOf<null>(mismatch)
    expect(mismatchBody.code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
    )
    expect((mismatchBody.meta as { reason?: string }).reason).toBe('ticket_binding_mismatch')

    // ② 被 mismatch 消费过的票再打原操作 → ticket_replayed（消费即焚，不可复用）
    const replay = await api.root(
      'PUT',
      api.apiPath('/system/user/identity/status/emailAddress/security'),
      { status: true },
      { 'X-Sign-Ticket': ticket },
    )
    expect(bodyOf(replay).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
    )
    expect((bodyOf<null>(replay).meta as { reason?: string }).reason).toBe('ticket_replayed')

    // ③ verify 缺 challengeId → 40099（DTO 必填；旧无 challenge 的 verify 调用不再可用）
    const missingChallenge = await api.root('POST', api.apiPath('/security/sensitive/verify'), {
      level: 'account_critical',
      operationType: 'email_status_toggle',
      method: 'email',
      credential: '667788',
    })
    expect(bodyOf(missingChallenge).code).toBe(
      WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
    )
  })
})

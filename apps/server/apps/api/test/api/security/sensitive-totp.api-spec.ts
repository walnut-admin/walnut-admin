import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { AppTechRedisService } from '@walnut-server/cache'
import { SysUserIdentitySharedService } from '@walnut-server/identity'
import { SecuritySensitiveService } from '@walnut-server/security'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { generate } from 'otplib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { performHttpOpaqueLogin, registerRootUserFixture } from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * C10-1（D8）：敏感操作 TOTP 全链（真实 HTTP）。
 *
 * 钉住的旅程（每一步都是真实协议，不 mock）：
 *
 * ```
 * 绑定 TOTP（generate → otplib 现算码 → bind）
 *   → DELETE /system/user/identity/unbind/emailAddress/security
 *       未授权 ⇒ 40119，meta.availableMethods 含 mfa（level/operationType 描述符齐全）
 *   → POST /security/sensitive/verify { method: 'mfa', credential: 错码 }
 *       40000 verificationFailed（不写授权键）→ 可重试
 *   → POST /security/sensitive/verify { method: 'mfa', credential: 对码 }
 *       20000 true → sensitive_op:<userId>:<deviceId>:account_critical 落 Redis
 *   → 重放原 DELETE ⇒ 20000（业务腿真实执行：security 身份行被删）
 * ```
 *
 * 备用码同口径：脏格式（小写 / 空格分段）经服务端归一化后可用，命中即消费（二次
 * 同码 40000、`backup_codes_ciphertext` 列表递减）—— 与登录链
 * `POST /system/user/mfa/totp/verify` 共用同一份校验核心（C10-1 禁止第二份 TOTP 逻辑）。
 *
 * 40119 下发面说明（策略随 D8 调整）：`identity_manage` 覆盖从 [email, sms] 补上
 * [mfa]（原覆盖省略 mfa 只因当时校验未实现），sms/email 保持原逻辑并存；顺序沿用
 * sms → email → mfa，`preferredMethod` 仍取首项（本用例 = email）。
 */

interface ChallengeMeta {
  needsVerification: boolean
  availableMethods: string[]
  preferredMethod: string
  level: string
  operationType: string
}

type ApiResponse = Awaited<ReturnType<WalnutApiClient['root']>>

describe('C10-1：敏感操作 TOTP 全链（绑定 → 40119 → verify 错/对 → 放行；备用码消费）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  let fixture: WalnutRootUserFixture | null = null
  let identityShared: SysUserIdentitySharedService

  let totpSecret = ''
  let backupCodes: string[] = []

  const securityEmail = `sens-totp-${seed8}@walnut.local`
  const securityPhone = `138${seed8.replaceAll('-', '').slice(0, 8)}`

  function sensitiveKey(): string {
    return `sensitive_op:${fixture!.userId}:${api.deviceId}:account_critical`
  }

  async function activeGrant(): Promise<boolean> {
    const redis = app.get(AppTechRedisService).getClient()
    return (await redis.exists(sensitiveKey())) === 1
  }

  async function revokeGrant(): Promise<void> {
    await app
      .get(SecuritySensitiveService)
      .revokePermission(fixture!.userId, api.deviceId, 'account_critical')
  }

  /** 生成一枚当前有效的 TOTP（与服务端 otplib 同库同版本） */
  async function currentTotp(): Promise<string> {
    return generate({ strategy: 'totp', secret: totpSecret })
  }

  /** 保证「错码」必定错：当前正确码 +1（回绕） */
  async function wrongTotp(): Promise<string> {
    const token = await currentTotp()
    return String((Number(token) + 1) % 1_000_000).padStart(6, '0')
  }

  async function createSecurityIdentity(
    type: 'emailAddress' | 'phoneNumber',
    identifier: string,
  ): Promise<void> {
    await identityShared.createIdentity(fixture!.userId, type, 'security', identifier)
    await identityShared.verifyIdentity(fixture!.userId, type, 'security')
  }

  async function unbindSecurityEmail(): Promise<ApiResponse> {
    return api.root('DELETE', api.apiPath('/system/user/identity/unbind/emailAddress/security'))
  }

  async function unbindSecurityPhone(): Promise<ApiResponse> {
    return api.root('DELETE', api.apiPath('/system/user/identity/unbind/phoneNumber/security'))
  }

  async function verifySensitive(credential: string): Promise<ApiResponse> {
    return api.root('POST', api.apiPath('/security/sensitive/verify'), {
      level: 'account_critical',
      operationType: 'identity_manage',
      method: 'mfa',
      credential,
    })
  }

  async function securityIdentityRows(type: 'emailAddress' | 'phoneNumber'): Promise<number> {
    const rows: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
      [fixture!.userId, type, 'security'],
    )
    return rows[0]?.c ?? 0
  }

  async function remainingBackupCodes(): Promise<number> {
    const rows: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT cardinality(backup_codes_ciphertext)::int AS c FROM sys_user_mfa WHERE user_id = $1 AND type = $2',
      [fixture!.userId, 'totp'],
    )
    return rows[0]?.c ?? 0
  }

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    identityShared = app.get(SysUserIdentitySharedService)

    fixture = await registerRootUserFixture(app, api.pgDataSource, `sens-totp-${seed8}`)

    const tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)
  })

  afterAll(async () => {
    if (api !== undefined && fixture !== null) {
      await app.get(AppTechRedisService).getClient().del(sensitiveKey())
      await api.pgDataSource.query('DELETE FROM sys_user_mfa WHERE user_id = $1', [fixture.userId])
      await api.pgDataSource.query('DELETE FROM sys_user_identity WHERE user_id = $1', [
        fixture.userId,
      ])
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await api.pgDataSource.query('DELETE FROM sys_role WHERE id = $1', [fixture.roleId])
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
      await api.cleanupWalnutCacheKeys(seed8, api.deviceId, fixture.userId)
    }
    await app.close()
  })

  it('绑定 TOTP：generate 拿真 secret → otplib 现算码 → bind 返回 10 枚备用码', async () => {
    const gen = await api.root('POST', api.apiPath('/system/user/mfa/totp/generate'))
    expectOk(gen, 'totp generate')

    const generated = bodyOf<{ secret: string; totpId: string }>(gen).data
    totpSecret = generated.secret
    expect(totpSecret).toMatch(/^[A-Z2-7]+$/i)

    const bind = await api.root('POST', api.apiPath('/system/user/mfa/totp/bind'), {
      name: 'sens-totp-spec',
      code: await currentTotp(),
      tempTotpId: generated.totpId,
    })
    expectOk(bind, 'totp bind')

    backupCodes = bodyOf<{ backupCodes: string[] }>(bind).data.backupCodes
    expect(backupCodes).toHaveLength(10)
  })

  it('发起敏感操作（未授权）→ 40119：挑战描述符带 mfa（email 仍在，preferred 仍 email）', async () => {
    await createSecurityIdentity('emailAddress', securityEmail)

    const denied = await unbindSecurityEmail()
    const body = bodyOf<null>(denied)
    expect(body.code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
    )

    const challenge = body.meta as unknown as ChallengeMeta
    expect(challenge.needsVerification).toBe(true)
    expect(challenge.level).toBe('account_critical')
    expect(challenge.operationType).toBe('identity_manage')
    // C10-1：已绑定 TOTP ⇒ mfa 进入可用方式；sms/email 原逻辑并存
    expect(challenge.availableMethods).toContain('email')
    expect(challenge.availableMethods).toContain('mfa')
    // 顺序语义：mfa 追加在 sms/email 之后，首选方式对既有用户不变
    expect(challenge.availableMethods.indexOf('mfa')).toBeGreaterThan(
      challenge.availableMethods.indexOf('email'),
    )
    expect(challenge.preferredMethod).toBe('email')

    // 未授权 ⇒ 没有授权键
    expect(await activeGrant()).toBe(false)
  })

  it('P2-1：邮箱开关（EMAIL_STATUS_TOGGLE）→ 40119 的 availableMethods 含 mfa、不含 sms', async () => {
    // 该端点守卫挂的是 EMAIL_STATUS_TOGGLE（与 identity_manage 不同的 operation 覆盖）：
    // 策略 [email, mfa]。用户已有 security email + 启用中 TOTP ⇒ 两种方式都应下发。
    const denied = await api.root(
      'PUT',
      api.apiPath('/system/user/identity/status/emailAddress/security'),
      { status: false },
    )
    const body = bodyOf<null>(denied)

    expect(body.code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
    )

    const challenge = body.meta as unknown as ChallengeMeta
    expect(challenge.needsVerification).toBe(true)
    expect(challenge.level).toBe('account_critical')
    expect(challenge.operationType).toBe('email_status_toggle')
    expect(challenge.availableMethods).toContain('email')
    expect(challenge.availableMethods).toContain('mfa')
    // 策略覆盖只放行 email + mfa：sms 不在 EMAIL_STATUS_TOGGLE 的 supportedMethods 里
    expect(challenge.availableMethods).not.toContain('sms')

    // 未授权 ⇒ 没有授权键；守卫在业务腿前拦下，邮箱状态未变
    expect(await activeGrant()).toBe(false)
    expect(await securityIdentityRows('emailAddress')).toBe(1)
  })

  it('verify 错码 → 40000 verificationFailed、不授权（可重试）', async () => {
    const wrong = await wrongTotp()
    const res = await verifySensitive(wrong)
    const body = bodyOf<null>(res)

    expect(body.code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
    expect((body as unknown as { _devMsg?: string })._devMsg).toBe(
      'business.auth.verificationFailed',
    )
    expect(await activeGrant()).toBe(false)

    // 业务腿没有执行：身份行还在
    expect(await securityIdentityRows('emailAddress')).toBe(1)
  })

  it('verify 对码 → true + account_critical 授权键落 Redis', async () => {
    const res = await verifySensitive(await currentTotp())
    expectOk(res, 'sensitive verify with totp')
    expect(bodyOf<boolean>(res).data).toBe(true)

    expect(await activeGrant()).toBe(true)
  })

  it('重放原 DELETE → 20000（敏感操作放行，业务腿真实执行）', async () => {
    const res = await unbindSecurityEmail()
    expectOk(res, 'unbind security email with grant')

    expect(await securityIdentityRows('emailAddress')).toBe(0)
  })

  it('备用码脏格式（小写 / 空格分段）→ 归一化后通过；命中即消费（列表递减、二次同码 40000）', async () => {
    // 换一个可解绑对象，并清掉上一段的授权（否则守卫直接放行，走不到 verify）
    await createSecurityIdentity('phoneNumber', securityPhone)
    await revokeGrant()

    const denied = await unbindSecurityPhone()
    expect(bodyOf(denied).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
    )

    const usedCode = backupCodes[0]!
    // 归一化语义与登录链同源：大小写 / 分隔符都不敏感
    const dirtyCode = usedCode.replaceAll('-', ' ').toLowerCase()

    const verifyRes = await verifySensitive(dirtyCode)
    expectOk(verifyRes, 'sensitive verify with backup code')
    expect(bodyOf<boolean>(verifyRes).data).toBe(true)

    const replay = await unbindSecurityPhone()
    expectOk(replay, 'unbind security phone with backup-code grant')
    expect(await securityIdentityRows('phoneNumber')).toBe(0)
    expect(await remainingBackupCodes()).toBe(9)

    // 一次性：同一枚备用码再次提交 ⇒ 40000，不授权
    await revokeGrant()
    const reuse = await verifySensitive(usedCode)
    expect(bodyOf(reuse).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
    expect((bodyOf(reuse) as unknown as { _devMsg?: string })._devMsg).toBe(
      'business.auth.verificationFailed',
    )
    expect(await activeGrant()).toBe(false)
  })

  it('TOTP-only 用户（安全身份已解绑）check level=financial → 仅 mfa（不因缺 sms 而 noVerifyMethodAvailable）', async () => {
    const res = await api.root('GET', api.apiPath('/security/sensitive/check?level=financial'))
    expectOk(res, 'sensitive check financial totp-only')

    const data = bodyOf<{
      needsVerification: boolean
      availableMethods?: string[]
      preferredMethod?: string
    }>(res).data
    expect(data.needsVerification).toBe(true)
    expect(data.availableMethods).toEqual(['mfa'])
    expect(data.preferredMethod).toBe('mfa')
  })

  it('P2-2：TOTP 停用（status=false，如备用码耗尽）⇒ 40119 不含 mfa；直接提交 mfa 40000 且不授权', async () => {
    // 安全核心判据：停用的 TOTP 不得被 40119 当作可用方式，也不能被 verify 接受。
    // 重建一个 security email（策略里 email 仍可用），再模拟「备用码耗尽停用 totp 行」。
    await revokeGrant()
    await createSecurityIdentity('emailAddress', `sens-totp-off-${seed8}@walnut.local`)
    await api.pgDataSource.query(
      `UPDATE sys_user_mfa SET status = false WHERE user_id = $1 AND type = 'totp'`,
      [fixture!.userId],
    )

    // 1) 40119 挑战面：availableMethods 只剩 email（mfa 不因 status=false 的行下发）
    const denied = await api.root(
      'PUT',
      api.apiPath('/system/user/identity/status/emailAddress/security'),
      { status: false },
    )
    const deniedBody = bodyOf<null>(denied)

    expect(deniedBody.code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
    )

    const challenge = deniedBody.meta as unknown as ChallengeMeta
    expect(challenge.operationType).toBe('email_status_toggle')
    expect(challenge.availableMethods).toEqual(['email'])
    expect(challenge.availableMethods).not.toContain('mfa')
    expect(challenge.preferredMethod).toBe('email')

    // 2) 直接提交 mfa（即使 credential 是当前有效 TOTP）⇒ 40000，且不写授权键
    const direct = await api.root('POST', api.apiPath('/security/sensitive/verify'), {
      level: 'account_critical',
      operationType: 'email_status_toggle',
      method: 'mfa',
      credential: await currentTotp(),
    })
    const directBody = bodyOf<null>(direct)

    expect(directBody.code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
    expect((directBody as unknown as { _devMsg?: string })._devMsg).toBe(
      'business.auth.verifyMethodNotAllowed',
    )
    expect(await activeGrant()).toBe(false)
  })
})

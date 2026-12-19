import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { Logger } from '@nestjs/common'
import { AuthAuditService, WalnutAdminAuthAuditEvent } from '@walnut-server/auth'
import { AppTechRedisService } from '@walnut-server/cache'
import { SysUserMfaTotpService } from '@walnut-server/identity'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { generate } from 'otplib'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient, walnutCacheKey } from '../../helpers/api-client'
import {
  cleanupRootUserFixture,
  obtainOpaqueReauthTicket,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../../helpers/auth-login'
import { clearThrottlerState, createApiApp } from '../../helpers/create-api-app'

/**
 * W-11（TOTP 时间步防重放）+ AU-09（备用码重新生成）真实 HTTP + PG + Redis 全链。
 *
 * 判据：
 * - 同一用户/因子的 TOTP 时间步严格递增（保留 ±30s 容差；同时间步重放 40000）；
 * - Redis 故障（由服务单测覆盖）fail-closed；并发 TOTP 认领仅单胜者；
 * - 备用码重生成必须同时携带 MFA_ENROLL 再认证票据 + 现有因子证明（TOTP / 未用备用码）；
 * - 缺失 / 无效 / 过期票据 40103；错因子 40000 且不烧票；旧备用码立即全部失效；
 * - 响应 `Cache-Control: no-store`，仅返回一次新码；审计事件、日志不含 secret / 验证码 / 备用码 / 票据原文。
 */

const REGENERATE_PATH = '/system/user/mfa/totp/backup-codes/regenerate'
const VERIFY_PATH = '/system/user/mfa/totp/verify'

describe('TOTP 防重放与备用码重新生成（真实 PG + Redis）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  let fixture: WalnutRootUserFixture | null = null
  let secret = ''
  let initialBackupCodes: string[] = []
  let initialBindCode = ''
  let reusableTicket = ''

  function wrongTotp(token: string): string {
    return String((Number(token) + 1) % 1_000_000).padStart(6, '0')
  }

  async function freshTicket(): Promise<string> {
    if (fixture === null) throw new Error('fixture 未初始化')
    return obtainOpaqueReauthTicket(api, app, fixture)
  }

  async function currentTotp(epochOffsetSeconds = 0): Promise<string> {
    const epoch = Math.floor(Date.now() / 1000) + epochOffsetSeconds
    return generate({ strategy: 'totp', secret, epoch })
  }

  /**
   * 等到当前 30s 时间步还剩至少 minRemainingSeconds，再返回该步起点；
   * 避免 W-11 的 past/current/future 断言跨步导致时间依赖抖动。
   */
  async function freshStepBase(minRemainingSeconds = 10): Promise<number> {
    const now = Date.now()
    const elapsedInStep = now % 30_000
    const remaining = 30_000 - elapsedInStep
    if (remaining < minRemainingSeconds * 1000) {
      await new Promise((resolve) => setTimeout(resolve, remaining + 50))
    }
    return Math.floor(Date.now() / 1000 / 30) * 30
  }

  async function clearReplayGuard(): Promise<void> {
    if (fixture === null) return
    await api.cleanupWalnutCacheKeys(`AUTH:MFA:TOTP_STEP:${fixture.userId}`)
  }

  async function remainingBackupCodes(): Promise<number> {
    const rows: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT cardinality(backup_codes_ciphertext)::int AS c FROM sys_user_mfa WHERE user_id = $1 AND type = $2',
      [fixture!.userId, 'totp'],
    )
    return rows[0]?.c ?? 0
  }

  async function backupCodeCiphertextSnapshot(): Promise<string[]> {
    const rows: Array<{ backup_codes_ciphertext: string[] }> = await api.pgDataSource.query(
      'SELECT backup_codes_ciphertext FROM sys_user_mfa WHERE user_id = $1 AND type = $2',
      [fixture!.userId, 'totp'],
    )
    return rows[0]?.backup_codes_ciphertext ?? []
  }

  async function deleteReauthTickets(): Promise<void> {
    const redis = app.get(AppTechRedisService).getClient()
    const keys: string[] = []
    for await (const batch of redis.scanIterator({
      MATCH: walnutCacheKey(`AUTH:REAUTH_TICKET:${fixture!.userId}:*`),
      COUNT: 200,
    })) {
      keys.push(...batch)
    }
    if (keys.length > 0) await redis.del(keys)
  }

  function auditRegenerateCount(): number {
    return (
      app.get(AuthAuditService).getMetricsSnapshot().byType[
        WalnutAdminAuthAuditEvent.MFA_BACKUP_CODES_REGENERATE
      ] ?? 0
    )
  }

  function updateAccessToken(res: { body: unknown }): void {
    const body = res.body as { data?: { accessToken?: string } } | null
    const token = body?.data?.accessToken
    const auth = api.getAuth()
    if (typeof token === 'string' && token !== '' && auth !== null) {
      api.setAuth({ ...auth, accessToken: token })
    }
  }

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    fixture = await registerRootUserFixture(app, api.pgDataSource, `mfa-bc-${seed8}`)

    const tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)

    const ticket = await freshTicket()
    const generated = await api.root('POST', api.apiPath('/system/user/mfa/totp/generate'), {
      reauthToken: ticket,
    })
    expectOk(generated, 'totp generate for backup-code spec')
    const generatedData = bodyOf<{ secret: string; totpId: string }>(generated).data
    secret = generatedData.secret

    const bindCode = await generate({ strategy: 'totp', secret })
    const bind = await api.root('POST', api.apiPath('/system/user/mfa/totp/bind'), {
      name: 'backup-codes-spec',
      code: bindCode,
      tempTotpId: generatedData.totpId,
      reauthToken: ticket,
    })
    initialBindCode = bindCode
    expectOk(bind, 'totp bind for backup-code spec')
    initialBackupCodes = bodyOf<{ backupCodes: string[] }>(bind).data.backupCodes
    expect(initialBackupCodes).toHaveLength(10)
  })

  beforeEach(async () => {
    // 共享 Redis 限流键（本 run 前缀的 :THROTTLE:*）跨用例累积：本文件多次走 reauth / 动态
    // 4 次/60s 的 regenerate 端点，按既有 spec 习俗逐用例恢复 spec 级隔离。
    await clearThrottlerState(app)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    if (api !== undefined && fixture !== null) {
      await api.pgDataSource.query('DELETE FROM sys_user_mfa WHERE user_id = $1', [fixture.userId])
      await api.pgDataSource.query('DELETE FROM sys_user_identity WHERE user_id = $1', [
        fixture.userId,
      ])
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await cleanupRootUserFixture(api.pgDataSource, fixture)
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
      await api.cleanupWalnutCacheKeys(seed8, api.deviceId, fixture.userId)
    }
    await app.close()
  })

  it('bind 用过的 TOTP 码不能重放为登录 verify（绑定即认领时间步）', async () => {
    const res = await api.root('POST', api.apiPath(VERIFY_PATH), {
      code: initialBindCode,
      trusted: false,
    })
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
  })

  it('已绑定后重入 generate 仍 40001（旧 secret / 二维码永不重显）', async () => {
    const res = await api.root('POST', api.apiPath('/system/user/mfa/totp/generate'), {
      reauthToken: await freshTicket(),
    })

    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_EXISTS)
    expect(JSON.stringify(res.body)).not.toContain(secret)
  })

  it('接受 ±30s 容差（过去/当前/未来步），同一时间步重放一律 40000', async () => {
    await clearReplayGuard()
    // 等进入新时间步且有足够余量（>=10s）再取 base，避免跨步后 past 码落到容差外
    const base = await freshStepBase(10)

    const past = await generate({ strategy: 'totp', secret, epoch: base - 30 })
    expectOk(
      await api.root('POST', api.apiPath(VERIFY_PATH), { code: past, trusted: false }),
      'past-step totp accepted within tolerance',
    )
    expect(
      bodyOf(await api.root('POST', api.apiPath(VERIFY_PATH), { code: past, trusted: false })).code,
    ).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    const current = await generate({ strategy: 'totp', secret, epoch: base })
    const currentRes = await api.root('POST', api.apiPath(VERIFY_PATH), {
      code: current,
      trusted: false,
    })
    expectOk(currentRes, 'current-step totp accepted')
    updateAccessToken(currentRes)
    expect(
      bodyOf(await api.root('POST', api.apiPath(VERIFY_PATH), { code: current, trusted: false }))
        .code,
    ).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    const future = await generate({ strategy: 'totp', secret, epoch: base + 30 })
    expectOk(
      await api.root('POST', api.apiPath(VERIFY_PATH), { code: future, trusted: false }),
      'future-step totp accepted within tolerance',
    )
    expect(
      bodyOf(await api.root('POST', api.apiPath(VERIFY_PATH), { code: future, trusted: false }))
        .code,
    ).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
  })

  it('并发：同一时间步两个验证并发提交，只有单胜者', async () => {
    await clearReplayGuard()
    const code = await currentTotp()
    const totpService = app.get(SysUserMfaTotpService)

    const results = await Promise.allSettled([
      totpService.verifyTotpOrBackupCode(fixture!.userId, code, undefined),
      totpService.verifyTotpOrBackupCode(fixture!.userId, code, undefined),
    ])

    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((item) => item.status === 'rejected')).toHaveLength(1)
  })

  it('重新生成：缺失 / 无效 / 过期再认证票据 → 40103，旧备用码不变', async () => {
    await clearReplayGuard()
    const snapshot = await backupCodeCiphertextSnapshot()

    const missing = await api.root('POST', api.apiPath(REGENERATE_PATH), {
      code: await currentTotp(),
    })
    expect(bodyOf(missing).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )

    // Round7：每次敏感调用现在含「40119 首腿 + 带 ticket 重放」两次 HTTP，各占一次
    // 同 IP 限流配额；分步清计数，避免前一子用例吃掉后一子用例的预算（限流本身另测）。
    await clearThrottlerState(app)
    const invalid = await api.root('POST', api.apiPath(REGENERATE_PATH), {
      reauthToken: 'not-a-real-ticket',
      code: await currentTotp(),
    })
    expect(bodyOf(invalid).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )

    // 真实票据签发后清掉 Redis 键 = 过期 / 不可用
    const expiredTicket = await freshTicket()
    await deleteReauthTickets()
    await clearThrottlerState(app)
    const expired = await api.root('POST', api.apiPath(REGENERATE_PATH), {
      reauthToken: expiredTicket,
      code: await currentTotp(),
    })
    expect(bodyOf(expired).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )

    expect(await remainingBackupCodes()).toBe(10)
    expect(await backupCodeCiphertextSnapshot()).toEqual(snapshot)
  })

  it('重新生成限流：同 IP 60s 内第 5 次请求 → 42900（批量生成码被限频）', async () => {
    const code = await currentTotp()

    // 每次敏感调用 = 40119 首腿 + 带 ticket 重放（2 次 HTTP，均消耗同 IP 配额）。
    // 2 次完整尝试 = 4 次请求；第 5 次请求（下一轮首腿）即 42900。
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const res = await api.root('POST', api.apiPath(REGENERATE_PATH), { code })
      expect(bodyOf(res).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
      )
    }

    const throttled = await api.root('POST', api.apiPath(REGENERATE_PATH), { code })
    expect(bodyOf(throttled).code).toBe(WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS)
  })

  it('重新生成：错误 TOTP / 错误备用码 → 40000，且不消费再认证票据', async () => {
    await clearReplayGuard()
    const snapshot = await backupCodeCiphertextSnapshot()
    reusableTicket = await freshTicket()
    const wrongCode = wrongTotp(await currentTotp())

    const wrongTotpRes = await api.root('POST', api.apiPath(REGENERATE_PATH), {
      reauthToken: reusableTicket,
      code: wrongCode,
    })
    expect(bodyOf(wrongTotpRes).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    const wrongBackupRes = await api.root('POST', api.apiPath(REGENERATE_PATH), {
      reauthToken: reusableTicket,
      code: 'AAAA-BBBB-CCCC',
    })
    expect(bodyOf(wrongBackupRes).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    expect(await remainingBackupCodes()).toBe(10)
    expect(await backupCodeCiphertextSnapshot()).toEqual(snapshot)
  })

  it('重新生成成功（复用错因子那枚票据）：no-store、一次性新码、旧码全失效、审计 / 日志无敏感值', async () => {
    await clearReplayGuard()
    const auditBefore = auditRegenerateCount()
    const logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    const debugSpy = vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const auditSpy = vi.spyOn(AuthAuditService.prototype, 'emit')
    const proofCode = await currentTotp()

    let newCodes: string[] = []
    try {
      const res = await api.root('POST', api.apiPath(REGENERATE_PATH), {
        reauthToken: reusableTicket,
        code: proofCode,
      })
      expectOk(res, 'regenerate backup codes')
      expect(String(res.headers['cache-control'] ?? '')).toContain('no-store')
      newCodes = bodyOf<{ backupCodes: string[] }>(res).data.backupCodes
    } finally {
      logSpy.mockRestore()
      debugSpy.mockRestore()
      warnSpy.mockRestore()
      errorSpy.mockRestore()
    }

    expect(newCodes).toHaveLength(10)
    expect(new Set(newCodes).size).toBe(10)
    expect(newCodes.some((code) => initialBackupCodes.includes(code))).toBe(false)
    expect(await remainingBackupCodes()).toBe(10)
    expect(auditRegenerateCount()).toBe(auditBefore + 1)

    // 审计 / 日志不得出现 secret / 验证码 / 票据 / 旧新备用码
    expect(auditSpy).toHaveBeenCalled()
    expect(JSON.stringify(auditSpy.mock.calls)).toContain('mfa_backup_codes_regenerate')
    const logged = JSON.stringify([
      logSpy.mock.calls,
      debugSpy.mock.calls,
      warnSpy.mock.calls,
      errorSpy.mock.calls,
      auditSpy.mock.calls,
    ])
    expect(logged).not.toContain(secret)
    expect(logged).not.toContain(proofCode)
    expect(logged).not.toContain(reusableTicket)
    for (const code of [...initialBackupCodes, ...newCodes]) {
      expect(logged).not.toContain(code)
    }
    auditSpy.mockRestore()

    // 旧备用码整组立即失效（全部 40000）
    for (const oldCode of initialBackupCodes) {
      const oldRes = await api.root('POST', api.apiPath(VERIFY_PATH), {
        code: oldCode,
        trusted: false,
      })
      expect(bodyOf(oldRes).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
    }

    // 新备用码可用且一次性（列表递减）
    const verifyRes = await api.root('POST', api.apiPath(VERIFY_PATH), {
      code: newCodes[0],
      trusted: false,
    })
    expectOk(verifyRes, 'new backup code verify')
    updateAccessToken(verifyRes)
    expect(await remainingBackupCodes()).toBe(9)

    // 再认证票据已消费：同票再次提交 → 40103
    const replayTicket = await api.root('POST', api.apiPath(REGENERATE_PATH), {
      reauthToken: reusableTicket,
      code: await currentTotp(),
    })
    expect(bodyOf(replayTicket).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
    )
    expect(await remainingBackupCodes()).toBe(9)
  })

  it('重新生成：可用未用过的备用码作因子证明（旧码随后整组失效）', async () => {
    const auditBefore = auditRegenerateCount()
    // 先用 TOTP 拿一组新码，再用该组的一枚备用码做下一次证明
    await clearReplayGuard()
    const ticket1 = await freshTicket()
    const first = await api.root('POST', api.apiPath(REGENERATE_PATH), {
      reauthToken: ticket1,
      code: await currentTotp(),
    })
    expectOk(first, 'regenerate for backup-code proof setup')
    const codes1 = bodyOf<{ backupCodes: string[] }>(first).data.backupCodes
    expect(await remainingBackupCodes()).toBe(10)

    const ticket2 = await freshTicket()
    const second = await api.root('POST', api.apiPath(REGENERATE_PATH), {
      reauthToken: ticket2,
      code: codes1[1],
    })
    expectOk(second, 'regenerate with backup-code factor proof')
    const codes2 = bodyOf<{ backupCodes: string[] }>(second).data.backupCodes
    expect(codes2).toHaveLength(10)
    expect(codes2.some((code) => codes1.includes(code))).toBe(false)
    expect(await remainingBackupCodes()).toBe(10)
    expect(auditRegenerateCount()).toBe(auditBefore + 2)

    // codes1 其余未用码也随替换失效
    const stale = await api.root('POST', api.apiPath(VERIFY_PATH), {
      code: codes1[2],
      trusted: false,
    })
    expect(bodyOf(stale).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
  })

  it('重新生成并发：两枚有效票据 + 同一 TOTP 时间步 → 恰一个 20000 成功', async () => {
    await clearReplayGuard()
    const ticketA = await freshTicket()
    const ticketB = await freshTicket()
    const code = await currentTotp()
    const auditBefore = auditRegenerateCount()

    const [resA, resB] = await Promise.all([
      api.root('POST', api.apiPath(REGENERATE_PATH), { reauthToken: ticketA, code }),
      api.root('POST', api.apiPath(REGENERATE_PATH), { reauthToken: ticketB, code }),
    ])

    const codes = [bodyOf(resA).code, bodyOf(resB).code].sort((a, b) => a - b)
    expect(codes).toEqual([
      WalnutAdminConstAppResponseCode.SUCCESS,
      WalnutAdminConstAppResponseCode.BAD_REQUEST,
    ])
    expect(auditRegenerateCount()).toBe(auditBefore + 1)
    expect(await remainingBackupCodes()).toBe(10)
  })

  it('备用码 + trusted=true：忽略 trusted，绝不创建受信任设备', async () => {
    await clearReplayGuard()
    await api.pgDataSource.query(
      `UPDATE sys_user_device
          SET trusted = false, trusted_expired_at = NULL
        WHERE user_id = $1 AND device_id = $2`,
      [fixture!.userId, api.deviceId],
    )

    const ticket = await freshTicket()
    const regen = await api.root('POST', api.apiPath(REGENERATE_PATH), {
      reauthToken: ticket,
      code: await currentTotp(),
    })
    expectOk(regen, 'regenerate for backup trusted gating')
    const code = bodyOf<{ backupCodes: string[] }>(regen).data.backupCodes[0]!
    expect(await remainingBackupCodes()).toBe(10)

    const verify = await api.root('POST', api.apiPath(VERIFY_PATH), {
      code,
      trusted: true,
    })
    expectOk(verify, 'backup code verify with trusted=true still succeeds')
    updateAccessToken(verify)
    expect(await remainingBackupCodes()).toBe(9)

    const rows = await api.pgDataSource.query<
      Array<{ trusted: boolean; trusted_expired_at: Date | null }>
    >(
      `SELECT trusted, trusted_expired_at
         FROM sys_user_device
        WHERE user_id = $1 AND device_id = $2`,
      [fixture!.userId, api.deviceId],
    )
    expect(rows).toEqual([{ trusted: false, trusted_expired_at: null }])
  })
})

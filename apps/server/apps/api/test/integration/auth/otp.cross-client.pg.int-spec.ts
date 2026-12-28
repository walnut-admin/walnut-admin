import type { NestExpressApplication } from '@nestjs/platform-express'
import { randomUUID } from 'node:crypto'
import { OtpService } from '@walnut-server/auth'
import { ClientType } from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { overrideAppSettings } from '../../api/helpers/app-settings'
import { createIntegrationApp, getWalnutPgAdminDataSource } from '../helpers/create-integration-app'

/**
 * 公共自助 OTP 并发首登串行化（真实 PG + Redis）。
 *
 * 判据（计划 §3.3 / §10.2 #12）：
 * - 同一 canonical 标识的 N 个并发首登只建 **1 个 user + 1 条 identity**；
 * - 不出现 23505 / `current transaction is aborted` 的 500；
 * - 输家在新事务重试后命中已提交的 identity（advisory lock + ON CONFLICT + 回滚重试）；
 * - 新建账号授公共注册默认最低权限角色 app-user（全局账号，无账号维度列）。
 */

const EMAIL_SETTING_KEY = 'app.auth.email'

describe('OTP 公共注册并发首登（四端统一入口）', () => {
  let app: NestExpressApplication
  let otpService: OtpService
  let restoreSettings: (() => Promise<void>) | null = null
  const runId = randomUUID().slice(0, 8)

  beforeAll(async () => {
    app = (await createIntegrationApp()) as NestExpressApplication
    otpService = app.get(OtpService)

    restoreSettings = await overrideAppSettings(app, {
      [EMAIL_SETTING_KEY]: JSON.stringify({
        authEnable: 1,
        sendEnable: 1,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 50,
        sendTtl: 600,
        newUserSignup: 1,
        dailyLimit: 0,
      }),
    })
  })

  afterAll(async () => {
    if (restoreSettings !== null) {
      await restoreSettings()
    }

    if (app !== undefined) {
      await app.close()
    }
  })

  it('同一新邮箱 N 路并发 validateIdentity → 只建 1 user + 1 identity，无 500，默认授 app-user', async () => {
    const email = `otp-concurrent-${runId}@example.com`
    const admin = getWalnutPgAdminDataSource(app)

    const usersBefore: Array<{ c: number }> = await admin.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )

    const deviceId = `d1_${randomUUID().replaceAll('-', '').padEnd(32, '0').slice(0, 32)}`

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, async () =>
        otpService.validateIdentity('email', email, 'zh_CN', deviceId, ClientType.MINIAPP),
      ),
    )

    const rejected = results.filter((result) => result.status === 'rejected')
    expect(
      rejected.map((result) => result.reason),
      '并发首登不允许 23505 / aborted transaction',
    ).toEqual([])

    const userIds = new Set(
      results
        .filter(
          (result): result is PromiseFulfilledResult<IWalnutAdminAccessTokenPayload> =>
            result.status === 'fulfilled',
        )
        .map((result) => result.value.userId),
    )
    expect(userIds.size).toBe(1)

    const [userId] = [...userIds]
    const usersAfter: Array<{ c: number }> = await admin.query(
      'SELECT count(*)::int AS c FROM sys_user',
    )
    expect(usersAfter[0]!.c - usersBefore[0]!.c).toBe(1)

    const identityRows: Array<{ c: number; metadata: Record<string, unknown> }> = await admin.query(
      `SELECT count(*)::int AS c, max(metadata::text)::jsonb AS metadata
         FROM sys_user_identity
        WHERE user_id = $1 AND type = 'emailAddress' AND purpose = 'login'`,
      [userId],
    )
    expect(identityRows[0]?.c).toBe(1)
    expect(identityRows[0]?.metadata).toEqual({ source: 'otp', channel: 'email' })

    // 公共注册默认最低权限角色：app-user（无账号维度列）
    const roleRows: Array<{ role_name: string }> = await admin.query(
      `SELECT r.role_name
         FROM sys_user_role ur
         JOIN sys_role r ON r.id = ur.role_id
        WHERE ur.user_id = $1`,
      [userId],
    )
    expect(roleRows).toEqual([{ role_name: 'app-user' }])

    // 清理：该用户（含 junction / RT）单独删干净，不影响同库其它用例
    await admin.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [userId])
    await admin.query('DELETE FROM sys_user_identity WHERE user_id = $1', [userId])
    await admin.query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
    await admin.query('DELETE FROM sys_user WHERE id = $1', [userId])
  })
})

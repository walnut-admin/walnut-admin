/* eslint-disable turbo/no-undeclared-env-vars -- B4 专用 run 的测试开关（SERVER_E2E_APP_PASSWORD） */
import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import { Buffer } from 'node:buffer'
import { performance } from 'node:perf_hooks'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ServerE2eApiClient } from './helpers/client'
import { serverE2eIdentity } from './helpers/const'
import { miniAppCodeOf, ServerE2eMiniAppClient } from './helpers/miniapp-client'
import { createHarnessPgClient, createHarnessRedisClient } from './helpers/setup'

/**
 * B4 · app realm 账号密码（真实子进程 + HTTP + PG/Redis，无 cookie）。
 *
 * 全链：OTP 建 app 用户 → OTP reauth 换 ticket → set password → password login →
 * change password → 旧口令 40103 / 旧 AT 40120；另覆盖未知标识 / 跨 realm 40137 /
 * 失败限流 42901 / capabilities.password.enabled / admin OPAQUE 零回归。
 * 只在专用 run 打开（`SERVER_E2E_APP_PASSWORD=1`）：settings 的进程内 memo 决定了
 * 同一个 server 进程里不能中途切换 `app.auth.password`。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §10.2 #15-21
 */

const identity = serverE2eIdentity()
const RUN = process.env.SERVER_E2E_APP_PASSWORD === '1'
const IS_POLICY = identity.authAdmissionObligations === 'policy'

const PASSWORD_SETTING_KEY = 'app.auth.password'
const EMAIL_SETTING_KEY = 'app.auth.email'

const FIRST_PASSWORD = 'b4-first-password-2026'
const SECOND_PASSWORD = 'b4-second-password-2026'

interface AtPayload {
  ct?: string
  realm?: string
  sid?: string
  userId?: string
  userName?: string
}

function decodeAt(accessToken: string): AtPayload {
  return JSON.parse(
    Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString('utf8'),
  ) as AtPayload
}

function cacheKey(logicalKey: string): string {
  return `${identity.cachePrefix}_${logicalKey}`
}

function settingsValue(): string {
  return JSON.stringify({
    [PASSWORD_SETTING_KEY]: JSON.stringify({ authEnable: 1 }),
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
}

let forwardedCounter = 0
function nextForwardedFor(): string {
  forwardedCounter += 1
  return `127.0.4.${forwardedCounter}`
}

async function createMiniApp(): Promise<ServerE2eMiniAppClient> {
  return ServerE2eMiniAppClient.create(identity.baseUrl, {
    apiPrefix: identity.apiPrefix,
    apiVersion: identity.apiVersion,
    forwardedFor: nextForwardedFor(),
  })
}

async function readEmailCode(redis: RedisClientType, key: string): Promise<string> {
  const raw = await redis.get(cacheKey(key))
  if (raw === null) {
    const keys = await redis.keys(cacheKey('AUTH:VERIFY_CODE:*'))
    throw new Error(`[b4-e2e] 验证码未落缓存：${key}；现有键：${keys.join(', ')}`)
  }
  return String((JSON.parse(raw) as { v: number | string }).v)
}

describe.skipIf(!RUN || !IS_POLICY)(
  'server-e2e · app 账号密码（无 cookie / miniapp signKey）',
  () => {
    let pg: Client
    let redis: RedisClientType
    let client: ServerE2eMiniAppClient
    let userId = ''
    let identifier = ''
    let password = FIRST_PASSWORD

    beforeAll(async () => {
      pg = await createHarnessPgClient()
      redis = await createHarnessRedisClient()

      await redis.set(
        cacheKey('APP:SETTING'),
        JSON.stringify({
          v: JSON.parse(settingsValue()),
          ttl: 0,
          start: Date.now(),
          t: 'built-in',
        }),
      )

      identifier = `b4-e2e-${identity.runId.slice(-8)}@example.com`
      client = await createMiniApp()
    })

    afterAll(async () => {
      if (userId !== '') {
        await pg.query('DELETE FROM sys_user WHERE id = $1', [userId]).catch(() => undefined)
      }
      await pg.end().catch(() => undefined)
      await redis.quit().catch(() => undefined)
    })

    it('capabilities：password.enabled 反映 app.auth.password', async () => {
      const probe = await createMiniApp()
      const response = await probe.anon('GET', '/auth/app/capabilities')
      const body = response.body as {
        code: number
        data?: { password?: { enabled?: boolean } }
      }

      expect(body.code).toBe(20000)
      expect(body.data?.password?.enabled).toBe(true)
    })

    it('otp 建 app 用户（无 cookie），realm=app / ct=miniapp', async () => {
      const send = await client.anon('POST', '/auth/otp/send', {
        type: 'email',
        identifier,
      })
      expect(miniAppCodeOf(send)).toBe(20000)

      const code = await readEmailCode(redis, `AUTH:VERIFY_CODE:visitor:login:${identifier}`)
      const verify = await client.anon('POST', '/auth/otp/verify', {
        type: 'email',
        identifier,
        verifyCode: code,
        clientType: 'miniapp',
      })
      const body = verify.body as {
        code: number
        data?: { accessToken?: string; refreshToken?: string; sessionKey?: string }
      }

      expect(body.code).toBe(20000)
      expect(typeof body.data?.refreshToken).toBe('string')

      const payload = decodeAt(body.data?.accessToken ?? '')
      expect(payload.realm).toBe('app')
      expect(payload.ct).toBe('miniapp')
      expect(typeof payload.userId).toBe('string')
      userId = payload.userId ?? ''

      client.setSession({
        accessToken: body.data?.accessToken ?? '',
        sessionKey: body.data?.sessionKey ?? '',
        refreshToken: body.data?.refreshToken ?? '',
      })
      await client.issueSignKey()
    })

    it('reauth OTP send/verify → app-password-set ticket', async () => {
      const send = await client.signed('POST', '/auth/app/password/reauth/otp/send', {
        type: 'email',
      })
      expect(miniAppCodeOf(send)).toBe(20000)

      const code = await readEmailCode(redis, `AUTH:VERIFY_CODE:${userId}:reauth:${identifier}`)
      const verify = await client.signed('POST', '/auth/app/password/reauth/otp/verify', {
        type: 'email',
        verifyCode: code,
      })
      const body = verify.body as {
        code: number
        data?: { reauthToken?: string; expiresIn?: number }
      }

      expect(body.code).toBe(20000)
      expect(typeof body.data?.reauthToken).toBe('string')
      expect(body.data?.expiresIn).toBe(300)

      // 设置密码（消费 ticket；成功后全端下线 + av INCR）
      const set = await client.signed('POST', '/auth/app/password/set', {
        password,
        reauthToken: body.data?.reauthToken,
      })
      expect(miniAppCodeOf(set)).toBe(20000)

      const row = await pg.query<{ metadata: { format?: string } }>(
        `SELECT metadata FROM sys_user_identity
          WHERE user_id = $1 AND type = 'password' AND purpose = 'login'`,
        [userId],
      )
      expect(row.rows[0]?.metadata?.format).toBe('app-password-v1')
    })

    it('password login：未知标识 / 错口令统一 40103，且都跑了一次 KDF', async () => {
      const unknownStart = performance.now()
      const unknown = await client.anon('POST', '/auth/app/password/login', {
        type: 'email',
        identifier: `nobody-${identity.runId.slice(-8)}@example.com`,
        password: 'whatever-password-2026',
      })
      const unknownElapsed = performance.now() - unknownStart

      const wrongStart = performance.now()
      const wrong = await client.anon('POST', '/auth/app/password/login', {
        type: 'email',
        identifier,
        password: 'wrong-password-2026',
      })
      const wrongElapsed = performance.now() - wrongStart

      expect(miniAppCodeOf(unknown)).toBe(40103)
      expect(miniAppCodeOf(wrong)).toBe(40103)

      // 假校验必须真实跑 Argon2id（64MiB / t=3），而不是直接返回
      expect(unknownElapsed).toBeGreaterThan(5)
      expect(wrongElapsed).toBeGreaterThan(5)
    })

    it('password login 成功：AT realm=app / ct=miniapp，body 回 RT/sessionKey', async () => {
      const response = await client.anon('POST', '/auth/app/password/login', {
        type: 'email',
        identifier,
        password,
      })
      const body = response.body as {
        code: number
        data?: { accessToken?: string; refreshToken?: string; sessionKey?: string }
      }

      expect(body.code).toBe(20000)
      expect(typeof body.data?.refreshToken).toBe('string')
      expect(typeof body.data?.sessionKey).toBe('string')

      const payload = decodeAt(body.data?.accessToken ?? '')
      expect(payload.realm).toBe('app')
      expect(payload.ct).toBe('miniapp')
      expect(payload.userId).toBe(userId)

      client.setSession({
        accessToken: body.data?.accessToken ?? '',
        sessionKey: body.data?.sessionKey ?? '',
        refreshToken: body.data?.refreshToken ?? '',
      })
      await client.issueSignKey()
    })

    it('change password：旧口令错 40103；成功后旧 AT 40120；新口令可登录', async () => {
      const wrong = await client.signed('POST', '/auth/app/password/change', {
        currentPassword: 'not-the-current-password',
        newPassword: SECOND_PASSWORD,
      })
      expect(miniAppCodeOf(wrong)).toBe(40103)

      const oldAt = client.currentSession?.accessToken ?? ''
      const changed = await client.signed('POST', '/auth/app/password/change', {
        currentPassword: password,
        newPassword: SECOND_PASSWORD,
      })
      expect(miniAppCodeOf(changed)).toBe(20000)
      password = SECOND_PASSWORD

      // 改密 = 全端下线 + av INCR：旧 AT 立即 40120
      const stale = await client.signed('GET', '/auth/permissions')
      expect(miniAppCodeOf(stale)).toBe(40120)

      const oldPassword = await client.anon('POST', '/auth/app/password/login', {
        type: 'email',
        identifier,
        password: FIRST_PASSWORD,
      })
      expect(miniAppCodeOf(oldPassword)).toBe(40103)

      const fresh = await client.anon('POST', '/auth/app/password/login', {
        type: 'email',
        identifier,
        password: SECOND_PASSWORD,
      })
      const body = fresh.body as { code: number; data?: { accessToken?: string } }
      expect(body.code).toBe(20000)
      expect(decodeAt(body.data?.accessToken ?? '').realm).toBe('app')
      expect(oldAt).not.toBe(body.data?.accessToken)
    })

    it('密码失败限流：10 次错口令后即使口令正确也 42901', async () => {
      const lockedClient = await createMiniApp()

      for (let index = 0; index < 10; index++) {
        const response = await lockedClient.anon('POST', '/auth/app/password/login', {
          type: 'email',
          identifier,
          password: `wrong-${index}-password`,
        })
        expect(miniAppCodeOf(response)).toBe(40103)
      }

      const correct = await lockedClient.anon('POST', '/auth/app/password/login', {
        type: 'email',
        identifier,
        password: SECOND_PASSWORD,
      })
      expect(miniAppCodeOf(correct)).toBe(42901)
    })

    it('跨 realm：app 格式口令 + admin 用户行 → 40137', async () => {
      const cross = await createMiniApp()

      // 上一条用例把 identifier 维度锁了；本用例只验证 realm 判定，先清掉限流计数
      const failureKeys = await redis.keys(cacheKey('AUTH:APP_PASSWORD:FAILURE:*'))
      if (failureKeys.length > 0) {
        await redis.del(failureKeys)
      }

      await pg.query(`UPDATE sys_user SET realm = 'admin' WHERE id = $1`, [userId])
      try {
        const response = await cross.anon('POST', '/auth/app/password/login', {
          type: 'email',
          identifier,
          password: SECOND_PASSWORD,
        })
        expect(miniAppCodeOf(response)).toBe(40137)
      } finally {
        await pg.query(`UPDATE sys_user SET realm = 'app' WHERE id = $1`, [userId])
      }
    })

    it('admin OPAQUE 零回归：admin-web 仍可登录', async () => {
      const web = await ServerE2eApiClient.create(identity.baseUrl, {
        apiPrefix: identity.apiPrefix,
        apiVersion: identity.apiVersion,
        opaqueServerIdentifier: identity.opaqueServerIdentifier,
        forwardedFor: nextForwardedFor(),
      })

      const attempt = await web.attemptOpaqueLogin({
        userName: identity.adminUserName,
        password: identity.adminPassword,
      })

      expect(attempt.code).toBe(20000)
      expect(attempt.tokens).not.toBeNull()
      expect(decodeAt(attempt.tokens?.accessToken ?? '').realm).toBe('admin')
    })
  },
)

import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { AppTechRedisService } from '@walnut-server/cache'
import { SharedIpService } from '@walnut-server/ip'
import { SecurityRiskConfigService, WalnutAdminConstRiskLevel } from '@walnut-server/security'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, WalnutApiClient } from '../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * K5 · 限流先于资源授权：40105 不能抢在 429 前面。
 * Throttler 注册在 app.module 且排在全局 Authorization **之前**：未授权请求同样消耗配额；
 * 超过 limit 后由 Throttler 先拒绝 → 42900（Authorization 不再运行）。
 * 把 APP_THROTTLE_LIMIT 降到 3，避免 120 发连打；XFF 用 remote address 同值避免 device IP_CHANGE。
 */

const DEMO_LIST_ROUTE = '/app/demo/list'
/**
 * 与 supertest 的 remote address 一致（device guard 会对比注册时的 IP；
 * 用别的 XFF 会触发 device IP_CHANGE 分支，干扰本 spec 的 40105/429 判据）。
 */
const PROBE_IP = '127.0.0.1'

describe('K5 · Throttler → Authorization：未授权请求消耗配额，429 优先于 40105', () => {
  let app: NestExpressApplication
  let client: WalnutApiClient
  let fixture: WalnutRootUserFixture | null = null
  let bareRoleId = ''
  let limit = 0

  const seed8 = randomUUID().slice(0, 8)
  // eslint-disable-next-line turbo/no-undeclared-env-vars -- 本 spec 只驱动进程内测试 app
  const previousLimit = process.env.APP_THROTTLE_LIMIT
  // eslint-disable-next-line turbo/no-undeclared-env-vars -- 同上
  const previousTtl = process.env.APP_THROTTLE_TTL

  async function probe() {
    return client.root(
      'POST',
      client.apiPath(DEMO_LIST_ROUTE),
      {},
      {
        'x-forwarded-for': PROBE_IP,
      },
    )
  }

  beforeAll(async () => {
    // eslint-disable-next-line turbo/no-undeclared-env-vars -- 本 spec 只驱动进程内测试 app
    process.env.APP_THROTTLE_LIMIT = '3'
    // eslint-disable-next-line turbo/no-undeclared-env-vars -- 同上
    process.env.APP_THROTTLE_TTL = '60'

    app = await createApiApp()
    limit = 3
    client = await WalnutApiClient.create(app)

    fixture = await registerRootUserFixture(app, client.pgDataSource, `k5-thr-${seed8}`)
    bareRoleId = randomUUID()
    await client.pgDataSource.query(
      `INSERT INTO sys_role (id, role_name, description, data_scope, status, sort_order)
       VALUES ($1, $2, $3, 1, true, 0)`,
      [bareRoleId, `k5-thr-bare-${seed8}`, 'K5 限流优先级：零权限角色'],
    )
    await client.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [
      fixture.userId,
    ])
    await client.pgDataSource.query(
      'INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)',
      [fixture.userId, bareRoleId],
    )
    await client.pgDataSource.query(
      `UPDATE sys_user SET role_mode = 'combinable', current_role_id = $2, mfa_setup = true
        WHERE id = $1`,
      [fixture.userId, bareRoleId],
    )

    const tokens = await performHttpOpaqueLogin(client, app, fixture)
    client.setAuth(tokens)
    await client.seedMfaVerifiedCache(fixture.userId)

    // 预写 location 风控缓存：测试 IP 属 TEST-NET-3，外连查询会失败成 50302
    const normalizedIp = await app.get(SharedIpService).normalizeIp(PROBE_IP)
    const riskConfig = app.get(SecurityRiskConfigService)
    const payload: IWalnutAdminLocationRiskInfo = {
      ip: PROBE_IP,
      location: { ip: PROBE_IP, country: 'LOCAL', region: 'LOCAL', city: 'LOCAL' },
      score: 0,
      factors: [],
      level: WalnutAdminConstRiskLevel.LOW,
      evaluatedAt: Date.now(),
    }
    await app
      .get(AppTechRedisService)
      .getClient()
      .setEx(
        `${riskConfig.redis.location}:${normalizedIp}`,
        riskConfig.ttl.location,
        JSON.stringify(payload),
      )
  })

  afterAll(async () => {
    if (client !== undefined) {
      if (fixture !== null) {
        await client.pgDataSource
          .query('DELETE FROM sys_user_role WHERE user_id = $1', [fixture.userId])
          .catch(() => undefined)
        await client.pgDataSource
          .query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
          .catch(() => undefined)
      }
      if (bareRoleId !== '') {
        await client.pgDataSource
          .query('DELETE FROM sys_role WHERE id = $1', [bareRoleId])
          .catch(() => undefined)
      }
      await cleanupRootUserFixture(client.pgDataSource, fixture)
      await client.cleanupWalnutCacheKeys(seed8, client.deviceId, fixture?.userId ?? '')
    }

    await app?.close()

    const restore = (key: string, value: string | undefined): void => {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
    restore('APP_THROTTLE_LIMIT', previousLimit)
    restore('APP_THROTTLE_TTL', previousTtl)
  })

  it(`前 ${'limit'} 发：全部 40105 且剩余量递减（未授权请求也消耗配额）`, async () => {
    for (let index = 0; index < limit; index += 1) {
      const response = await probe()
      expect(bodyOf(response).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
      expect(Number(response.headers['x-ratelimit-remaining'])).toBe(limit - index - 1)
    }
  })

  it('第 limit+1 发：Throttler 先拒绝 → 42900（不是 40105）', async () => {
    const blocked = await probe()

    expect(bodyOf(blocked).code).toBe(WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS)
  })
})

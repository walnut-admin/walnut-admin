import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutAuthTokens } from '../helpers/api-client'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * Round12.2 controller positive coverage：`GET /app/monitor/server/{cpu,mem,os,sys,disk,battery,time,network}`。
 * 既有 `monitor.api-spec.ts` 已断言八个端点的业务形状，但该块内没有显式成功断言（旧正向启发式因此判 weak），
 * 且未登录面只抽查了 cpu。本 spec 对八个端点逐条 `expectOk`（20000）+ 关键业务字段断言（真实 HTTP +
 * 真实 systeminformation 读取，不 mock controller/service），并补八条未登录 → 40101 的拒绝面。
 * 外部依赖：无（均为本机指标读取）。visitor/admin 的角色语义由 `visitor-semantics` / `role-mode-matrix` 覆盖。
 */
const SEED8 = randomUUID().slice(0, 8)

describe('Round12.2 controller positive：app/monitor/server 八端点成功读取（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let fixture: WalnutRootUserFixture | null = null
  let tokens: WalnutAuthTokens | null = null

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    fixture = await registerRootUserFixture(app, api.pgDataSource, `monitor-pos-${SEED8}`)
    tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)
  })

  afterAll(async () => {
    if (api !== undefined && fixture !== null) {
      await api.cleanupWalnutCacheKeys(SEED8, api.deviceId, fixture.userId)
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await cleanupRootUserFixture(api.pgDataSource, fixture)
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
    }
    await app.close()
  })

  it('root 已授权：八个端点全部 20000，且关键业务字段非空（cpu/mem/os/sys/disk/battery/time/network）', async () => {
    const cpuRes = await api.root('GET', api.apiPath('/app/monitor/server/cpu'))
    expectOk(cpuRes, 'monitor server cpu')
    const cpu = bodyOf<{ cores: number; brand: string }>(cpuRes).data
    expect(cpu.cores).toBeGreaterThan(0)
    expect(cpu.brand.length).toBeGreaterThan(0)

    // mem 走 @TransformSizeToGB —— 出参是 'x.xx GB' 字符串（钉现状）
    const memRes = await api.root('GET', api.apiPath('/app/monitor/server/mem'))
    expectOk(memRes, 'monitor server mem')
    const mem = bodyOf<{ total: string; free: string }>(memRes).data
    expect(mem.total).toMatch(/ GB$/)
    expect(Number.parseFloat(mem.total)).toBeGreaterThan(0)
    expect(Number.parseFloat(mem.free)).toBeGreaterThanOrEqual(0)

    const osRes = await api.root('GET', api.apiPath('/app/monitor/server/os'))
    expectOk(osRes, 'monitor server os')
    const os = bodyOf<{ hostname: string; platform: string }>(osRes).data
    expect(os.hostname.length).toBeGreaterThan(0)
    expect(os.platform.length).toBeGreaterThan(0)

    const sysRes = await api.root('GET', api.apiPath('/app/monitor/server/sys'))
    expectOk(sysRes, 'monitor server sys')
    const sys = bodyOf<Record<string, unknown>>(sysRes).data
    expect(Object.keys(sys)).toContain('manufacturer')

    const diskRes = await api.root('GET', api.apiPath('/app/monitor/server/disk'))
    expectOk(diskRes, 'monitor server disk')
    const disk = bodyOf<Array<{ name: string; size: number }>>(diskRes).data
    expect(Array.isArray(disk)).toBe(true)

    const batteryRes = await api.root('GET', api.apiPath('/app/monitor/server/battery'))
    expectOk(batteryRes, 'monitor server battery')
    const battery = bodyOf<Record<string, unknown>>(batteryRes).data
    expect(battery).toBeTypeOf('object')

    const timeRes = await api.root('GET', api.apiPath('/app/monitor/server/time'))
    expectOk(timeRes, 'monitor server time')
    const time = bodyOf<Record<string, unknown>>(timeRes).data
    expect(Object.keys(time).length).toBeGreaterThan(0)

    const networkRes = await api.root('GET', api.apiPath('/app/monitor/server/network'))
    expectOk(networkRes, 'monitor server network')
    const network = bodyOf<{ iface?: string }>(networkRes).data
    expect(network).toBeTypeOf('object')
  })

  it('未登录（无 Authorization）：八个端点全部 40101（JWT 先于角色/权限门）', async () => {
    api.setAuth(null)
    const paths = [
      '/app/monitor/server/cpu',
      '/app/monitor/server/mem',
      '/app/monitor/server/os',
      '/app/monitor/server/sys',
      '/app/monitor/server/disk',
      '/app/monitor/server/battery',
      '/app/monitor/server/time',
      '/app/monitor/server/network',
    ] as const
    for (const path of paths) {
      const res = await api.anon('GET', api.apiPath(path))
      expect(bodyOf(res).code, `${path} unauthenticated`).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
      )
      expect(bodyOf(res).data).toBeNull()
    }
    api.setAuth(tokens)
  })
})

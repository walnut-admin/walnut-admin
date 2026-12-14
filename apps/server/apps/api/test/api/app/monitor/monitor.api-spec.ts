import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { AppTechCacheService } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheType } from '@walnut-server/const/app/cache'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../../helpers/auth-login'
import { decodeJwtPayload } from '../../helpers/client-login'
import { createApiApp } from '../../helpers/create-api-app'

/**
 * B 段：`app/monitor/cache`（read/list/delete/clear，@HasRole([root,developer]) OR）+`app/monitor/server` 八个只读端点冒烟。
 * 缓存用例：经 AppTechCacheService.set 造真实 Redis 键（`WALNUT_CACHE_<key>`，shared 类型）→ read/list 命中 → delete 后键消失。单条 delete 与 clear 共用保护集（built-in/auth/system）：受保护类型的键 → 40099 且键原样保留，shared/controller 照常删。
 * `clear` 只清非保护类型 —— 放在最后一个用例：断言本轮 shared 键被清、AUTH 类型的 MFA verified 键幸存；全局副作用兜底为本 spec 结束后即关闭 app（集成轮内串行，无并行 spec 受影响）。
 * server 用例：cpu/mem/os/sys/disk/battery/time/network 断言形状非空（battery 在无电池主机上字段可为 null，只断言对象形状）。
 */

const seed8 = randomUUID().slice(0, 8)
/** 本轮造的缓存键（shared 类型，clear 可清；键名即展示名，无 WALNUT_CACHE_ 前缀） */
const cacheKeyA = `MONITOR:APISPEC:${seed8}:A`
const cacheKeyB = `MONITOR:APISPEC:${seed8}:B`

interface CacheListData {
  data: Array<{ key: string; type: string; valueBytes: number }>
  total: number
}

describe('B 段：app/monitor/cache + monitor/server（真实 HTTP 全链 + 真实 Redis 键）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let cacheService: AppTechCacheService

  let fixture: WalnutRootUserFixture | null = null
  /** MFA verified 缓存键（AUTH 类型，clear 豁免断言用） */
  let mfaCacheKey = ''

  /**
   * delete 端点是 `return void del(key)` 的 fire-and-forget（响应先于 DEL 落 Redis）——
   * 键消失断言带短轮询，钉语义不赌时序
   */
  async function expectKeyGone(key: string, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (!(await api.hasWalnutCacheKey(key))) {
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    expect(await api.hasWalnutCacheKey(key)).toBe(false)
  }

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    cacheService = app.get(AppTechCacheService)

    fixture = await registerRootUserFixture(app, api.pgDataSource, `monitor-${seed8}`)

    const tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    // 借登录后的 MFA 种子键当「clear 豁免」的活体样本。
    // MFA verified 键按 (userId, deviceId, sid) 分会话 —— sid 从登录 AT 解出。
    const sid = String(decodeJwtPayload(tokens.accessToken).sid ?? '')
    mfaCacheKey = `AUTH:MFA:VERIFIED:${fixture.userId}:${api.deviceId}:${sid}`
    await api.seedMfaVerifiedCache(fixture.userId)
  })

  afterAll(async () => {
    if (api !== undefined && fixture !== null) {
      await api.cleanupWalnutCacheKeys(`MONITOR:APISPEC:${seed8}`, api.deviceId, fixture.userId)
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await cleanupRootUserFixture(api.pgDataSource, fixture)
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
    }
    await app.close()
  })

  it('cache read → 20000，value 是缓存真实值（P2-4 补 await）；缺失键 value=null', async () => {
    await cacheService.set(
      cacheKeyA,
      { hello: 'walnut' },
      { t: WalnutAdminConstAppCacheType.SHARED, ttl: 3600 },
    )

    const res = await api.root('GET', api.apiPath(`/app/monitor/cache/${cacheKeyA}`))
    expectOk(res, 'monitor cache read')
    // controller 返回 { value: await get(key) }
    expect(bodyOf<{ value: unknown }>(res).data).toEqual({ value: { hello: 'walnut' } })

    const missing = await api.root(
      'GET',
      api.apiPath(`/app/monitor/cache/MONITOR:APISPEC:${seed8}:NONE`),
    )
    expectOk(missing, 'monitor cache read missing key')
    expect(bodyOf<{ value: unknown }>(missing).data).toEqual({ value: null })
  })

  it('cache read 键形态外 → 40099（键白名单管道：长度上限 + 字符集，修复前任意串直进 Redis 语义面）', async () => {
    // %20 解码成空格 → 越出键字符白名单；其余负形态（超长/首字符符号）由管道单测钉
    const res = await api.root('GET', api.apiPath('/app/monitor/cache/bad%20key'))
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)
  })

  it('cache list → 按 key 子串过滤命中本轮键，type=shared', async () => {
    const res = await api.root('POST', api.apiPath('/app/monitor/cache/list'), {
      filters: [{ field: 'key', op: 'like', value: `APISPEC:${seed8}` }],
      sort: [{ field: 'key', order: 'ascend', priority: 1 }],
      page: { page: 1, pageSize: 10 },
    })
    expectOk(res, 'monitor cache list')

    const list = bodyOf<CacheListData>(res).data
    expect(list.total).toBe(1)
    expect(list.data[0]?.key).toBe(cacheKeyA)
    expect(list.data[0]?.type).toBe(WalnutAdminConstAppCacheType.SHARED)
    expect(list.data[0]?.valueBytes).toBeGreaterThan(0)
  })

  it('cache delete → 20000，真实 Redis 键随之消失（fire-and-forget 删除，轮询等待落键）', async () => {
    const res = await api.root('DELETE', api.apiPath(`/app/monitor/cache/${cacheKeyA}`))
    expectOk(res, 'monitor cache delete')

    await expectKeyGone(cacheKeyA)
  })

  it('cache delete 受保护类型 → 40099 拒绝，键仍在（built-in / auth / system 防直调 API 误删）', async () => {
    // 受保护键由服务端 set 造（外部无法写缓存）：直接 DELETE 曾被删掉 → 踢人 / 绕锁定 / 丢语言包
    const protectedKeys = [
      {
        key: `MONITOR:APISPEC:${seed8}:GUARD:BUILTIN`,
        type: WalnutAdminConstAppCacheType.BUILT_IN,
      },
      { key: `MONITOR:APISPEC:${seed8}:GUARD:AUTH`, type: WalnutAdminConstAppCacheType.AUTH },
      { key: `MONITOR:APISPEC:${seed8}:GUARD:SYSTEM`, type: WalnutAdminConstAppCacheType.SYSTEM },
    ] as const

    for (const item of protectedKeys) {
      await cacheService.set(item.key, { guarded: true }, { t: item.type, ttl: 3600 })
      expect(await api.hasWalnutCacheKey(item.key)).toBe(true)

      const res = await api.root('DELETE', api.apiPath(`/app/monitor/cache/${item.key}`))

      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)
      expect((bodyOf(res) as unknown as { _devMsg?: string })._devMsg).toContain(item.type)
      // 拒绝发生在删除之前：无需轮询，键必须原封不动
      expect(await api.hasWalnutCacheKey(item.key)).toBe(true)
    }
  })

  it('cache delete 可回收类型 → 20000，键消失（shared / controller 不受保护集影响）', async () => {
    const deletableKeys = [
      { key: `MONITOR:APISPEC:${seed8}:GUARD:SHARED`, type: WalnutAdminConstAppCacheType.SHARED },
      {
        key: `MONITOR:APISPEC:${seed8}:GUARD:CONTROLLER`,
        type: WalnutAdminConstAppCacheType.CONTROLLER,
      },
    ] as const

    for (const item of deletableKeys) {
      await cacheService.set(item.key, { reclaimable: true }, { t: item.type, ttl: 3600 })

      const res = await api.root('DELETE', api.apiPath(`/app/monitor/cache/${item.key}`))
      expectOk(res, 'monitor cache delete (reclaimable)')

      await expectKeyGone(item.key)
    }
  })

  it('server 八个只读端点 → 20000，形状非空', async () => {
    const cpu = bodyOf<{ cores: number; brand: string }>(
      await api.root('GET', api.apiPath('/app/monitor/server/cpu')),
    ).data
    expect(cpu.cores).toBeGreaterThan(0)
    expect(cpu.brand.length).toBeGreaterThan(0)

    // mem 走 @TransformSizeToGB —— 出参是 'x.xx GB' 字符串（钉现状）
    const mem = bodyOf<{ total: string; free: string }>(
      await api.root('GET', api.apiPath('/app/monitor/server/mem')),
    ).data
    expect(Number.parseFloat(mem.total)).toBeGreaterThan(0)
    expect(Number.parseFloat(mem.free)).toBeGreaterThanOrEqual(0)
    expect(mem.total).toMatch(/ GB$/)

    const os = bodyOf<{ hostname: string; platform: string }>(
      await api.root('GET', api.apiPath('/app/monitor/server/os')),
    ).data
    expect(os.hostname.length).toBeGreaterThan(0)
    expect(os.platform.length).toBeGreaterThan(0)

    const sys = bodyOf<Record<string, unknown>>(
      await api.root('GET', api.apiPath('/app/monitor/server/sys')),
    ).data
    expect(Object.keys(sys)).toContain('manufacturer')

    const disk = bodyOf<Array<{ name: string; size: number }>>(
      await api.root('GET', api.apiPath('/app/monitor/server/disk')),
    ).data
    expect(Array.isArray(disk)).toBe(true)

    const battery = bodyOf<Record<string, unknown>>(
      await api.root('GET', api.apiPath('/app/monitor/server/battery')),
    ).data
    expect(battery).toBeTypeOf('object')

    const time = bodyOf<Record<string, unknown>>(
      await api.root('GET', api.apiPath('/app/monitor/server/time')),
    ).data
    expect(Object.keys(time).length).toBeGreaterThan(0)

    const network = bodyOf<{ iface?: string }>(
      await api.root('GET', api.apiPath('/app/monitor/server/network')),
    ).data
    expect(network).toBeTypeOf('object')
  })

  it('未登录 → 40101（monitor/server 冒烟代表）', async () => {
    const res = await api.anon('GET', api.apiPath('/app/monitor/server/cpu'))
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED)
  })

  it('cache clear → 20000：shared 键被清、AUTH 类型（MFA verified）豁免', async () => {
    // 重造一个 shared 键再 clear（read/delete 用例的键已删，保证 clear 真有目标）
    await cacheService.set(
      cacheKeyB,
      { bye: 'walnut' },
      { t: WalnutAdminConstAppCacheType.SHARED, ttl: 3600 },
    )
    expect(await api.hasWalnutCacheKey(cacheKeyB)).toBe(true)

    const res = await api.root('DELETE', api.apiPath('/app/monitor/cache/clear'))
    expectOk(res, 'monitor cache clear')
    expect(bodyOf<boolean>(res).data).toBe(true)

    await expectKeyGone(cacheKeyB)
    // built-in/auth/system 豁免清单：AUTH 类型的 MFA verified 键必须在
    expect(await api.hasWalnutCacheKey(mfaCacheKey)).toBe(true)
  })
})

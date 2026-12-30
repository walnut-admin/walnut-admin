import type { OnApplicationShutdown, OnModuleDestroy } from '@nestjs/common'
import process from 'node:process'
import Cap from '@cap.js/server'
import { Injectable } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import { AppTechCookieService } from '@walnut-server/cookie'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SecurityCapService } from '../cap.service'

/**
 * 「收到 SIGTERM 后，PG 连接池与 Bull 队列都已关闭，进程才退出」的**机械断言**。
 * 三个假依赖挂的是**真实实现所在的钩子**：
 * Redis：AppTechRedisService.onModuleDestroy 里 `client.quit()`（libs/cache/src/redis/redis.service.ts:29）
 * PG：TypeOrmCoreModule.onApplicationShutdown 里关 DataSource（@nestjs/typeorm/dist/typeorm-core.module.js:120）
 * Bull：每个 Queue 的 onApplicationShutdown = `queue.close()`（@nestjs/bull/dist/bull.providers.js:33）
 * 所以「cap.cleanup 在 pg / bull 之前」这条断言，等价于「CAP 落盘先于 PG / Bull 排空」。
 */

const events: string[] = []

/**
 * cap.js 构造期 fire-and-forget 的 `_loadTokens()`（file 模式读/建 tokens 文件）：
 * 在原型上记录并被用例收尾 await，避免文件结束时 fs 加载链仍在途（泄漏检测会记账）。
 */
const pendingCapTokenLoads: Promise<void>[] = []
const originalLoadTokens = (Cap.prototype as unknown as { _loadTokens: () => Promise<void> })
  ._loadTokens

beforeEach(() => {
  vi.spyOn(
    Cap.prototype as unknown as { _loadTokens: () => Promise<void> },
    '_loadTokens',
  ).mockImplementation(async function (this: Cap) {
    const loading = originalLoadTokens.call(this)
    pendingCapTokenLoads.push(loading)
    return loading
  })
})

afterEach(async () => {
  await Promise.all(pendingCapTokenLoads.splice(0))
})

@Injectable()
class SpecFakeRedis implements OnModuleDestroy {
  async onModuleDestroy() {
    events.push('redis.quit')
  }
}

@Injectable()
class SpecFakePgDataSource implements OnApplicationShutdown {
  async onApplicationShutdown() {
    events.push('pg.dataSource.closed')
  }
}

@Injectable()
class SpecFakeBullQueue implements OnApplicationShutdown {
  async onApplicationShutdown() {
    events.push('bull.queue.closed')
  }
}

describe('关闭顺序：CAP cleanup 必须在 PG / Bull 排空之前', () => {
  it('onModuleDestroy(Redis) → beforeApplicationShutdown(CAP) → onApplicationShutdown(PG / Bull)，全程不 process.exit', async () => {
    events.length = 0
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)

    const moduleRef = await Test.createTestingModule({
      providers: [
        SecurityCapService,
        SpecFakeRedis,
        SpecFakePgDataSource,
        SpecFakeBullQueue,
        { provide: AppTechCacheAppSettingsService, useValue: { getCapJSConfig: vi.fn() } },
        { provide: AppTechCookieService, useValue: { setResponseCookie: vi.fn() } },
      ],
    }).compile()

    let cleanupSpy: ReturnType<typeof vi.spyOn> | undefined
    try {
      await moduleRef.init()
      const service = moduleRef.get(SecurityCapService)
      const cap = (service as unknown as { cap: { cleanup: () => Promise<void> } }).cap
      cleanupSpy = vi.spyOn(cap, 'cleanup').mockImplementation(async () => {
        events.push('cap.cleanup')
      })
      await moduleRef.close()
    } finally {
      cleanupSpy?.mockRestore()
      exitSpy.mockRestore()
    }

    // 四段都在（少一段就说明那条关闭钩子没挂上）
    expect(events).toEqual(
      expect.arrayContaining([
        'redis.quit',
        'cap.cleanup',
        'pg.dataSource.closed',
        'bull.queue.closed',
      ]),
    )

    // 顺序：Redis 最先（onModuleDestroy 是序列第一段），CAP 落盘在中段，
    // PG / Bull 是 onApplicationShutdown —— 必须排在 CAP 之后
    expect(events.indexOf('cap.cleanup')).toBeGreaterThan(events.indexOf('redis.quit'))
    expect(events.indexOf('pg.dataSource.closed')).toBeGreaterThan(events.indexOf('cap.cleanup'))
    expect(events.indexOf('bull.queue.closed')).toBeGreaterThan(events.indexOf('cap.cleanup'))

    // 关闭序列本身不许调 process.exit：退出由 main.ts 的 useProcessExit 在整段跑完后做
    expect(exitSpy).not.toHaveBeenCalled()
  }, 30_000) // 真起 Nest 应用跑关闭序列：默认 5s 在负载下会假红
})

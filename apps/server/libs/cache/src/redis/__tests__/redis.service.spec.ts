import { EventEmitter } from 'node:events'
import { createServer } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AppTechRedisService,
  REDIS_CLOSE_TIMEOUT_MS,
  REDIS_CONNECT_TIMEOUT_MS,
} from '../redis.service'

/**
 * 启动 / 停机必须有界：
 * - 初始连接（含重试）有总超时 + 有限启动尝试，不可达时明确失败而不是挂起；
 * - 连接中 / 重连中（isOpen=true, isReady=false）不 await quit（会等重连挂死），直接 destroy；
 * - ready 时 quit 也带超时，超时 / 异常后 destroy 兜底。
 */

function configServiceStub(values: { host?: string; port?: number } = {}) {
  return {
    get: (key: string) => {
      if (key === 'app.redis.host') return values.host ?? '127.0.0.1'
      if (key === 'app.redis.port') return values.port ?? 6379
      if (key === 'app.redis.pass') return undefined
      if (key === 'app.redis.db') return 0
      return undefined
    },
  } as never
}

class FakeRedisClient extends EventEmitter {
  isOpen = false
  isReady = false
  connect = vi.fn(async () => {
    this.isOpen = true
    this.isReady = true
  })
  quit = vi.fn(async () => {
    this.isOpen = false
    this.isReady = false
    return 'OK'
  })
  destroy = vi.fn(() => {
    this.isOpen = false
    this.isReady = false
  })
}

class TestableRedisService extends AppTechRedisService {
  constructor(
    private readonly fakeClient: FakeRedisClient,
    config: { host?: string; port?: number } = {},
  ) {
    super(configServiceStub(config))
  }

  protected override createClient() {
    return this.fakeClient as never
  }
}

async function withDeadline<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let settleTimeout: (() => void) | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((resolve, reject) => {
        settleTimeout = () => resolve(undefined as never)
        timer = setTimeout(() => reject(new Error(`${label} did not settle within ${ms}ms`)), ms)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    // 被 clearTimeout 的「落败」超时 Promise 永远不会自己 settle：显式收掉它，否则它和
    // Promise.race 挂在它上面的 reaction 会以 pending Promise 留到文件结束（泄漏检测会记账）。
    settleTimeout?.()
  }
}

/** 可手动 resolve 的 Promise：用于「挂起的假客户端」用例，断言后把它 settle 掉。 */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

async function closedPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('appTechRedisService 有界启动', () => {
  it('真实客户端连接关闭端口：有限启动重试后明确失败，不无限挂起', async () => {
    const port = await closedPort()
    const service = new AppTechRedisService(configServiceStub({ host: '127.0.0.1', port }))

    const startedAt = Date.now()
    await expect(
      withDeadline(service.onModuleInit(), 10_000, 'onModuleInit(closed port)'),
    ).rejects.toThrow(/Redis connection failed|Redis initial connection failed/)
    expect(Date.now() - startedAt).toBeLessThan(10_000)

    // 失败后停机也必须立即返回（客户端已 destroy，不 await quit）
    await withDeadline(service.onModuleDestroy(), 1_000, 'onModuleDestroy(after failure)')
  })

  it('初始 connect 永不 resolve：整体超时后 destroy 并抛出明确错误', async () => {
    vi.useFakeTimers()
    const client = new FakeRedisClient()
    // 不用 `async () => new Promise(...)`：那会多包一层永不 settle 的 async 包装 Promise。
    const connect = deferred<void>()
    client.connect.mockImplementation(async () => connect.promise)
    const service = new TestableRedisService(client)

    const init = service.onModuleInit()
    const rejection = expect(init).rejects.toThrow(/Redis connect timeout/)
    await vi.advanceTimersByTimeAsync(REDIS_CONNECT_TIMEOUT_MS)
    await rejection

    expect(client.connect).toHaveBeenCalledOnce()
    expect(client.destroy).toHaveBeenCalled()
    expect(client.quit).not.toHaveBeenCalled()

    // 迟到的 connect 结果：超时已判失败，settle 掉假 Promise 以释放泄漏检测里的 pending 资源。
    connect.resolve(undefined)
    await connect.promise
  })

  it('connect 抛错：清理客户端并包装为明确启动错误', async () => {
    const client = new FakeRedisClient()
    client.connect.mockRejectedValue(new Error('boom'))
    const service = new TestableRedisService(client)

    await expect(service.onModuleInit()).rejects.toThrow(/Redis connection failed.*boom/)
    expect(client.destroy).toHaveBeenCalled()
    expect(client.quit).not.toHaveBeenCalled()
  })
})

describe('appTechRedisService 有界停机', () => {
  it('重连中（isOpen=true, isReady=false）：不 await quit，直接 destroy 并立即返回', async () => {
    const client = new FakeRedisClient()
    const service = new TestableRedisService(client)
    await service.onModuleInit()

    // 模拟连接已断、正在重连：isOpen 仍 true（client 未关闭）但 isReady=false
    client.isOpen = true
    client.isReady = false
    client.quit.mockImplementation(async () => new Promise<string>(() => undefined))

    await withDeadline(service.onModuleDestroy(), 500, 'onModuleDestroy(reconnecting)')

    expect(client.quit).not.toHaveBeenCalled()
    expect(client.destroy).toHaveBeenCalledOnce()
  })

  it('ready 且 quit 成功：await quit 后仍 destroy 兜底', async () => {
    const client = new FakeRedisClient()
    const service = new TestableRedisService(client)
    await service.onModuleInit()

    await withDeadline(service.onModuleDestroy(), 500, 'onModuleDestroy(ready)')

    expect(client.quit).toHaveBeenCalledOnce()
    expect(client.destroy).toHaveBeenCalled()
  })

  it('ready 但 quit 挂起：超时后 destroy，停机有界返回', async () => {
    vi.useFakeTimers()
    const client = new FakeRedisClient()
    const quit = deferred<string>()
    client.quit.mockImplementation(async () => quit.promise)
    const service = new TestableRedisService(client)
    await service.onModuleInit()

    const destroyPromise = service.onModuleDestroy()
    const settled = expect(destroyPromise).resolves.toBeUndefined()
    await vi.advanceTimersByTimeAsync(REDIS_CLOSE_TIMEOUT_MS)
    await settled

    expect(client.quit).toHaveBeenCalledOnce()
    expect(client.destroy).toHaveBeenCalledOnce()

    // 被超时放弃的 QUIT 即使迟到返回也不影响已 destroy 的事实；settle 掉假 Promise 收尾。
    quit.resolve('OK')
    await quit.promise
  })
})

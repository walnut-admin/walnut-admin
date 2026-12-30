import process from 'node:process'
import Cap from '@cap.js/server'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { SecurityCapService, WALNUT_ADMIN_CAP_TOKEN_STORE_PATH } from '../cap.service'

/**
 * CAP `ttl` 单位统一（review CAP-1）的**消费侧**钉子。
 *
 * 修复前：`expiresMs: config.ttl`（把秒当毫秒）⇒ 种子 `ttl=3600` 部署下 challenge **3.6 秒**过期；
 * `maxAge: config.ttl * 1000` 本身凑巧对，但它和 challenge 用的是**两个不同单位理解**，
 * 只要有人「统一」成另一侧就一起崩。
 *
 * 下面每条都断言「等于正确值」并显式 `not.toBe(旧写法算出来的值)` —— 把
 * `cap.service.ts` 任一行改回旧写法，对应用例立刻红。
 */

/** `apps/server/db/seed/app_setting.json:46` 的 cap ttl（秒） */
const SEED_TTL_SECONDS = 3600
const SEED_TTL_MS = SEED_TTL_SECONDS * 1000

const SEED_CONFIG = {
  count: 10,
  size: 16,
  difficulty: 4,
  ttl: SEED_TTL_SECONDS,
  throttleLimit: 4,
  throttleTtl: 60,
}

interface ICookieCall {
  key: string
  value: string
  options: { maxAge: number }
}

interface CapLike {
  createChallenge: ReturnType<typeof vi.fn<(conf?: { expiresMs?: number }) => Promise<unknown>>>
  redeemChallenge: ReturnType<typeof vi.fn<(payload: unknown) => Promise<unknown>>>
  validateToken: ReturnType<typeof vi.fn<(token: string) => Promise<{ success: boolean }>>>
  cleanup: ReturnType<typeof vi.fn<() => Promise<void>>>
}

function capOf(service: SecurityCapService): CapLike {
  return (service as unknown as { cap: CapLike }).cap
}

let savedStoreMode: string | undefined

/**
 * cap.js 构造器在 file 模式下 `void this._loadTokens().catch(() => {})`（index.js ~202）：
 * 读/建 `.data/tokensList.json` 的 fs Promise 是 fire-and-forget，测试无法从 service 上 await。
 * 这里在原型上记录每次构造触发的加载 Promise，用例结束后统一 await —— 否则文件结束时
 * 加载链还在途，会被 `--detectAsyncLeaks` 记成 PROMISE / FSREQPROMISE 泄漏。
 */
const pendingCapTokenLoads: Promise<void>[] = []
const originalLoadTokens = (Cap.prototype as unknown as { _loadTokens: () => Promise<void> })
  ._loadTokens

beforeAll(() => {
  savedStoreMode = process.env.AUTH_CAP_TOKEN_STORE
  process.env.AUTH_CAP_TOKEN_STORE = 'file'
})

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

afterAll(() => {
  if (savedStoreMode === undefined) delete process.env.AUTH_CAP_TOKEN_STORE
  else process.env.AUTH_CAP_TOKEN_STORE = savedStoreMode
})

function createService(
  config = SEED_CONFIG,
  redisService?: ConstructorParameters<typeof SecurityCapService>[2],
) {
  const cookieCalls: ICookieCall[] = []

  const cacheAppSettingsService = {
    getCapJSConfig: vi.fn(async () => config),
  }

  const cookieService = {
    setResponseCookie: vi.fn((_req: unknown, cookies: ICookieCall[]) => {
      cookieCalls.push(...cookies)
    }),
  }

  const service = new SecurityCapService(
    cacheAppSettingsService as unknown as ConstructorParameters<typeof SecurityCapService>[0],
    cookieService as unknown as ConstructorParameters<typeof SecurityCapService>[1],
    redisService,
  )

  const raw = capOf(service)
  const original = {
    createChallenge: raw.createChallenge.bind(raw),
    redeemChallenge: raw.redeemChallenge.bind(raw),
    validateToken: raw.validateToken.bind(raw),
    cleanup: raw.cleanup.bind(raw),
  }
  const cap: CapLike = {
    createChallenge: vi.fn(async (conf?: { expiresMs?: number }) => original.createChallenge(conf)),
    redeemChallenge: vi.fn(async (payload: unknown) => original.redeemChallenge(payload)),
    validateToken: vi.fn(async (token: string) => original.validateToken(token)),
    cleanup: vi.fn(async () => original.cleanup()),
  }
  Object.assign(raw, cap)

  return { service, cookieCalls, cap }
}

describe('cap.service：ttl 按「秒」进、按 cap.js / Express 要的单位出', () => {
  it('challenge：ttl=3600 秒 ⇒ expiresMs = 3600000（≈60 分钟），不是 3600（=3.6 秒）', async () => {
    const { service, cap } = createService()
    const createChallengeSpy = cap.createChallenge.mockResolvedValue({
      challenge: {},
      token: 'seed-token',
      expires: 0,
    })

    await service.challenge()

    // `expiresMs` 在 cap.js 的类型里是可选字段：用 ?? -1 把它拉成确定的数字，
    // 这样"没传"和"传错"都会在同一条断言里红，而不是靠非空断言糊过去
    const [challengeCall] = createChallengeSpy.mock.calls
    const expiresMs = challengeCall?.[0]?.expiresMs ?? -1

    expect(expiresMs).toBe(SEED_TTL_MS)
    expect(expiresMs / 1000 / 60).toBe(60) // 手算：60 分钟
    // 旧写法 `expiresMs: config.ttl` ⇒ 3600（3.6 秒）。改回去这一行必红。
    expect(expiresMs).not.toBe(SEED_TTL_SECONDS)
  })

  it('redeem：cookie maxAge = 3600000 ms（≈60 分钟），与 challenge 的有效期同一换算', async () => {
    const { service, cookieCalls, cap } = createService()
    cap.redeemChallenge.mockResolvedValue({ success: true, token: 'deadbeef:cafebabe' })

    await service.redeem({} as never, {} as never)

    expect(cookieCalls).toHaveLength(1)
    expect(cookieCalls[0]?.key).toBe(WalnutAdminConstCookieKeys.CAPJS_TOKEN)
    expect(cookieCalls[0]?.value).toBe('deadbeef:cafebabe')
    expect(cookieCalls[0]?.options.maxAge).toBe(SEED_TTL_MS)
    expect((cookieCalls[0]?.options.maxAge ?? 0) / 1000 / 60).toBe(60)
    // 旧写法若把 ttl 当毫秒再乘 1000 ⇒ 3.6e9 ms（415 天）。改回去这一行必红。
    expect(cookieCalls[0]?.options.maxAge).not.toBe(SEED_TTL_SECONDS * 1000 * 1000)
  })

  it('实例构造后进程上不留 cap.js 自己的信号钩子（构造期那 4 个已被摘掉）', () => {
    const { service } = createService()

    expect(service.detachedHooks).toHaveLength(4)

    for (const hook of service.detachedHooks) {
      expect(process.listeners(hook.event)).not.toContain(hook.listener)
    }
  })

  it('beforeApplicationShutdown：await cap.js cleanup 之后才返回（关闭序列里落盘）', async () => {
    const { service, cap } = createService()

    let release: (() => void) | undefined
    let settled = false

    const cleanupSpy = cap.cleanup.mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        release = resolve
      })
    })
    const logSpy = vi
      .spyOn((service as unknown as { logger: { log: (msg: string) => void } }).logger, 'log')
      .mockImplementation(() => undefined)

    const hook = service.beforeApplicationShutdown('SIGTERM')
    void hook.then(() => {
      settled = true
    })

    await Promise.resolve()
    expect(cleanupSpy).toHaveBeenCalledTimes(1)
    // cleanup 还没完成 ⇒ 钩子也不能完成（证明是 await，不是「发出去就算」）
    expect(settled).toBe(false)

    release!()
    await hook
    expect(settled).toBe(true)
    expect(logSpy).toHaveBeenCalledTimes(1)
    expect(String(logSpy.mock.calls[0]?.[0])).toContain('signal=SIGTERM')

    logSpy.mockRestore()
  })

  it('beforeApplicationShutdown：cleanup 失败只记 error，不抛出（抛出去 Nest 会 process.exit(1)）', async () => {
    const { service, cap } = createService()
    cap.cleanup.mockRejectedValue(new Error('disk full'))
    const errorSpy = vi
      .spyOn((service as unknown as { logger: { error: (msg: string) => void } }).logger, 'error')
      .mockImplementation(() => undefined)

    await expect(service.beforeApplicationShutdown('SIGTERM')).resolves.toBeUndefined()
    expect(errorSpy).toHaveBeenCalledTimes(1)
    expect(String(errorSpy.mock.calls[0]?.[0])).toContain('disk full')

    errorSpy.mockRestore()
  })

  it('启动日志声明单实例前提（cap.js token 存本地文件，多副本必失败）', () => {
    const { service } = createService()
    const logger = (service as unknown as { logger: { warn: (msg: string) => void } }).logger
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)

    service.onModuleInit()

    expect(warnSpy).toHaveBeenCalledTimes(1)
    const message = warnSpy.mock.calls[0]?.[0]
    expect(message).toContain(WALNUT_ADMIN_CAP_TOKEN_STORE_PATH)
    expect(message).toContain('SINGLE instance')

    warnSpy.mockRestore()
  })

  it('validateToken 委托给当前实例的 cap 存储（Redis 模式失败向上抛由 guard fail-closed）', async () => {
    const { service, cap } = createService()
    cap.validateToken.mockResolvedValue({ success: true })

    await expect(service.validateToken('deadbeef:cafebabe')).resolves.toEqual({ success: true })
    expect(cap.validateToken).toHaveBeenCalledWith('deadbeef:cafebabe')
  })

  it('aUTH_CAP_TOKEN_STORE=redis：启动日志打印共享存储模式（不打印 token）', () => {
    process.env.AUTH_CAP_TOKEN_STORE = 'redis'
    try {
      const { service } = createService(SEED_CONFIG, {
        getClient: () => undefined,
      } as never)
      expect(service.getTokenStoreMode()).toBe('redis')
      const logger = (
        service as unknown as {
          logger: { log: (msg: string) => void; warn: (msg: string) => void }
        }
      ).logger
      const logSpy = vi.spyOn(logger, 'log').mockImplementation(() => undefined)
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)

      service.onModuleInit()

      expect(logSpy).toHaveBeenCalledOnce()
      expect(String(logSpy.mock.calls[0]?.[0])).toContain('shared Redis')
      expect(warnSpy).not.toHaveBeenCalled()

      logSpy.mockRestore()
      warnSpy.mockRestore()
    } finally {
      process.env.AUTH_CAP_TOKEN_STORE = 'file'
    }
  })
})

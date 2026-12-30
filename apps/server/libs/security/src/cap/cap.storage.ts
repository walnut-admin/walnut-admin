import { getWalnutAdminCacheKey } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { getProcessEnv } from '@walnut-server/const/app/env'

/** CAP Redis 存储所需的最小客户端面（node-redis 客户端结构兼容；便于单测替身） */
export interface ICapRedisStorageClient {
  readonly isOpen: boolean
  readonly isReady: boolean
  set: (key: string, value: string, options?: { PX?: number }) => Promise<unknown>
  getDel: (key: string) => Promise<string | null>
  del: (key: string) => Promise<number>
}

/**
 * CAP token 存储模式：`file` 仅单实例安全（cap.js 启动时把 tokensList 读入进程内存一次，
 * 共享持久卷也不能多副本安全）；`redis` 是唯一多副本模式（`AUTH_CAP_TOKEN_STORE` 显式开启）。
 * 失败语义 fail-closed：Redis 不可用/超时/未连接时抛出，绝不静默回退 file。
 * 超时语义：withTimeout 只限调用侧等待、不取消已发命令；GETDEL 非幂等，迟到执行仍可能消费
 * state（重试会撞缺失）；客户端 connectTimeout / command timeout / disableOfflineQueue 收窄窗口。
 */
export type CapTokenStoreMode = 'file' | 'redis'

export const CAP_TOKEN_STORE_MODES = ['file', 'redis'] as const

/** Redis 存储键的最大 TTL 上限（防止畸形 expires 写入长期键；cap.js token 本体 20min） */
export const CAP_REDIS_MAX_TTL_MS = 24 * 60 * 60 * 1000

/** 单次 Redis 存储操作的超时（fail-closed：不无限等待正在重连的连接） */
export const CAP_REDIS_OPERATION_TIMEOUT_MS = 2_000

export interface ICapChallengeData {
  challenge: { c: number; s: number; d: number }
  expires: number
}

export interface ICapStorageHooks {
  challenges: {
    store: (token: string, data: ICapChallengeData) => Promise<void>
    read: (token: string) => Promise<ICapChallengeData | null>
    delete: (token: string) => Promise<void>
    deleteExpired: () => Promise<void>
  }
  tokens: {
    store: (tokenKey: string, expires: number) => Promise<void>
    get: (tokenKey: string) => Promise<number | null>
    delete: (tokenKey: string) => Promise<void>
    deleteExpired: () => Promise<void>
  }
}

export interface ICapRedisStorageOptions {
  now?: () => number
  timeoutMs?: number
}

/** 解析 CAP 存储模式（纯函数；脏值在启动期被 validation 拒绝，这里保守回落 file） */
export function resolveCapTokenStoreMode(
  env: Record<string, string | undefined> = getProcessEnv(),
): CapTokenStoreMode {
  const raw = (env.AUTH_CAP_TOKEN_STORE ?? '').trim().toLowerCase()
  return raw === 'redis' ? 'redis' : 'file'
}

export function capChallengeStorageKey(token: string): string {
  return getWalnutAdminCacheKey(`${WalnutAdminConstAppCacheKeys.SECURITY_CAP_CHALLENGE}:${token}`)
}

export function capTokenStorageKey(tokenKey: string): string {
  return getWalnutAdminCacheKey(
    `${WalnutAdminConstAppCacheKeys.SECURITY_CAP_TOKEN_STORE}:${tokenKey}`,
  )
}

function boundedTtlMs(expires: number, now: number): number {
  const remaining = expires - now
  if (!Number.isFinite(remaining) || remaining <= 0) return 0
  return Math.min(Math.ceil(remaining), CAP_REDIS_MAX_TTL_MS)
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  let releaseTimeout: (() => void) | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve, reject) => {
        // 输掉 race 的超时 Promise 必须显式 settle：否则它（及 race 挂在它上面的 reaction）
        // 会作为 pending Promise 挂到 GC，泄漏检测会把它记成 PROMISE 泄漏。
        releaseTimeout = () => resolve(undefined as T)
        timer = setTimeout(
          () => reject(new Error('CAP Redis storage operation timeout')),
          timeoutMs,
        )
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    releaseTimeout?.()
  }
  // 注意：Promise.race 只丢弃落败 Promise 的调用方等待，底层 Redis 命令仍可能完成
  // （GETDEL 尤其非幂等）。不可以在超时后假设 state 未被消费而自动重放校验。
}

/**
 * cap.js storage hooks 的 Redis 适配器：
 * - challenges / tokens 带 TTL（绝对过期时刻双重校验）；过期 / ttl<=0 直接抛错；
 * - 挑战/令牌用 GETDEL 原子一次性消费（并发只有一方成功；超时/错误后重试可能撞缺失）；
 * - deleteExpired 为空实现；未连接/未就绪/超时/命令失败全部抛错（fail-closed）。
 */
export class CapRedisStorage implements ICapStorageHooks {
  readonly challenges: ICapStorageHooks['challenges']
  readonly tokens: ICapStorageHooks['tokens']

  private readonly now: () => number
  private readonly timeoutMs: number

  constructor(
    private readonly getClient: () => ICapRedisStorageClient | undefined,
    options: ICapRedisStorageOptions = {},
  ) {
    this.now = options.now ?? Date.now
    this.timeoutMs = options.timeoutMs ?? CAP_REDIS_OPERATION_TIMEOUT_MS

    this.challenges = {
      store: async (token, data) => this.storeChallenge(token, data),
      read: async (token) => this.readChallenge(token),
      delete: async (token) => this.deleteKey(capChallengeStorageKey(token)),
      deleteExpired: async () => undefined,
    }
    this.tokens = {
      store: async (tokenKey, expires) => this.storeToken(tokenKey, expires),
      get: async (tokenKey) => this.consumeToken(tokenKey),
      delete: async (tokenKey) => this.deleteKey(capTokenStorageKey(tokenKey)),
      deleteExpired: async () => undefined,
    }
  }

  private requireClient(): ICapRedisStorageClient {
    const client = this.getClient()
    if (client === undefined || !client.isOpen || !client.isReady) {
      throw new Error('CAP Redis storage unavailable: client not connected')
    }
    return client
  }

  private async run<T>(operation: (client: ICapRedisStorageClient) => Promise<T>): Promise<T> {
    const client = this.requireClient()
    return withTimeout(operation(client), this.timeoutMs)
  }

  private async storeChallenge(token: string, data: ICapChallengeData): Promise<void> {
    if (typeof token !== 'string' || token === '') {
      throw new Error('CAP Redis storage: invalid challenge token')
    }
    if (typeof data?.expires !== 'number' || !Number.isFinite(data.expires)) {
      throw new TypeError('CAP Redis storage: invalid challenge expiration')
    }
    const ttlMs = boundedTtlMs(data.expires, this.now())
    if (ttlMs <= 0) {
      throw new RangeError(
        'CAP Redis storage: challenge expiration is not in the future (ttl <= 0)',
      )
    }
    await this.run(async (client) =>
      client.set(capChallengeStorageKey(token), JSON.stringify(data), { PX: ttlMs }),
    )
  }

  private async readChallenge(token: string): Promise<ICapChallengeData | null> {
    if (typeof token !== 'string' || token === '') return null
    const raw = await this.run(async (client) => client.getDel(capChallengeStorageKey(token)))
    if (raw === null) return null
    try {
      const parsed = JSON.parse(raw) as ICapChallengeData
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        typeof parsed.expires !== 'number' ||
        !Number.isFinite(parsed.expires) ||
        parsed.expires <= this.now()
      ) {
        return null
      }
      return parsed
    } catch {
      return null
    }
  }

  private async storeToken(tokenKey: string, expires: number): Promise<void> {
    if (typeof tokenKey !== 'string' || tokenKey === '') {
      throw new Error('CAP Redis storage: invalid token key')
    }
    if (typeof expires !== 'number' || !Number.isFinite(expires)) {
      throw new TypeError('CAP Redis storage: invalid token expiration')
    }
    const ttlMs = boundedTtlMs(expires, this.now())
    if (ttlMs <= 0) {
      throw new RangeError('CAP Redis storage: token expiration is not in the future (ttl <= 0)')
    }
    await this.run(async (client) =>
      client.set(capTokenStorageKey(tokenKey), String(expires), { PX: ttlMs }),
    )
  }

  private async consumeToken(tokenKey: string): Promise<number | null> {
    if (typeof tokenKey !== 'string' || tokenKey === '') return null
    const raw = await this.run(async (client) => client.getDel(capTokenStorageKey(tokenKey)))
    if (raw === null) return null
    const expires = Number(raw)
    if (!Number.isFinite(expires) || expires <= this.now()) {
      return null
    }
    return expires
  }

  private async deleteKey(key: string): Promise<void> {
    await this.run(async (client) => client.del(key))
  }
}

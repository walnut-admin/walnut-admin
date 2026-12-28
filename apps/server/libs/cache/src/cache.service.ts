import type {
  IWalnutAdminCacheListFilter,
  IWalnutAdminCacheListRequest,
  IWalnutAdminCacheListRow,
} from './cache-list.types'
import { Injectable, Logger } from '@nestjs/common'
import { getProcessEnv } from '@walnut-server/const/app/env'
import { WalnutAdminExceptionCacheError } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import { AppDayjs } from '@walnut-server/utils/dayjs'
import { normalizeListPage } from '@walnut-server/utils/list-page'

import filter from 'lodash/filter.js'
import get from 'lodash/get.js'
import isNil from 'lodash/isNil.js'
import orderBy from 'lodash/orderBy.js'
import slice from 'lodash/slice.js'
import sizeof from 'object-sizeof'
import {
  isWalnutAdminCacheKeyProtected,
  WALNUT_ADMIN_CACHE_PROTECTED_TYPES,
} from './cache-protected'
import { AppTechRedisService } from './redis/redis.service'

interface WalnutAdminCacheContent<T = any> extends IWalnutAdminCacheOptions {
  v: T
}

// Note: IWalnutAdminCacheOptions is declared globally in this lib's types.d.ts

/** 取当前进程的键前缀：每次读 env，避免测试 setupFiles 与模块加载顺序耦合 */
function activeCachePrefix(fallback: string): string {
  const prefix = getProcessEnv().APP_CACHE_PREFIX?.trim()
  return prefix === undefined || prefix === '' ? fallback : prefix
}

// 辅助函数：去掉 key 的前缀，用于展示（前缀含末尾 `_`，与拼键同源）
function getDisplayKey(fullKey: string): string {
  return stripWalnutAdminCacheKey(fullKey)
}

/**
 * 去掉完整 Redis 键上的缓存前缀，回到「逻辑键」形态（监视页展示 / 前缀保护判定同用）。
 * 逻辑键本身就是完整键时原样返回。
 */
export function stripWalnutAdminCacheKey(fullKey: string): string {
  const cachePrefix = getWalnutAdminCacheKey('')
  if (fullKey.startsWith(cachePrefix)) {
    return fullKey.substring(cachePrefix.length)
  }
  return fullKey
}

/**
 * 当前生效的缓存键前缀（不含拼键用的末尾 `_`；默认 `WALNUT_CACHE`，`APP_CACHE_PREFIX` 覆盖）。
 * 给自带键形、但需要与缓存域同前缀隔离的模块复用（如限流存储的 `:THROTTLE:` 命名空间）。
 */
export function getWalnutAdminCachePrefix(): string {
  return activeCachePrefix('WALNUT_CACHE')
}

/**
 * 拼完整 Redis 键（`WALNUT_CACHE_` / `APP_CACHE_PREFIX` 前缀）。
 *
 * 导出给 login intent 等**自带键形**的模块复用：前缀逻辑只有这一份，不要在
 * QR / device 服务里复制 `WALNUT_CACHE_` 字面量。
 */
export function getWalnutAdminCacheKey(key: string) {
  // 默认前缀必须是字面量：apps/e2e/lib/server-consts.test.ts 解析这一行做「与 server
  // 真源一致」的防漂移断言（镜像常量 ServerCacheKey.PREFIX）；APP_CACHE_PREFIX 只做覆盖。
  const cachePrefix = 'WALNUT_CACHE'
  const effectivePrefix = activeCachePrefix(cachePrefix)
  return key.startsWith(effectivePrefix) ? key : `${effectivePrefix}_${key}`
}

/**
 * 内存分页 —— 入参先走共享正规化（`@walnut-server/utils/list-page`）。
 * 本链路是 Redis key 的内存 slice，不经过 `pg-list.builder`：`pageSize = 0` 会 `slice(start, start)` 静默返回空页，负数会把起点算成负值 —— 两者都只在这里收得住。
 * 常量与 DB 列表同一个真源，分层理由见该文件头（tech-base 不能反向依赖 tech-assemble）。
 */
function myPaginate<T>(array: T[], pageNum: number, pageSize: number) {
  const { skip, limit } = normalizeListPage({ page: pageNum, pageSize })
  return slice(array, skip, skip + limit)
}

/** 单值比较：Date / Dayjs / number / boolean 走值本身，其余按小写字符串比 */
function comparableOf(value: unknown): string | number | undefined {
  if (value === null || value === undefined) {
    return undefined
  }
  if (typeof value === 'number') {
    return value
  }
  if (typeof value === 'boolean') {
    return value ? 1 : 0
  }
  if (value instanceof Date) {
    return value.getTime()
  }
  // Dayjs / 其它对象：能 valueOf 成数字就按时间戳比
  const of = (value as { valueOf?: () => unknown }).valueOf?.()
  if (typeof of === 'number' && Number.isFinite(of)) {
    return of
  }
  if (typeof value === 'string') {
    return value.toLowerCase()
  }
  // 数组 / 普通对象：结构化序列化后比 —— String() 只会得到 '[object Object]'，
  // 不同对象会在 eq / in 里撞成同一个值（过滤值来自 JSON，不带循环引用）
  if (typeof value === 'object') {
    return JSON.stringify(value).toLowerCase()
  }
  // 剩余原始值（bigint / symbol）：自身有稳定的字符串形态
  if (typeof value === 'bigint' || typeof value === 'symbol') {
    return String(value).toLowerCase()
  }
  // 其余（function 等）：不可从 JSON 过滤值到达，也没有可比的业务语义，不参与匹配
  return undefined
}

/**
 * 内存过滤 —— 与 SQL 侧同一套**显式 op** 语义。
 * Redis key 列表没有列类型可裁决（行是 JS 对象），所以 op 的合法性靠调用方给对；
 * 这里只按 op 落语义：eq 等值 / like 子串 / in 命中 / range 闭开区间 / isNull 空值判定。
 * 与旧实现的行为差：旧版按 `typeof value` 猜（数字/布尔等值、其余子串），现在等值与子串由 op 显式区分，不再有猜测。
 */
function myFilter(
  array: IWalnutAdminCacheListRow[],
  filters: ReadonlyArray<IWalnutAdminCacheListFilter> | undefined,
) {
  // 先落到显式类型的局部量再遍历（不靠 Array.isArray 收窄：它会把 ReadonlyArray
  // 收窄成 any[]，每一项都变 any，lint 的 no-unsafe-* 会全红）
  const list: ReadonlyArray<IWalnutAdminCacheListFilter> = filters ?? []

  if (list.length === 0) {
    return array
  }

  return filter(array, (item) => {
    return list.every((f) => {
      const itemValue = get(item as unknown as Record<string, unknown>, f.field)

      if (f.op === 'isNull') {
        return (itemValue === null || itemValue === undefined) === (f.value !== false)
      }

      if (f.op === 'in') {
        const candidates: unknown[] = Array.isArray(f.value) ? f.value : []
        const target = comparableOf(itemValue)
        return candidates.some((candidate) => comparableOf(candidate) === target)
      }

      if (f.op === 'range') {
        if (!Array.isArray(f.value) || f.value.length !== 2) {
          return true
        }
        const current = comparableOf(itemValue)
        const start = comparableOf(f.value[0])
        const end = comparableOf(f.value[1])
        if (current === undefined || start === undefined || end === undefined) {
          return false
        }
        return current >= start && current < end
      }

      const current = comparableOf(itemValue)
      const expected = comparableOf(f.value)

      if (f.op === 'eq') {
        return current === expected
      }

      // like：子串匹配（不区分大小写）
      return String(current ?? '').includes(String(expected ?? ''))
    })
  })
}

@Injectable()
export class AppTechCacheService {
  private readonly logger = new Logger(AppTechCacheService.name)

  // 批量获取的批次大小
  private readonly BATCH_SIZE = 100

  constructor(private readonly redisService: AppTechRedisService) {}

  public get redis() {
    return this.redisService.getClient()
  }

  /**
   * Set cache with custom format
   */
  public async set<T = any>(key: string, value: T, options: IWalnutAdminCacheOptions) {
    const cacheKey = getWalnutAdminCacheKey(key)

    const ttl = options?.ttl ?? 0
    const val: WalnutAdminCacheContent<T> = {
      v: value,
      ttl,
      start: options?.start ?? Date.now(),
      t: options.t,
    }

    const serialized = JSON.stringify(val)

    if (ttl > 0) {
      await this.redis.setEx(cacheKey, ttl, serialized)
      this.logger.debug(`[CacheSet] | Key: ${cacheKey}, TTL: ${ttl}s`)
    } else {
      await this.redis.set(cacheKey, serialized)
      this.logger.debug(`[CacheSet] | Key: ${cacheKey}, No Expiration`)
    }
  }

  /**
   * Set cache only when the key does not exist — single-command `SET NX EX`.
   * 一次性语义（sign nonce）不能「GET 后 SET」两步做 ——并发同键会双双通过。这里把「判存在 + 写入」压成 Redis 单命令，返回 null 即已存在。
   * @returns true = 本次写入成功（键原本不存在）；false = 键已被占用
   */
  public async setIfAbsent<T = any>(
    key: string,
    value: T,
    options: IWalnutAdminCacheOptions,
  ): Promise<boolean> {
    const cacheKey = getWalnutAdminCacheKey(key)

    const ttl = options?.ttl ?? 0
    const val: WalnutAdminCacheContent<T> = {
      v: value,
      ttl,
      start: options?.start ?? Date.now(),
      t: options.t,
    }

    const serialized = JSON.stringify(val)

    const result =
      ttl > 0
        ? await this.redis.set(cacheKey, serialized, {
            condition: 'NX',
            expiration: { type: 'EX', value: ttl },
          })
        : await this.redis.set(cacheKey, serialized, { condition: 'NX' })

    this.logger.debug(`[CacheSetNx] | Key: ${cacheKey}, written: ${result !== null}`)

    return result !== null
  }

  /**
   * Delete cache key only when its stored value equals `expectedValue` —— Redis 内原子「读 → 比对 → 删」。
   * W2-A 修复批：cron 锁释放原先是 `get` → 比对 token → `del` 两步，两步之间若 TTL 到期、键被别的实例重新持有，`del` 会删掉对方的锁。这里用 EVAL 把比对与删除压成一次原子操作；比对的是解包后的 `v`（与 `set` / `setIfAbsent` 写入的 `{ v, ttl, start, t }` 包装对齐），不直接比 JSON 串，避免 `start` 时间戳干扰。
   * 直接 EVAL 而不经 `del`：也顺带消掉 `del` 对缺失键打的 `[CacheDel] | Cache Delete Target Missing` 噪声日志。
   * @returns true = 键存在且值匹配、已删除；false = 键不存在或值不匹配（未删）
   */
  public async deleteIfValue(key: string, expectedValue: string): Promise<boolean> {
    const cacheKey = getWalnutAdminCacheKey(key)

    const deleted = await this.redis.eval(
      `local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local ok, decoded = pcall(cjson.decode, raw)
if not ok or type(decoded) ~= 'table' then return 0 end
if decoded.v ~= ARGV[1] then return 0 end
return redis.call('DEL', KEYS[1])`,
      { keys: [cacheKey], arguments: [expectedValue] },
    )

    this.logger.debug(`[CacheDeleteIfValue] | Key: ${cacheKey}, deleted: ${deleted === 1}`)

    return deleted === 1
  }

  /**
   * 原子「读 + 删」：Redis `GETDEL`（单命令，读与删之间没有窗口）。
   *
   * （OTP）：验证码/一次性 ticket 的消费必须是原子的 —— 「GET 后 DEL」两步在并发
   * 同码时会双放行。返回解包后的 `v`（与 `set` 的 `{ v, ttl, start, t }` 包装对齐）。
   */
  public async take<T = any>(key: string): Promise<T | null> {
    const cacheKey = getWalnutAdminCacheKey(key)

    try {
      const raw = await this.redis.getDel(cacheKey)
      if (raw === null) {
        this.logger.debug(`[CacheTake] | Key not found: ${cacheKey}`)
        return null
      }

      const cache = JSON.parse(raw) as WalnutAdminCacheContent<T>
      this.logger.debug(`[CacheTake] | Key consumed: ${cacheKey}`)
      return cache.v
    } catch (error) {
      // 消费失败一律按「不可用」处理（fail-closed）：抛出去会把一次猜码变成 50000。
      this.logger.error(`[CacheTake] | Error consuming key: ${cacheKey}`, error)
      return null
    }
  }

  /**
   * 严格版 GETDEL 消费：仅键缺失返回 null；Redis 错误 / 损坏 JSON 抛 50002 CacheError。
   * 供 OPAQUE 区分 state 缺失（40103）与基础设施故障（fail-closed）；通用 take() 语义不变。
   * GETDEL 不可撤回：超时后服务端仍可能已消费，调用方不得假设未消费而自动重放。
   */
  public async takeStrict<T = any>(key: string): Promise<T | null> {
    const cacheKey = getWalnutAdminCacheKey(key)

    let raw: string | null
    try {
      raw = await this.redis.getDel(cacheKey)
    } catch (error) {
      this.logger.error(`[CacheTakeStrict] | Redis error consuming key: ${cacheKey}`, error)
      throw new WalnutAdminExceptionCacheError()
    }

    if (raw === null) {
      this.logger.debug(`[CacheTakeStrict] | Key not found: ${cacheKey}`)
      return null
    }

    try {
      const cache = JSON.parse(raw) as WalnutAdminCacheContent<T>
      this.logger.debug(`[CacheTakeStrict] | Key consumed: ${cacheKey}`)
      return cache.v
    } catch (error) {
      this.logger.error(`[CacheTakeStrict] | Corrupt cache payload: ${cacheKey}`, error)
      throw new WalnutAdminExceptionCacheError()
    }
  }

  /**
   * 原子「比对 + 失败计数 + 命中即删」—— 验证码消费的核心。
   * 语义（单个 Lua 脚本内完成，所有分支都在 Redis 侧串行）：
   * 主键不存在 → `missing`（码过期/未发送/已消费）；失败次数已达上限 → 删除主键并返回 `locked`；值匹配 → 删除主键 + 计数键，返回 `ok`（同一码只能成功一次）；值不匹配 → 计数 +1（首次写入时设置 TTL），达到上限当次即删码并返回 `locked`，否则 `mismatch`。
   * 计数键本身不包 JSON（纯整数），与 `incr` / `getNumber` 同口径。
   */
  public async takeIfValueWithAttempts(
    key: string,
    expectedValue: string,
    options: { attemptsKey: string; maxAttempts: number; ttl: number },
  ): Promise<'ok' | 'mismatch' | 'locked' | 'missing'> {
    const cacheKey = getWalnutAdminCacheKey(key)
    const attemptsKey = getWalnutAdminCacheKey(options.attemptsKey)

    const status = await this.redis.eval(
      `local raw = redis.call('GET', KEYS[1])
if not raw then return 'missing' end
local ok, decoded = pcall(cjson.decode, raw)
local stored = raw
if ok and type(decoded) == 'table' then stored = decoded.v end
local attempts = tonumber(redis.call('GET', KEYS[2]) or '0')
local maxAttempts = tonumber(ARGV[2])
if attempts >= maxAttempts then
  redis.call('DEL', KEYS[1])
  return 'locked'
end
if tostring(stored) == ARGV[1] then
  redis.call('DEL', KEYS[1])
  redis.call('DEL', KEYS[2])
  return 'ok'
end
attempts = redis.call('INCR', KEYS[2])
if attempts == 1 then redis.call('EXPIRE', KEYS[2], ARGV[3]) end
if attempts >= maxAttempts then
  redis.call('DEL', KEYS[1])
  return 'locked'
end
return 'mismatch'`,
      {
        keys: [cacheKey, attemptsKey],
        arguments: [expectedValue, String(options.maxAttempts), String(options.ttl)],
      },
    )

    this.logger.debug(
      `[CacheTakeIfValue] | Key: ${cacheKey}, status: ${String(status)}, maxAttempts: ${options.maxAttempts}`,
    )

    return status as 'ok' | 'mismatch' | 'locked' | 'missing'
  }

  /**
   * 原子认领单调递增计数（Lua）—— TOTP 时间步防重放的 Redis 侧 CAS。
   * 语义：键不存在 → 写入 `value` + TTL → 成功；键存在且 `value > 当前值` → 覆盖 + 刷新 TTL → 成功；
   * `value <= 当前值` → 拒绝（重放 / 乱序旧步）且不刷新 TTL；存量值损坏（非数字）同样拒绝（fail-closed）。
   * 异常**不吞**：调用方必须把 Redis 不可用当成验证失败（不能放行未经防重放校验的验证码）。
   */
  public async claimIncreasingCounter(
    key: string,
    value: number,
    ttlSeconds: number,
  ): Promise<boolean> {
    if (!Number.isSafeInteger(value) || !Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
      throw new RangeError('[CacheClaimIncreasingCounter] invalid value or ttl')
    }

    const cacheKey = getWalnutAdminCacheKey(key)
    const claimed = await this.redis.eval(
      `local current = redis.call('GET', KEYS[1])
if current then
  local parsed = tonumber(current)
  if not parsed or tonumber(ARGV[1]) <= parsed then return 0 end
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
return 1`,
      { keys: [cacheKey], arguments: [String(value), String(ttlSeconds)] },
    )

    this.logger.debug(`[CacheClaimIncreasingCounter] | Key: ${cacheKey}, claimed: ${claimed === 1}`)
    return claimed === 1
  }

  /**
   * 读一个纯整数键（不包 JSON）。缺失返回 0 —— 授权版本号「未写过」即初始版本 0。
   */
  public async getNumber(key: string): Promise<number> {
    const cacheKey = getWalnutAdminCacheKey(key)
    const raw = await this.redis.get(cacheKey)
    if (raw === null) {
      return 0
    }
    const value = Number(raw)
    return Number.isFinite(value) ? value : 0
  }

  /**
   * 原子自增一个纯整数键；首次写入（值为 1）时设置 TTL（传 0/不传则永久）。
   *
   * （安全复审）：INCR + EXPIRE 放同一个 Lua 脚本，避免两步之间进程崩溃/连接断开
   * 导致计数键无 TTL（永久锁定）。
   */
  public async incr(key: string, ttl = 0): Promise<number> {
    const cacheKey = getWalnutAdminCacheKey(key)
    if (ttl <= 0) {
      return this.redis.incr(cacheKey)
    }

    return this.redis.eval(
      `local value = redis.call('INCR', KEYS[1])
if value == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return value`,
      { keys: [cacheKey], arguments: [String(ttl)] },
    ) as Promise<number>
  }

  /**
   * Get cache value
   */
  public async get<T = any>(key: string): Promise<T | null> {
    const cacheKey = getWalnutAdminCacheKey(key)

    try {
      const cached = await this.redis.get(cacheKey)

      if (isNil(cached)) {
        this.logger.debug(`[CacheGet] | Key not found: ${cacheKey}`)
        return null
      }

      const cache = JSON.parse(cached) as WalnutAdminCacheContent<T>
      this.logger.debug(`[CacheGet] | Key: ${cacheKey}, Retrieved value only`)
      return cache.v
    } catch (error) {
      this.logger.error(`[CacheGet] | Error retrieving key: ${cacheKey}`, error)
      return null
    }
  }

  /**
   * Get whole cache content
   */
  public async getWholeCache<T = any>(key: string): Promise<WalnutAdminCacheContent<T> | null> {
    const cacheKey = getWalnutAdminCacheKey(key)

    try {
      const cached = await this.redis.get(cacheKey)

      if (isNil(cached)) {
        this.logger.debug(`[CacheGet Whole] | Key not found: ${cacheKey}`)
        return null
      }

      const parsed = JSON.parse(cached) as WalnutAdminCacheContent<T>
      this.logger.debug(`[CacheGet Whole] | Key: ${cacheKey}, Retrieved with metadata`)
      return parsed
    } catch (error) {
      this.logger.error(`[CacheGet Whole] | Error retrieving key: ${cacheKey}`, error)
      return null
    }
  }

  /**
   * Delete cache by key and return how many keys were actually removed.
   * 一次性消费语义（OAuth state nonce）专用：`del` 返回旧值（不存在时也为 null，无法区分「删了」与「本来就没有」），消费方需要 Redis DEL 的计数做「先到先得」判定。键前缀与 `del` 同源。
   */
  public async delAndCount(key: string): Promise<number> {
    try {
      return await this.redis.del(getWalnutAdminCacheKey(key))
    } catch (error) {
      // F5：Redis 异常不向上抛 —— 消费方（OAuth state 一次性校验）把 0 当作
      // 「消费失败」走受控 40000，而不是 50000 未受控兜底。
      this.logger.error(`[CacheDelAndCount] failed: ${getWalnutAdminCacheKey(key)}`, error)
      return 0
    }
  }

  /**
   * Delete cache by key
   */
  public async del<T = any>(key: string): Promise<T | null> {
    const cacheKey = getWalnutAdminCacheKey(key)
    const target = await this.get<T>(key)

    // T 为泛型（默认 any）：`!target` 是既有的「falsy 即缺失」语义；typescript-eslint 不检查
    // type parameter，Oxlint 的 strict-boolean-expressions 会报 union truthiness，故显式豁免。
    // oxlint-disable-next-line typescript/strict-boolean-expressions
    if (!target) {
      this.logger.log(`[CacheDel] | Cache Delete Target Missing: ${cacheKey}`)
    }

    const deleted = await this.redis.del(cacheKey)

    if (deleted > 0) {
      this.logger.debug(`[CacheDel] | Key deleted: ${cacheKey}`)
    }

    return target
  }

  /**
   * 单条删除入口的防呆 —— 监控 API 的 `monitor cache delete` 专用。
   * 拒绝：缓存信封 `t` 属受保护类型（built-in / auth / system），或逻辑键落在受保护前缀
   * （`AUTH:*` 是认证/授权运行态，含版本号、世代与流程票据，运维清缓存不得误删）；`clear()` 共用同一集合。
   * 为什么不塞进 `del()`：`del()` 是内部服务的合法删除通道，登录状态机也要删这些键。
   */
  public async assertDeletable(key: string): Promise<void> {
    if (isWalnutAdminCacheKeyProtected(key)) {
      throw new WalnutAdminExceptionRequestDataError(
        `cache key prefix "${key.split(':').slice(0, 2).join(':')}:" is protected from monitor clear/single delete`,
      )
    }

    const cached = await this.getWholeCache(key)

    if (cached !== null && WALNUT_ADMIN_CACHE_PROTECTED_TYPES.has(cached.t)) {
      throw new WalnutAdminExceptionRequestDataError(
        `cache type "${cached.t}" is protected from monitor clear/single delete`,
      )
    }
  }

  /**
   * Scan keys by logical pattern **without deleting**（如 `AUTH:SESSIONS:<user>:<device>:*`）。
   * 返回的是**全量键**（含当前缓存前缀）—— `get` / `del` 的键归一逻辑对「已经带前缀」
   * 的键原样透传，调用方可拿返回值继续走同一套读写 API。
   * 与 `delByPattern` 同款 scanIterator 摊平：node-redis v5 按批产出 `string[]`。
   */
  public async keysByPattern(pattern: string): Promise<string[]> {
    const cachePattern = getWalnutAdminCacheKey(pattern)
    const matchedKeys: string[] = []

    for await (const key of this.redis.scanIterator({
      MATCH: cachePattern,
      COUNT: this.BATCH_SIZE,
    })) {
      const keysOfBatch = Array.isArray(key) ? key : [key]
      matchedKeys.push(...keysOfBatch.filter((item): item is string => typeof item === 'string'))
    }

    return matchedKeys
  }

  /**
   * Delete cache by pattern (supports wildcards like a:b:*)
   * @param pattern - Pattern with wildcard support, e.g., 'USER:*', 'SESSION:123:*'
   * @returns Array of deleted keys
   */
  public async delByPattern(pattern: string): Promise<string[]> {
    const cachePattern = getWalnutAdminCacheKey(pattern)
    const matchedKeys: string[] = []

    this.logger.log(`[CacheDelPattern] | Starting deletion for pattern: ${pattern}`)

    // 修复：node-redis v5 的 scanIterator **按批产出 `string[]`**（含空批），旧实现 `Array.isArray(key) ? key[0] : key` 既丢批内其余键、又把空批
    // 变成 `undefined` 混进删除数组 —— 最终 `del` 抛 "must be of type string" 被
    // after-commit 钩子吞掉，会话键因此残留。这里摊平批次并用 unlink 展开删除。
    const batch: string[] = []
    for await (const key of this.redis.scanIterator({
      MATCH: cachePattern,
      COUNT: this.BATCH_SIZE,
    })) {
      const keysOfBatch = Array.isArray(key) ? key : [key]
      batch.push(...keysOfBatch.filter((item): item is string => typeof item === 'string'))

      if (batch.length >= this.BATCH_SIZE) {
        await this.redis.unlink(batch)
        this.logger.debug(`[CacheDelPattern] | Batch deleted ${batch.length} keys`)
        matchedKeys.push(...batch)
        batch.length = 0 // 清空 batch
      }
    }

    // 处理剩余的 key
    if (batch.length > 0) {
      await this.redis.unlink(batch)
      matchedKeys.push(...batch)
    }

    this.logger.log(
      `[CacheDelPattern] | Total deleted ${matchedKeys.length} keys matching pattern: ${pattern}`,
    )

    return matchedKeys
  }

  /**
   * Touch cache TTL (not change value, only expire)
   *
   * @param cacheKey cache key
   * @param ttl seconds
   */
  public async expire<T = any>(cacheKey: string, ttl: number): Promise<boolean> {
    const fullKey = getWalnutAdminCacheKey(cacheKey)

    // 获取当前缓存内容
    const cached = await this.getWholeCache<T>(fullKey)

    if (!cached) {
      this.logger.warn(`[CacheExpire] | Cache not found: ${fullKey}`)
      return false
    }

    try {
      // 解析并更新 ttl 字段
      cached.ttl = ttl

      // 使用 SET 和 EXPIRE 的组合，或者直接用 SETEX
      const serialized = JSON.stringify(cached)

      if (ttl > 0) {
        await this.redis.setEx(fullKey, ttl, serialized)
      } else {
        // ttl = 0 表示永不过期
        await this.redis.set(fullKey, serialized)
        await this.redis.persist(fullKey) // 移除过期时间
      }

      this.logger.debug(`[CacheExpire] | Updated TTL for key: ${fullKey}, TTL: ${ttl}s`)
      return true
    } catch (error) {
      this.logger.error(`[CacheExpire] | Error updating TTL for key: ${fullKey}`, error)
      return false
    }
  }

  /**
   * Get all cache keys
   */
  public async getAllKeys(): Promise<string[]> {
    const keys: string[] = []
    const pattern = `${getWalnutAdminCacheKey('')}*`

    this.logger.debug(`[CacheGetAllKeys] | Scanning keys with pattern: ${pattern}`)

    for await (const key of this.redis.scanIterator({
      MATCH: pattern,
      COUNT: 100,
    })) {
      if (Array.isArray(key)) {
        keys.push(...key)
      } else {
        keys.push(key)
      }
    }

    this.logger.debug(`[CacheGetAllKeys] | Found ${keys.length} keys`)
    return keys
  }

  /**
   * 获取所有缓存数据（已优化：使用 MGET 批量获取）
   */
  private async getAllCacheData(): Promise<{ [key: string]: WalnutAdminCacheContent }> {
    const allCaches: { [key: string]: WalnutAdminCacheContent } = {}
    const keysBatch: string[] = []
    const pattern = `${getWalnutAdminCacheKey('')}*`

    this.logger.debug(`[CacheGetAllData] | Starting optimized batch scan`)

    // 使用 scanIterator 遍历 key
    for await (const key of this.redis.scanIterator({
      MATCH: pattern,
      COUNT: this.BATCH_SIZE,
    })) {
      // F-27：node-redis v5 的 scanIterator **按批产出 `string[]`**（含空批，见
      // delByPattern 的同款注释）—— 旧实现在摊平**之前**对 `key` 调 `includes('BULL')`：
      // 数组的 includes 是「整元素全等」判断，永远不会命中 ⇒ Bull 队列键混进 MGET，缓存监控页与日志失真。这里先摊平成单个 key，再逐键过滤。
      const keysOfBatch = Array.isArray(key) ? key : [key]

      // 1. 在获取阶段就过滤掉不需要的 Bull 队列键，减少后续 MGET 的压力
      const nonBullKeys = keysOfBatch.filter(
        (item) => typeof item === 'string' && !item.includes('BULL'),
      )

      keysBatch.push(...nonBullKeys)

      // 2. 凑够一批就进行 MGET
      if (keysBatch.length >= this.BATCH_SIZE) {
        await this.fillCacheData(keysBatch, allCaches)
        keysBatch.length = 0 // 清空数组
      }
    }

    // 3. 处理剩余不足一批的 key
    if (keysBatch.length > 0) {
      await this.fillCacheData(keysBatch, allCaches)
    }

    this.logger.debug(
      `[CacheGetAllData] | Retrieved ${Object.keys(allCaches).length} valid cache entries`,
    )
    return allCaches
  }

  /**
   * 辅助方法：批量获取 key 对应的值并填充到 result 对象中
   */
  private async fillCacheData(keys: string[], result: { [key: string]: WalnutAdminCacheContent }) {
    if (keys.length === 0) return

    // 使用 mget 一次性获取多个值
    const values = await this.redis.mGet(keys)

    for (const [i, k] of keys.entries()) {
      const v = values[i]

      if (v !== null && v !== undefined) {
        try {
          result[k] = JSON.parse(v) as WalnutAdminCacheContent
        } catch (error) {
          this.logger.warn(`[CacheGetAllData] | Failed to parse key: ${k}`, error)
          // 可以在这里选择删除损坏的 key: await this.redis.del(k)
        }
      }
    }
  }

  /**
   * Clear all non-protected caches
   */
  public async clear() {
    const allCachedData = await this.getAllCacheData()

    this.logger.log(`[CacheClear] | Starting cache clear operation`)

    // 获取所有需要删除的 key（保护集与单条删除共用：cache-protected.ts）。
    // 前缀保护对完整 Redis 键生效：先剥 `WALNUT_CACHE_` 前缀再判 `AUTH:*`。
    const keysToDelete = Object.entries(allCachedData)
      .filter(
        ([k, v]) =>
          !WALNUT_ADMIN_CACHE_PROTECTED_TYPES.has(v.t) &&
          !isWalnutAdminCacheKeyProtected(stripWalnutAdminCacheKey(k)),
      )
      .map(([k]) => k)

    if (keysToDelete.length === 0) {
      this.logger.log('[CacheClear] | No keys to delete')
      return false
    }

    // 分批删除，避免一次性删除太多导致 Redis 阻塞
    const deletedCount = await this.deleteKeysInBatch(keysToDelete)

    this.logger.log(`[CacheClear] | Cleared ${deletedCount} cache entries`)

    if (deletedCount !== keysToDelete.length) {
      this.logger.error(
        `[CacheClear] | Failed to delete ${keysToDelete.length - deletedCount} keys`,
      )
      return false
    }

    return true
  }

  /**
   * 辅助方法：分批删除 key
   */
  private async deleteKeysInBatch(keys: string[]): Promise<number> {
    let deletedCount = 0
    for (let i = 0; i < keys.length; i += this.BATCH_SIZE) {
      const batch = keys.slice(i, i + this.BATCH_SIZE)
      // node-redis v5：DEL/UNLINK 收「单键或键数组」，空数组会撞 rest-args 编码
      if (batch.length === 0) continue
      const count = await this.redis.unlink(batch)
      deletedCount += count
    }
    return deletedCount
  }

  /**
   * List caches with pagination and filtering
   *
   * 入参/出参收结构类型（IWalnutAdminCacheListRequest / Row）：app 侧的
   * AppMonitorCacheDTOListRequest 与 AppMonitorCacheDTO 逐字段同型，结构兼容。
   */
  public async list(
    payload: IWalnutAdminCacheListRequest,
  ): Promise<{ data: IWalnutAdminCacheListRow[]; total: number }> {
    const allCachedData = await this.getAllCacheData()

    const { sort, filters } = payload

    const page = normalizeListPage(payload.page)

    this.logger.debug(
      `[CacheList] | Listing caches - Page: ${page.page}, PageSize: ${page.pageSize}`,
    )

    let cachedArrayData: IWalnutAdminCacheListRow[] = []

    // format into array
    Object.entries(allCachedData).forEach(([key, value]) => {
      if (isNil(value)) {
        return
      }
      const startTime = AppDayjs(value.start)
      const expireTime = !isNil(value.ttl) ? startTime.add(value.ttl, 'second') : null

      cachedArrayData.push({
        // 稳定派生 id（契约收口 C2）：全量 Redis key 是行身份（唯一），
        // 展示键（去前缀）留给 key 列（见 AppMonitorCacheDTO.id 的语义说明）
        id: key,
        // 使用去除前缀后的 key，前端展示更友好
        key: getDisplayKey(key),
        valueBytes: sizeof(value.v),
        expire: !isNil(value.ttl) ? value.ttl : 0,
        type: value.t,
        startTime,
        expireTime,
      })
    })

    cachedArrayData = cachedArrayData.filter(Boolean)

    // sort
    if (sort.length && sort.length !== 0) {
      cachedArrayData = orderBy(
        cachedArrayData,
        sort.map((s) => s.field),
        sort.map((s) => (s.order === 'ascend' ? 'asc' : 'desc')),
      )
    }

    // filter（显式 filters，不再是 query 对象）
    cachedArrayData = myFilter(cachedArrayData, filters)

    const total = cachedArrayData.length

    // page
    cachedArrayData = myPaginate(cachedArrayData, page.page, page.pageSize)

    this.logger.debug(`[CacheList] | Returned ${cachedArrayData.length} of ${total} total entries`)

    return {
      data: cachedArrayData,
      total,
    }
  }
}

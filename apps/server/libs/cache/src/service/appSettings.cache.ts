import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { Injectable, Logger, Optional } from '@nestjs/common'
import { OnEvent } from '@nestjs/event-emitter'
import {
  IWalnutAdminConstAppSettingKeys,
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
  WalnutAdminConstAppSettingKeys,
} from '@walnut-server/const/app/cache'
import { WalnutAdminConstCapTtlDefaultSeconds } from '@walnut-server/const/app/cap'
import { WalnutAdminConstAppEvent } from '@walnut-server/const/app/event'
import {
  IWalnutAdminConstAppSettingAuthEmailKeys,
  IWalnutAdminConstAppSettingAuthOAuthGiteeKeys,
  IWalnutAdminConstAppSettingAuthOAuthGitHubKeys,
  IWalnutAdminConstAppSettingAuthOAuthGoogleKeys,
  IWalnutAdminConstAppSettingAuthOpaqueKeys,
  IWalnutAdminConstAppSettingAuthSmsKeys,
  IWalnutAdminConstAppSettingAuthWechatKeys,
  IWalnutAdminConstAppSettingCapJSKeys,
  IWalnutAdminConstAppSettingForceQuit,
  IWalnutAdminConstAppSettingFunctionalFrontendKeys,
  IWalnutAdminConstAppSettingFunctionalFrontendScopeKeys,
  IWalnutAdminConstAppSettingFunctionalRoleKeys,
  IWalnutAdminConstAppSettingMfaKeys,
  WalnutAdminConstAppSettingForceQuitStrategy,
  WalnutAdminConstAppSettingScopeType,
} from '@walnut-server/const/app/setting'
import { AuthEventBusService } from '@walnut-server/observability'

import { IWalnutAdminConstRoleMode, WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { Recordable } from 'easy-fns-ts'
import { AppTechCacheService, getWalnutAdminCacheKey } from '../cache.service'

/**
 * 进程内 memo 的最长寿命（兜底窗口）：事件总线 at-most-once，且断线/关闭期间
 * 可能漏掉失效消息；短 TTL 保证跨实例最多短暂陈旧，不会长期漂移。
 */
export const APP_SETTINGS_MEMO_TTL_MS = 60_000

/** 投影串行锁（分布式，跨实例共享）：extract 全表投影与 Policy Center 单键投影同锁 */
export const APP_SETTINGS_PROJECTION_LOCK_KEY = 'APP_SETTING:PROJECTION_LOCK'
/** 投影锁 TTL（秒）：远大于一次 DB 读取 + Redis 写入耗时；崩溃后自动过期 */
export const APP_SETTINGS_PROJECTION_LOCK_TTL_SECONDS = 30
/** 等待其他实例释放投影锁的最长时间（毫秒） */
export const APP_SETTINGS_PROJECTION_LOCK_WAIT_MS = 10_000

const PROJECTION_LOCK_RETRY_MS = 50

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function matchesFieldShape(expected: unknown, actual: unknown): boolean {
  if (Array.isArray(expected)) {
    return Array.isArray(actual)
  }
  if (isPlainRecord(expected)) {
    return isPlainRecord(actual)
  }
  if (typeof expected === 'number') {
    if (typeof actual === 'number') return Number.isFinite(actual)
    // 兼容历史设置行：数字字段可能以数字字符串存储（如前端功能开关 '1'）；消费方用 + 归一。
    return typeof actual === 'string' && actual.trim() !== '' && Number.isFinite(Number(actual))
  }
  if (typeof expected === 'string') {
    return typeof actual === 'string'
  }
  if (typeof expected === 'boolean') {
    return typeof actual === 'boolean'
  }
  return actual !== undefined
}

/**
 * 历史设置行允许缺省的可选字段（缺失时按 failClosed 默认值补齐，不算坏形状）：
 * email/phone 旧 JSON 行没有 `dailyLimit`，语义为 0（不限）。
 */
const OPTIONAL_SETTING_FIELDS_BY_KEY: Partial<
  Record<IWalnutAdminConstAppSettingKeys, readonly string[]>
> = {
  [WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL]: ['dailyLimit'],
  [WalnutAdminConstAppSettingKeys.APP_AUTH_PHONE]: ['dailyLimit'],
}

/**
 * 按 fail-closed 默认值的形状校验解析结果：要求是相同容器类型、对象包含全部预期字段且
 * 字段类型匹配（允许额外字段，兼容旧行遗留的 adminSignup 等）；历史可选字段缺失时用
 * failClosed 默认值补齐。数组要求全部为字符串（本服务所有数组型设置均为字符串列表）。
 * 返回 null = 形状/类型非法，调用方必须回落 failClosed 默认值。
 */
function coerceSettingShape(
  key: IWalnutAdminConstAppSettingKeys,
  defaultValue: unknown,
  value: unknown,
): { value: unknown } | null {
  if (Array.isArray(defaultValue)) {
    return Array.isArray(value) && value.every((item) => typeof item === 'string')
      ? { value }
      : null
  }
  if (isPlainRecord(defaultValue)) {
    if (!isPlainRecord(value)) return null
    const optional = new Set(OPTIONAL_SETTING_FIELDS_BY_KEY[key] ?? [])
    const normalized: Record<string, unknown> = { ...value }
    for (const field of Object.keys(defaultValue)) {
      if (Object.hasOwn(value, field)) {
        if (!matchesFieldShape(defaultValue[field], value[field])) return null
      } else if (optional.has(field)) {
        normalized[field] = defaultValue[field]
      } else {
        return null
      }
    }
    return { value: normalized }
  }
  return matchesFieldShape(defaultValue, value) ? { value } : null
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

@Injectable()
export class AppTechCacheAppSettingsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AppTechCacheAppSettingsService.name)

  private memoAt: number | null = null
  private unregisterReconnect: (() => void) | null = null

  constructor(
    private readonly cacheService: AppTechCacheService,
    // @Optional：纯单测 / 最小上下文可不装总线；装配后由总线统一本地 + 跨实例失效。
    @Optional() private readonly eventBus?: AuthEventBusService,
  ) {}

  onModuleInit(): void {
    this.unregisterReconnect =
      this.eventBus?.registerReconnectHandler(() => {
        // 重连兜底：清 memo 并重新回源 Redis（若有未修复的投影失败，overlay 仍保持关闭）
        this.invalidateAppSettingsMemo()
      }) ?? null
  }

  onModuleDestroy(): void {
    this.unregisterReconnect?.()
    this.unregisterReconnect = null
  }

  /*
   * L3 进程内 memo + 跨实例失效：memo 命中省 Redis GET / JSON.parse。
   * - 写路径收口 setAppSettings：写 Redis 后清本进程 memo 并广播 app.setting.changed；
   *   监控台直删缓存走同一通道。
   * - 总线 at-most-once / 断线由重连回调 + 60s TTL 兜底（最多短暂陈旧）。
   * - null 不入 memo（Redis 清空/未预热可自愈）。
   * LINK: apps/docs/src/zh-CN/content/backend/modules/system-data.md
   */
  private appSettingsMemo: typeof WalnutAdminConstAppSettingKeys | null = null
  private readonly settingMemo = new Map<IWalnutAdminConstAppSettingKeys, unknown>()
  /**
   * 投影写入失败后的本进程 fail-closed overlay：即使 Redis 仍留着旧的宽松值（写失败
   * 但读可用），getter / getAppSettings / guard 也立刻看到 failClosedValue。
   * 正常写路径（merge/set 成功）或新策略投影成功后清除对应 key。
   */
  private readonly failClosedOverlay = new Map<string, unknown>()

  private ensureMemoFresh(now = Date.now()): void {
    if (this.memoAt !== null && now - this.memoAt > APP_SETTINGS_MEMO_TTL_MS) {
      this.invalidateAppSettingsMemo()
    }
  }

  private invalidateAppSettingsMemo() {
    this.appSettingsMemo = null
    this.settingMemo.clear()
    this.memoAt = null
  }

  private overlaySnapshot(): Record<string, string> {
    const snapshot: Record<string, string> = {}
    for (const [key, value] of this.failClosedOverlay) {
      snapshot[key] = JSON.stringify(value === undefined ? null : value)
    }
    return snapshot
  }

  /**
   * 跨实例失效（本地事件总线监听）：清本进程 memo，下一次读回源 Redis。
   * 若事件携带 `failClosed` overlay（投影重试耗尽后的失效广播），同步在本进程生效。
   */
  @OnEvent(WalnutAdminConstAppEvent.APP_SETTING_CHANGED)
  public handleAppSettingChanged(payload?: unknown): void {
    if (isPlainRecord(payload) && isPlainRecord(payload.failClosed)) {
      for (const [key, value] of Object.entries(payload.failClosed)) {
        this.failClosedOverlay.set(key, value)
      }
    }
    this.invalidateAppSettingsMemo()
  }

  /**
   * 供「绕过 setAppSettings 直删 Redis」的外部通道做防御性失效（当前消费方：
   * 监控台按 key 删缓存）。无条件清本地 memo 并广播其他实例；重建成本只是一次 Redis GET。
   */
  public invalidateMemoForExternalCacheRemoval() {
    this.failClosedOverlay.clear()
    this.invalidateAppSettingsMemo()
    this.eventBus?.emit('app.setting.changed', { keys: [] })
  }

  /** 进程内投影写串行队列（配合 Redis 分布式锁；无锁句柄的测试仍有进程内串行） */
  private projectionTail: Promise<void> = Promise.resolve()
  private readonly projectionLockContext = new AsyncLocalStorage<boolean>()

  private async runLocalSerializedProjection<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.projectionTail.then(fn, fn)
    this.projectionTail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private async acquireDistributedProjectionLock(): Promise<() => Promise<void>> {
    const cache = this.cacheService as AppTechCacheService & {
      setIfAbsent?: (
        key: string,
        value: unknown,
        options: IWalnutAdminCacheOptions,
      ) => Promise<boolean>
      deleteIfValue?: (key: string, expectedValue: string) => Promise<boolean>
    }
    if (typeof cache.setIfAbsent !== 'function' || typeof cache.deleteIfValue !== 'function') {
      return async () => undefined
    }

    const token = randomUUID()
    const deadline = Date.now() + APP_SETTINGS_PROJECTION_LOCK_WAIT_MS
    while (true) {
      let acquired = false
      try {
        acquired = await cache.setIfAbsent(APP_SETTINGS_PROJECTION_LOCK_KEY, token, {
          ttl: APP_SETTINGS_PROJECTION_LOCK_TTL_SECONDS,
          t: WalnutAdminConstAppCacheType.BUILT_IN,
        })
      } catch (error) {
        // Redis 故障：本地串行仍生效；写路径本身也会失败并由上层 fail-closed 收口。
        this.logger.warn(
          `[AppSettings] projection lock acquire failed; continuing with in-process serialization: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
        return async () => undefined
      }

      if (acquired) {
        return async () => {
          try {
            await cache.deleteIfValue?.(APP_SETTINGS_PROJECTION_LOCK_KEY, token)
          } catch (error) {
            this.logger.warn(
              `[AppSettings] projection lock release failed; waiting for TTL: ${
                error instanceof Error ? error.message : String(error)
              }`,
            )
          }
        }
      }

      if (Date.now() >= deadline) {
        throw new Error(
          `[AppSettings] projection lock acquire timed out after ${APP_SETTINGS_PROJECTION_LOCK_WAIT_MS}ms`,
        )
      }
      await sleep(PROJECTION_LOCK_RETRY_MS)
    }
  }

  /**
   * 投影串行化（可重入）：同进程串行队列 + Redis 跨实例锁（同一 lock key 供
   * extract 全表投影与 Policy Center 单键投影共用）。嵌套调用在 AsyncLocalStorage
   * 上下文中直接执行，避免同一调用链自锁（如 extract 锁内 setAppSettings /
   * refresh 锁内 mergeAppSettings）。
   */
  public async runWithProjectionLock<T>(fn: () => Promise<T>): Promise<T> {
    if (this.projectionLockContext.getStore() === true) {
      return fn()
    }
    return this.runLocalSerializedProjection(async () => {
      const release = await this.acquireDistributedProjectionLock()
      try {
        return await this.projectionLockContext.run(true, fn)
      } finally {
        await release()
      }
    })
  }

  private async mergeByPatchedRedis(
    updates: Record<string, string>,
    opt: IWalnutAdminCacheOptions,
  ) {
    const redis = this.cacheService.redis as
      | {
          eval: (
            script: string,
            options: { keys: string[]; arguments: string[] },
          ) => Promise<unknown>
        }
      | undefined
    if (redis === undefined || typeof redis.eval !== 'function') return false

    const cacheKey = getWalnutAdminCacheKey(WalnutAdminConstAppCacheKeys.APP_SETTING)
    const freshWrapper = JSON.stringify({
      v: updates,
      ttl: opt?.ttl ?? 0,
      start: opt?.start ?? Date.now(),
      t: opt?.t,
    })
    await redis.eval(
      `local raw = redis.call('GET', KEYS[1])
local updates = cjson.decode(ARGV[1])
local fresh = cjson.decode(ARGV[2])
local fresh_ttl = tonumber(fresh.ttl) or 0
if raw then
  local ok, decoded = pcall(cjson.decode, raw)
  if ok and type(decoded) == 'table' then
    if type(decoded.v) ~= 'table' or next(decoded.v) == nil then
      decoded.v = updates
    else
      for k, v in pairs(updates) do decoded.v[k] = v end
    end
    if fresh_ttl > 0 then
      decoded.ttl = fresh.ttl
      decoded.start = fresh.start
      if fresh.t ~= nil then decoded.t = fresh.t end
      redis.call('SET', KEYS[1], cjson.encode(decoded), 'EX', fresh_ttl)
    else
      -- 无新 TTL：保留既有键的 TTL（SET 默认会清掉 TTL）
      if fresh.t ~= nil and decoded.t == nil then decoded.t = fresh.t end
      redis.call('SET', KEYS[1], cjson.encode(decoded), 'KEEPTTL')
    end
    return 1
  end
end
if fresh_ttl > 0 then
  redis.call('SET', KEYS[1], ARGV[2], 'EX', fresh_ttl)
else
  redis.call('SET', KEYS[1], ARGV[2])
end
return 1`,
      { keys: [cacheKey], arguments: [JSON.stringify(updates), freshWrapper] },
    )
    return true
  }

  /**
   * 原子合并投影（只更新给定 key，保留同表其它 key）：跨实例并发改两个不同 key 时
   * 不会因整表快照互相覆盖。优先使用 Redis Lua 原子读改写（保留/应用 TTL）；无 Redis
   * 句柄的测试/最小上下文退化为进程内串行 get→merge→set。
   */
  async mergeAppSettings(updates: Record<string, string>, opt: IWalnutAdminCacheOptions) {
    if (Object.keys(updates).length === 0) return

    await this.runWithProjectionLock(async () => {
      const mergedByRedis = await this.mergeByPatchedRedis(updates, opt)
      if (!mergedByRedis) {
        const current = await this.cacheService.get<Record<string, string>>(
          WalnutAdminConstAppCacheKeys.APP_SETTING,
        )
        const nextValue =
          current !== null && typeof current === 'object' && !Array.isArray(current)
            ? { ...current, ...updates }
            : updates
        await this.cacheService.set(WalnutAdminConstAppCacheKeys.APP_SETTING, nextValue, opt)
      }
      for (const key of Object.keys(updates)) {
        this.failClosedOverlay.delete(key)
      }
    })

    // 写路径统一收口 → 写后失效进程内 memo + 跨实例广播
    this.invalidateAppSettingsMemo()
    this.eventBus?.emit('app.setting.changed', { keys: [] })
  }

  async setAppSettings(value: any, opt: IWalnutAdminCacheOptions) {
    await this.runWithProjectionLock(async () => {
      await this.cacheService.set(WalnutAdminConstAppCacheKeys.APP_SETTING, value, opt)
      this.failClosedOverlay.clear()
    })
    // 写路径统一收口在这里 → 写后失效进程内 memo（同进程读立即见新值）+ 跨实例广播
    this.invalidateAppSettingsMemo()
    this.eventBus?.emit('app.setting.changed', { keys: [] })
  }

  /**
   * 投影重试耗尽后的 fail-closed 收口：
   * 1. 本进程立即挂 overlay（即使 Redis 仍留旧宽松值，getter / guard 也返回 failClosed）；
   * 2. 尽力用直接 get→merge→set 把 failClosed 写回 Redis（绕过失败的重试通道）；
   * 3. 失效本进程 memo 并广播（载荷带 failClosed overlay，其他实例收到后同样关闭）。
   */
  public async applyFailClosedProjection(key: string, value: unknown): Promise<boolean> {
    const failClosedValue = value === undefined ? null : value
    this.failClosedOverlay.set(key, failClosedValue)
    this.invalidateAppSettingsMemo()

    let persisted = false
    try {
      const current = await this.cacheService.get<Record<string, string>>(
        WalnutAdminConstAppCacheKeys.APP_SETTING,
      )
      const nextValue = {
        ...(isPlainRecord(current) ? current : {}),
        [key]: JSON.stringify(failClosedValue),
      }
      await this.cacheService.set(WalnutAdminConstAppCacheKeys.APP_SETTING, nextValue, {
        t: WalnutAdminConstAppCacheType.BUILT_IN,
      })
      persisted = true
    } catch (error) {
      this.logger.warn(
        `[AppSettings] fail-closed projection write failed for ${key}; keeping local overlay: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }

    this.invalidateAppSettingsMemo()
    this.eventBus?.emit('app.setting.changed', {
      keys: [key],
      failClosed: { [key]: failClosedValue },
    } as never)
    return persisted
  }

  async getAppSettings() {
    this.ensureMemoFresh()
    // memo 命中：纯内存返回（引用共享 —— 消费方均为只读取值，无写回方）
    let cached = this.appSettingsMemo
    if (cached === null) {
      cached = await this.cacheService.get<typeof WalnutAdminConstAppSettingKeys>(
        WalnutAdminConstAppCacheKeys.APP_SETTING,
      )

      // null 不入 memo：Redis 未预热/被清空时保持「回源自愈」的既有行为
      if (cached !== null && cached !== undefined) {
        this.appSettingsMemo = cached
        this.memoAt = Date.now()
      }
    }

    if (this.failClosedOverlay.size === 0) {
      return cached!
    }

    const overlays = this.overlaySnapshot()
    if (isPlainRecord(cached)) {
      return {
        ...(cached as Record<string, string>),
        ...overlays,
      } as unknown as typeof WalnutAdminConstAppSettingKeys
    }
    return overlays as unknown as typeof WalnutAdminConstAppSettingKeys
  }

  private async getSetting<T>(key: IWalnutAdminConstAppSettingKeys, defaultValue: T): Promise<T> {
    this.ensureMemoFresh()
    if (this.failClosedOverlay.has(key)) {
      const coerce = coerceSettingShape(key, defaultValue, this.failClosedOverlay.get(key))
      return coerce !== null ? (coerce.value as T) : defaultValue
    }
    // 解析结果 memo 命中（成功解析过的 key 才会进 Map，用 has 而非 undefined 哨兵 ——
    // 值本身合法地可能是 null）
    if (this.settingMemo.has(key)) {
      return this.settingMemo.get(key) as T
    }

    try {
      const appSetting = await this.getAppSettings()
      const raw =
        appSetting === null || appSetting === undefined
          ? undefined
          : appSetting[key as keyof typeof appSetting]
      // 整表未预热 / 个别 key 缺失：按默认值兜底，不把 JSON.parse(undefined) 的
      // SyntaxError 打进错误日志（启动期 worker 未起时每请求刷屏）；不入 memo 保持自愈。
      if (typeof raw !== 'string') {
        this.logger.warn(`[AppSettings] cache value missing for ${key}, using fallback default`)
        return defaultValue
      }
      const parsed = JSON.parse(raw) as unknown
      const coerced = coerceSettingShape(key, defaultValue, parsed)
      if (coerced === null) {
        this.logger.warn(
          `[AppSettings] cache value shape invalid for ${key}, using fail-closed default`,
        )
        return defaultValue
      }
      this.settingMemo.set(key, coerced.value)
      return coerced.value as T
    } catch (error) {
      this.logger.error(error)
      return defaultValue
    }
  }

  // 缓存缺失 / 损坏 / 投影失败时的兜底必须 fail-closed（与 Policy Center
  // failClosedValue 对齐）；正常启用值只来自 Policy Center descriptor 默认值投影。
  private readonly defaultOSWhiteList: string[] = []
  async getOSWhiteList(): Promise<string[]> {
    return this.getSetting(
      WalnutAdminConstAppSettingKeys.APP_GLOBAL_OS_WHITELIST,
      this.defaultOSWhiteList,
    )
  }

  private readonly defaultBrowserWhiteList: string[] = []
  async getBrowserWhiteList(): Promise<string[]> {
    return this.getSetting(
      WalnutAdminConstAppSettingKeys.APP_GLOBAL_BROWSER_WHITELIST,
      this.defaultBrowserWhiteList,
    )
  }

  private readonly defaultCapJSConfig: IWalnutAdminConstAppSettingCapJSKeys = {
    count: 10,
    size: 16,
    difficulty: 4,
    // 单位**秒**：与 Policy Center `app.global.capjs.config` descriptor 默认值 "ttl":3600 对齐
    // （旧值 60*60*1000 是毫秒，差 1000 倍 —— review CAP-1）
    ttl: WalnutAdminConstCapTtlDefaultSeconds,
    throttleLimit: 4,
    throttleTtl: 60, // 1 minute
  }

  async getCapJSConfig(): Promise<IWalnutAdminConstAppSettingCapJSKeys> {
    return this.getSetting(
      WalnutAdminConstAppSettingKeys.APP_GLOBAL_CAPJS_CONFIG,
      this.defaultCapJSConfig,
    )
  }

  private readonly defaultMfaConfig: IWalnutAdminConstAppSettingMfaKeys = {
    methodsRequiredCount: 1,
  }

  async getAuthMfaConfig(): Promise<IWalnutAdminConstAppSettingMfaKeys> {
    return this.getSetting(WalnutAdminConstAppSettingKeys.APP_AUTH_MFA, this.defaultMfaConfig)
  }

  private readonly defaultForceQuitConfig: IWalnutAdminConstAppSettingForceQuit = {
    updatePass: WalnutAdminConstAppSettingForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT,
    resetPass: WalnutAdminConstAppSettingForceQuitStrategy.FORCE_COUNTDOWN_MODAL,
    updateEmail: WalnutAdminConstAppSettingForceQuitStrategy.FORCE_COUNTDOWN_MODAL,
    updatePhoneNumber: WalnutAdminConstAppSettingForceQuitStrategy.FORCE_COUNTDOWN_MODAL,
    forceQuitOnline: WalnutAdminConstAppSettingForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT,
    forceQuitOffline: WalnutAdminConstAppSettingForceQuitStrategy.FORCE_COUNTDOWN_MODAL,
    currentRoleBanned: WalnutAdminConstAppSettingForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT,
    currentUserBanned: WalnutAdminConstAppSettingForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT,
    deviceBanned: WalnutAdminConstAppSettingForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT,
    deviceHighRisk: WalnutAdminConstAppSettingForceQuitStrategy.FORCE_COUNTDOWN_MODAL,
    versionUpgrade: WalnutAdminConstAppSettingForceQuitStrategy.MANUAL_COUNTDOWN_MODAL,
    userKickOther: WalnutAdminConstAppSettingForceQuitStrategy.MANUAL_COUNTDOWN_MODAL,
  }

  async getForceQuitConfig(): Promise<IWalnutAdminConstAppSettingForceQuit> {
    return this.getSetting(
      WalnutAdminConstAppSettingKeys.APP_GLOBAL_FORCE_QUIT_CONFIG,
      this.defaultForceQuitConfig,
    )
  }

  private readonly defaultEmailConfig: IWalnutAdminConstAppSettingAuthEmailKeys = {
    // 缓存缺失 / 损坏 / 投影失败 fail-closed（通道与发送关闭）；正常启用值来自
    // Policy Center descriptor 默认值投影，与旧 seed 语义对齐。
    authEnable: 0,
    sendEnable: 0,
    verifyFigure: 6,
    verifyTtl: 300,
    sendLimit: 5,
    sendTtl: 600,
    newUserSignup: 0,
    dailyLimit: 0,
  }

  async getAuthEmailConfig(): Promise<IWalnutAdminConstAppSettingAuthEmailKeys> {
    return this.getSetting(WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL, this.defaultEmailConfig)
  }

  private readonly defaultSmsConfig: IWalnutAdminConstAppSettingAuthSmsKeys = {
    authEnable: 0,
    sendEnable: 0,
    verifyFigure: 6,
    verifyTtl: 300,
    sendLimit: 5,
    sendTtl: 600,
    newUserSignup: 0,
    dailyLimit: 0,
  }

  async getAuthSmsConfig(): Promise<IWalnutAdminConstAppSettingAuthSmsKeys> {
    return this.getSetting(WalnutAdminConstAppSettingKeys.APP_AUTH_PHONE, this.defaultSmsConfig)
  }

  private readonly defaultGoogleConfig: IWalnutAdminConstAppSettingAuthOAuthGoogleKeys = {
    authEnable: 0,
    newUserSignup: 0,
  }

  async getAuthOAuthGoogleConfig(): Promise<IWalnutAdminConstAppSettingAuthOAuthGoogleKeys> {
    return this.getSetting(WalnutAdminConstAppSettingKeys.APP_AUTH_GOOGLE, this.defaultGoogleConfig)
  }

  private readonly defaultOpaqueConfig: IWalnutAdminConstAppSettingAuthOpaqueKeys = {
    authEnable: 0,
    register: 0,
    forget: 0,
    change: 0,
  }

  async getAuthOpaqueConfig(): Promise<IWalnutAdminConstAppSettingAuthOpaqueKeys> {
    return this.getSetting(WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE, this.defaultOpaqueConfig)
  }

  /**
   * 小程序微信通道设置。缓存缺失 / 投影失败时 fail-closed（通道关闭 / 禁止新建号）；
   * 正常默认值（authEnable=0、newUserSignup=1、每分钟 20 次登录限流）来自 Policy Center
   * descriptor 默认值投影。
   */
  private readonly defaultWechatConfig: IWalnutAdminConstAppSettingAuthWechatKeys = {
    authEnable: 0,
    newUserSignup: 0,
    loginLimit: 20,
    loginTtl: 60,
  }

  async getAuthWechatConfig(): Promise<IWalnutAdminConstAppSettingAuthWechatKeys> {
    return this.getSetting(WalnutAdminConstAppSettingKeys.APP_AUTH_WECHAT, this.defaultWechatConfig)
  }

  private readonly defaultOAuthGitHubConfig: IWalnutAdminConstAppSettingAuthOAuthGitHubKeys = {
    authEnable: 0,
    newUserSignup: 0,
  }

  async getAuthOAuthGitHubConfig(): Promise<IWalnutAdminConstAppSettingAuthOAuthGitHubKeys> {
    return this.getSetting(
      WalnutAdminConstAppSettingKeys.APP_AUTH_GITHUB,
      this.defaultOAuthGitHubConfig,
    )
  }

  private readonly defaultOAuthGiteeConfig: IWalnutAdminConstAppSettingAuthOAuthGiteeKeys = {
    authEnable: 0,
    newUserSignup: 0,
  }

  async getAuthOAuthGiteeConfig(): Promise<IWalnutAdminConstAppSettingAuthOAuthGiteeKeys> {
    return this.getSetting(
      WalnutAdminConstAppSettingKeys.APP_AUTH_GITEE,
      this.defaultOAuthGiteeConfig,
    )
  }

  private readonly defaultFunctionalRole: IWalnutAdminConstAppSettingFunctionalRoleKeys<IWalnutAdminConstRoleMode> =
    {
      scope: WalnutAdminConstAppSettingScopeType.GLOBAL,
      // 缓存缺失 / 投影失败 fail-closed（收紧为 SWITCH，与 descriptor failClosedValue 对齐）；
      // 正常默认值（combinable）由 Policy Center descriptor 默认值投影提供。
      globalValue: WalnutAdminConstRoleMode.SWITCH,
      localKey: 'roleMode',
      // B7a：visitor role 的 v5 uuid（ETL namespace 派生自原 hex 5fb27aee3a30b717d8078eb5，
      // 派生规则见 tooling/scripts/src/db/uuid5.ts；B5 订正脚本把 setting 值统一成
      // uuid 后，缺省兜底也必须是 uuid —— PG 侧 current_role_id / sys_user_role.role_id 是 uuid 列，hex 兜底会让默认链路插入直接炸）
      defaultRole: 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6',
    }

  async getFunctionalRole(): Promise<
    IWalnutAdminConstAppSettingFunctionalRoleKeys<IWalnutAdminConstRoleMode>
  > {
    return this.getSetting(
      WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_ROLE,
      this.defaultFunctionalRole,
    )
  }

  private readonly defaultFunctionalFrontMaskUrl: IWalnutAdminConstAppSettingFunctionalFrontendScopeKeys<boolean> =
    {
      status: true,
      scope: WalnutAdminConstAppSettingScopeType.GLOBAL,
      globalValue: true,
      localKey: 'maskUrl',
    }

  async getFunctionalFrontMaskUrl(): Promise<
    IWalnutAdminConstAppSettingFunctionalFrontendScopeKeys<boolean>
  > {
    return this.getSetting(
      WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_FRONT_MASK_URL,
      this.defaultFunctionalFrontMaskUrl,
    )
  }

  private readonly defaultFunctionalFrontHijackRefresh: IWalnutAdminConstAppSettingFunctionalFrontendScopeKeys<boolean> =
    {
      status: true,
      scope: WalnutAdminConstAppSettingScopeType.GLOBAL,
      globalValue: true,
      localKey: 'hijackRefresh',
    }

  async getFunctionalFrontHijackRefresh(): Promise<
    IWalnutAdminConstAppSettingFunctionalFrontendScopeKeys<boolean>
  > {
    return this.getSetting(
      WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_FRONT_HIJACK_REFRESH,
      this.defaultFunctionalFrontHijackRefresh,
    )
  }

  private readonly defaultFunctionalFrontWatermark: IWalnutAdminConstAppSettingFunctionalFrontendScopeKeys<Recordable> =
    {
      status: true,
      scope: WalnutAdminConstAppSettingScopeType.GLOBAL,
      globalValue: {},
      localKey: 'watermark',
    }

  async getFunctionalFrontWatermark(): Promise<
    IWalnutAdminConstAppSettingFunctionalFrontendScopeKeys<Recordable>
  > {
    return this.getSetting(
      WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_FRONT_WATERMARK,
      this.defaultFunctionalFrontWatermark,
    )
  }

  private readonly defaultFunctionalFrontTransition: IWalnutAdminConstAppSettingFunctionalFrontendScopeKeys<string> =
    {
      status: true,
      scope: WalnutAdminConstAppSettingScopeType.GLOBAL,
      globalValue: 'fade',
      localKey: 'transition',
    }

  async getFunctionalFrontTransition(): Promise<
    IWalnutAdminConstAppSettingFunctionalFrontendScopeKeys<string>
  > {
    return this.getSetting(
      WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_FRONT_TRANSITION,
      this.defaultFunctionalFrontTransition,
    )
  }

  private readonly defaultFunctionalPureFrontend: IWalnutAdminConstAppSettingFunctionalFrontendKeys =
    {
      fullScreen: 0,
      search: 0,
      dark: 0,
      locale: 0,
    }

  async getFunctionalFrontend(): Promise<IWalnutAdminConstAppSettingFunctionalFrontendKeys> {
    return this.getSetting(
      WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_FRONT,
      this.defaultFunctionalPureFrontend,
    )
  }
}

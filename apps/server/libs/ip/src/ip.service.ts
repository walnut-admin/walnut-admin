import type { WalnutLockService } from '@walnut-server/lock'
import type { EntityManager } from 'typeorm'
import type { IWalnutAdminBlacklistRepository, IWalnutAdminIpLocationResolver } from './ip.ports'
import { HttpService } from '@nestjs/axios'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { AppTechCacheAppSettingsService, AppTechRedisService } from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppSettingKeys,
} from '@walnut-server/const/app/cache'
import { WalnutAdminExceptionServiceUnavailableDependencyDown } from '@walnut-server/exceptions/base/503'
import { WALNUT_ADMIN_LOCK } from '@walnut-server/lock'
import { AppDayjs } from '@walnut-server/utils/dayjs'
import { Recordable } from 'easy-fns-ts'
import isLocalhostIp from 'is-localhost-ip'
import isNil from 'lodash/isNil.js'
import { firstValueFrom } from 'rxjs'
import { WALNUT_ADMIN_BLACKLIST_REPOSITORY } from './ip.ports'

/**
 * 归属地三字段（country / region / city）的**结构化契约**，本 lib 对外导出。
 * 为什么在这里、而不是 `@walnut-server/list` 的 wire DTO `SharedLocationDTO`：list 属 tech-assemble、本 lib 属 tech-base，base → assemble 是 F-14 禁止的反向边（eslint 会红），所以同型声明只能下沉到两侧都能引的层 —— 而 `libs/types` 按契约只有全局 `.d.ts` 声明（无运行时、无装饰器），放不下带装饰器的 DTO 类。
 * 因此分工是：「字段名 / 类型」以本接口为准（wire DTO 侧用编译期断言钉住，见 `libs/list/src/shared-location.contract.ts`），「装饰器 + swagger 元数据」以 `SharedLocationDTO` 为准。任一侧改名或改类型，`types:check` 立刻红 —— 不再靠注释里的「记得同步」。
 */
export interface ISharedIpLocationCore {
  country: string
  region: string
  city: string
}

/**
 * IP 位置的内部形状（含 `ip` 与可选的坐标 / ISP / 时区）。消费方（system/device、
 * security/risk）只按结构读，wire 零变化。
 */
interface ISharedIpLocation extends ISharedIpLocationCore {
  ip: string
  countryCode?: string
  latitude?: number
  longitude?: number
  isp?: string
  timezone?: string
}

// implements 是端口绑定的编译期守护：操作日志拦截器（libs/crud）只依赖本 lib 的 IWalnutAdminIpLocationResolver 端口（F-14 起 token + 接口随实现落在 libs/ip，crud → ip
// 是 assemble → base 的合法方向）；永久黑名单存储经 WALNUT_ADMIN_BLACKLIST_REPOSITORY 由
// libs/app-domain 的 AppSettingRepositoryService 提供—— 任一方法改名/改签名，这里立刻红
@Injectable()
export class SharedIpService implements IWalnutAdminIpLocationResolver {
  private readonly logger = new Logger(SharedIpService.name)

  constructor(
    private readonly configService: ConfigService,
    private readonly httpService: HttpService,
    private readonly redisService: AppTechRedisService,
    private readonly cacheAppSettingsService: AppTechCacheAppSettingsService,
    @Inject(WALNUT_ADMIN_BLACKLIST_REPOSITORY)
    private readonly appSettingRepo: IWalnutAdminBlacklistRepository,
    // 分布式串行化读-改-写：永久名单是 JSON 数组单值，多实例/并发请求同时追加会互相覆盖。
    // AppTechLockModule 是 @Global；纯单测手工 new 时可缺省（退化为无锁，不影响既有契约）。
    @Optional()
    @Inject(WALNUT_ADMIN_LOCK)
    private readonly lockService?: WalnutLockService,
  ) {}

  private readonly ipTempBlackListRedisKey = 'risk:ip_blacklist'
  private readonly ipTempBanTtl = 1800 // 30min
  private readonly permanentBlackListLockKey = `${WalnutAdminConstAppCacheKeys.APP_MURLOCK}:IP_BLACKLIST:PERMANENT`
  private readonly permanentBlackListLockTtlMs = 5_000

  /** 以原始 JSON 字符串为键的投影缓存：memo 未失效时同一字符串只解析一次 */
  private permanentBlackListProjection: {
    raw: string
    list: string[]
    set: Set<string>
  } | null = null

  private get redis() {
    return this.redisService.getClient()
  }

  /**
   *  @description get local location
   */
  getLocalLocation(ip: string): ISharedIpLocation {
    return {
      ip,
      country: 'LOCAL',
      region: 'LOCAL',
      city: 'LOCAL',
    }
  }

  /**
   * 标准化 IP address
   * 将 IP address 中的冒号替换为下划线，方便作为 Redis key 使用
   * 本地 IP 统一返回 '127.0.0.1'
   * 其他 IP 直接将冒号替换为下划线
   */
  async normalizeIp(rawIp?: string | null) {
    if (isNil(rawIp)) {
      return null
    }

    try {
      // 如果是本地 IP，统一返回 127.0.0.1
      const isLocal = await this.getIsLocalLocation(rawIp)
      if (isLocal) {
        return '127.0.0.1'
      }

      // 将冒号替换为下划线
      return rawIp.replace(/:/g, '_')
    } catch {
      return null
    }
  }

  /**
   * @description check if ip is local
   */
  async getIsLocalLocation(ip: string) {
    return isLocalhostIp(ip)
  }

  /**
   * @description get blacklist info key
   */
  async getTempBlackListRedisKey(ip: string) {
    const normalizedIp = await this.normalizeIp(ip)
    return `${this.ipTempBlackListRedisKey}:${normalizedIp}`
  }

  /**
   * @description get global IP blacklist
   */
  async getPermanentBlackList(): Promise<string[]> {
    const projection = await this.loadPermanentBlackListProjection()
    return [...projection.list]
  }

  /** 永久名单投影的 deny-all 哨兵（与 Policy Center `app.global.ipBlackList.failClosedValue` 同值） */
  private readonly permanentBlackListDenyAll = '*'

  /**
   * 缓存永久名单投影（按 raw JSON 做二级缓存，避免每个请求重复 JSON.parse）。
   * F-02 fail-closed：APP:SETTING 缺失 / 非字符串 / 坏 JSON / 读取异常时，优先复用本进程
   * last-known-good；没有 LKG 则抛受控 50301 由 guard 拒绝请求，绝不静默清空为 `[]`。
   */
  private async loadPermanentBlackListProjection(): Promise<{
    list: string[]
    set: ReadonlySet<string>
  }> {
    let raw: unknown
    try {
      const appSetting = await this.cacheAppSettingsService.getAppSettings()
      raw =
        appSetting?.[
          WalnutAdminConstAppSettingKeys.APP_GLOBAL_IP_BLACKLIST as keyof typeof appSetting
        ]
    } catch (error) {
      return this.handlePermanentBlackListUnavailable('APP:SETTING read failed', error)
    }

    if (typeof raw !== 'string' || raw.trim() === '') {
      return this.handlePermanentBlackListUnavailable(
        'APP:SETTING projection missing or not a string',
      )
    }

    const cached = this.permanentBlackListProjection
    if (cached !== null && cached.raw === raw) {
      return { list: cached.list, set: cached.set }
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (error) {
      return this.handlePermanentBlackListUnavailable(
        'APP:SETTING projection is not valid JSON',
        error,
      )
    }
    if (!Array.isArray(parsed)) {
      return this.handlePermanentBlackListUnavailable('APP:SETTING projection is not an array')
    }

    const list = parsed.filter((item): item is string => typeof item === 'string')
    const set = new Set(list)
    this.permanentBlackListProjection = { raw, list, set }
    return { list, set }
  }

  /**
   * 投影不可用时的统一 fail-closed 出口：优先 last-known-good，否则受控 50301。
   * 注意不会把坏值写回缓存（下一次请求仍会重试读取，恢复后自动回到正常投影）。
   */
  private handlePermanentBlackListUnavailable(
    reason: string,
    error?: unknown,
  ): { list: string[]; set: ReadonlySet<string> } {
    const lastKnownGood = this.permanentBlackListProjection
    if (lastKnownGood !== null) {
      this.logger.error(
        `[SharedIpService] ${reason}; using last-known-good permanent blacklist projection (${lastKnownGood.raw.length} bytes)`,
      )
      return { list: lastKnownGood.list, set: lastKnownGood.set }
    }

    this.logger.error(
      `[SharedIpService] ${reason}; permanent blacklist projection unavailable (fail-closed, 50301)`,
      error instanceof Error ? error.message : undefined,
    )
    throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
  }

  /**
   * 永久名单读-改-写临界区：用分布式锁串行化「读当前列表 → 合并 → 写回」，避免并发
   * 自动封禁/多实例同时写时后写覆盖先写（lost update）。锁内重新读取权威值（不是缓存投影），
   * 合并后写入；无变化时调用方在锁内直接返回，不产生 policy revision / projection 刷新 / 审计。
   */
  private async withPermanentBlackListLock<T>(fn: () => Promise<T>): Promise<T> {
    if (this.lockService === undefined) return fn()
    return this.lockService.runWithLock(
      this.permanentBlackListLockKey,
      this.permanentBlackListLockTtlMs,
      fn,
    )
  }

  private async readPermanentBlackListForWrite(em?: EntityManager): Promise<string[]> {
    const value = await this.appSettingRepo.findAppSettingByKey<string[]>(
      WalnutAdminConstAppSettingKeys.APP_GLOBAL_IP_BLACKLIST,
      em,
    )
    return Array.isArray(value) ? value : []
  }

  /**
   * @description add ip to permanent blacklist
   */
  async addToPermanentBlackList(ip: string, em?: EntityManager) {
    await this.withPermanentBlackListLock(async () => {
      const oldValue = await this.readPermanentBlackListForWrite(em)
      if (oldValue.includes(ip)) return
      const newValue = [...oldValue, ip]
      await this.appSettingRepo.updateAppSettingByKey(
        WalnutAdminConstAppSettingKeys.APP_GLOBAL_IP_BLACKLIST,
        JSON.stringify(newValue),
        em,
      )
    })
  }

  /**
   * @description remove ip from permanent blacklist
   */
  async removeFromPermanentBlackList(ip: string, em?: EntityManager) {
    await this.withPermanentBlackListLock(async () => {
      const oldValue = await this.readPermanentBlackListForWrite(em)
      if (!oldValue.includes(ip)) return
      const newValue = oldValue.filter((item) => item !== ip)
      await this.appSettingRepo.updateAppSettingByKey(
        WalnutAdminConstAppSettingKeys.APP_GLOBAL_IP_BLACKLIST,
        JSON.stringify(newValue),
        em,
      )
    })
  }

  /**
   * @description add ip to temporary blacklist
   */
  async addToTemporaryBlacklist(ip: string, reason: string = 'TEMPORARY_BAN'): Promise<void> {
    const infoKey = await this.getTempBlackListRedisKey(ip)
    const ttlSeconds = this.ipTempBanTtl

    await this.redis.hSet(infoKey, {
      ip,
      reason,
      permanent: 0,
      bannedAt: AppDayjs().valueOf(),
      expiresAt: AppDayjs().add(ttlSeconds, 'second').valueOf(),
    })
    await this.redis.expire(infoKey, ttlSeconds)

    this.logger.warn(`IP ${ip} added to temporary blacklist for ${ttlSeconds}s, reason: ${reason}`)
  }

  /**
   * @description remove ip from temporary blacklist
   */
  async removeFromTemporaryBlacklist(ip: string): Promise<void> {
    const infoKey = await this.getTempBlackListRedisKey(ip)
    await this.redis.del(infoKey)
  }

  /**
   * @description check if ip is blacklisted
   */
  async isIpBlacklisted(ip: string): Promise<boolean> {
    // check permanent first (Set 命中，避免每次请求对永久名单数组做线性 includes)
    const permanentBlacklist = await this.loadPermanentBlackListProjection()
    // deny-all 哨兵：策略读失败 / 非法存储值经 failClosedValue 投影为 ['*'] 时封锁全部 IP
    if (
      permanentBlacklist.set.has(ip) ||
      permanentBlacklist.set.has(this.permanentBlackListDenyAll)
    ) {
      return true
    }

    // check temporary blacklist
    const infoKey = await this.getTempBlackListRedisKey(ip)
    const isExisted = await this.redis.exists(infoKey)
    return isExisted === 1
  }

  /**
   * 获取 IP 位置信息（实际实现 - 使用免费 API）
   */
  async getLocationInfoFromFreeAPI(ip: string): Promise<ISharedIpLocation> {
    const isLocal = await this.getIsLocalLocation(ip)

    if (isLocal) {
      return this.getLocalLocation(ip)
    }

    try {
      this.logger.log(`Fetching IP location for ${ip}`)

      const { data } = await firstValueFrom(
        this.httpService.get<Recordable>(`https://api.ip.sb/geoip/${ip}`),
      )

      // F-06：原日志 dump 全量地理位置响应（含经纬度/ISP 等），改为最小可排障字段
      this.logger.log(`IP location API resolved: ${data.country_code ?? '?'} / ${data.city ?? '?'}`)

      const location: ISharedIpLocation = {
        ip,
        countryCode: data.country_code as string,
        country: data.country as string,
        region: data.region as string,
        city: data.city as string,
        latitude: data.latitude as number,
        longitude: data.longitude as number,
        isp: data.isp as string,
        timezone: data.timezone as string,
      }

      this.logger.debug(`IP location resolved: ${ip} -> ${location.country}, ${location.city}`)

      return location
    } catch (error) {
      this.logger.error(`Failed to fetch IP location for ${ip}`)
      this.logger.error(error)
      throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
    }
  }

  /**
   * 获取 IP 位置信息
   */
  async getLocationFromBaidu(ip: string): Promise<string | null> {
    const isLocal = await this.getIsLocalLocation(ip)
    // 如果是本地 IP，直接返回本地位置
    if (isLocal) {
      return 'LOCAL'
    }

    const baiduAK = this.configService.get<string>('vendor.baidu')

    if (isNil(baiduAK)) {
      throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
    }

    try {
      const { data } = await firstValueFrom(
        this.httpService.get<{ status: number; content: Recordable }>(
          `http://api.map.baidu.com/location/ip`,
          {
            params: { ak: baiduAK, ip },
          },
        ),
      )

      if (data.status === 1001 || !Reflect.has(data.content, 'address')) {
        // F-16：原裸 console.error 绕过日志管道（无 requestId、不进轮转），改走已注入的 Nest Logger；
        // 与 F-06 同口径只记最小可排障字段（错误 status），不再 dump 整个百度响应体
        this.logger.error(`baidu location error, status: ${data.status}`)
        throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
      }

      return data.content.address as string
    } catch (error) {
      this.logger.error('baidu api error', error)
      throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
    }
  }
}

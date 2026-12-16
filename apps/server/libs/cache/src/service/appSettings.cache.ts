import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { Injectable, Logger, Optional } from '@nestjs/common'
import { OnEvent } from '@nestjs/event-emitter'
import {
  IWalnutAdminConstAppSettingKeys,
  WalnutAdminConstAppCacheKeys,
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
import { AppTechCacheService } from '../cache.service'

/**
 * 进程内 memo 的最长寿命（兜底窗口）：事件总线 at-most-once，且断线/关闭期间
 * 可能漏掉失效消息；短 TTL 保证跨实例最多短暂陈旧，不会长期漂移。
 */
export const APP_SETTINGS_MEMO_TTL_MS = 60_000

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

  /**
   * 跨实例失效（本地事件总线监听）：清本进程 memo，下一次读回源 Redis。
   * 载荷 keys 目前总是整表失效（写路径写整表投影），保留字段便于未来细粒度。
   */
  @OnEvent(WalnutAdminConstAppEvent.APP_SETTING_CHANGED)
  public handleAppSettingChanged(): void {
    this.invalidateAppSettingsMemo()
  }

  /**
   * 供「绕过 setAppSettings 直删 Redis」的外部通道做防御性失效（当前消费方：
   * 监控台按 key 删缓存）。无条件清本地 memo 并广播其他实例；重建成本只是一次 Redis GET。
   */
  public invalidateMemoForExternalCacheRemoval() {
    this.invalidateAppSettingsMemo()
    this.eventBus?.emit('app.setting.changed', { keys: [] })
  }

  async setAppSettings(value: any, opt: IWalnutAdminCacheOptions) {
    await this.cacheService.set(WalnutAdminConstAppCacheKeys.APP_SETTING, value, opt)
    // 写路径统一收口在这里 → 写后失效进程内 memo（同进程读立即见新值）+ 跨实例广播
    this.invalidateAppSettingsMemo()
    this.eventBus?.emit('app.setting.changed', { keys: [] })
  }

  async getAppSettings() {
    this.ensureMemoFresh()
    // memo 命中：纯内存返回（引用共享 —— 消费方均为只读取值，无写回方）
    if (this.appSettingsMemo !== null) {
      return this.appSettingsMemo
    }

    const cached = await this.cacheService.get<typeof WalnutAdminConstAppSettingKeys>(
      WalnutAdminConstAppCacheKeys.APP_SETTING,
    )

    // null 不入 memo：Redis 未预热/被清空时保持「回源自愈」的既有行为
    if (cached !== null && cached !== undefined) {
      this.appSettingsMemo = cached
      this.memoAt = Date.now()
    }

    return cached!
  }

  private async getSetting<T>(key: IWalnutAdminConstAppSettingKeys, defaultValue: T): Promise<T> {
    this.ensureMemoFresh()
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
      const parsed = JSON.parse(raw) as T
      this.settingMemo.set(key, parsed)
      return parsed
    } catch (error) {
      this.logger.error(error)
      return defaultValue
    }
  }

  private readonly defaultOSWhiteList: string[] = [
    'Mobile',
    'Mac OS',
    'Windows',
    'UNIX',
    'Linux',
    'iOS',
    'Android',
    // 与旧 app_setting seed（app.global.osWhiteList）及 Policy Center descriptor 默认值对齐
    'Ubuntu',
  ]
  async getOSWhiteList(): Promise<string[]> {
    return this.getSetting(
      WalnutAdminConstAppSettingKeys.APP_GLOBAL_OS_WHITELIST,
      this.defaultOSWhiteList,
    )
  }

  private readonly defaultBrowserWhiteList: string[] = [
    'IE',
    'Safari',
    'Mobile Safari',
    'Edge',
    'Opera',
    'Chrome',
    'Mobile Chrome',
    'Firefox',
    'Samsung Browser',
    'UCBrowser',
    // 微信内置浏览器 / 小程序（UAParser 的 browser.name = WeChat）
    'WeChat',
  ]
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
    // 与旧 app_setting seed / Policy Center descriptor 默认值对齐（通道与发送默认开启，
    // 匿名注册关闭）；仅缓存投影缺失时兜底，Policy Center 读失败会落 failClosedValue 投影。
    authEnable: 1,
    sendEnable: 1,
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
    authEnable: 1,
    sendEnable: 1,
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
    authEnable: 1,
    newUserSignup: 0,
  }

  async getAuthOAuthGoogleConfig(): Promise<IWalnutAdminConstAppSettingAuthOAuthGoogleKeys> {
    return this.getSetting(WalnutAdminConstAppSettingKeys.APP_AUTH_GOOGLE, this.defaultGoogleConfig)
  }

  private readonly defaultOpaqueConfig: IWalnutAdminConstAppSettingAuthOpaqueKeys = {
    authEnable: 1,
    register: 1,
    forget: 1,
    change: 1,
  }

  async getAuthOpaqueConfig(): Promise<IWalnutAdminConstAppSettingAuthOpaqueKeys> {
    return this.getSetting(WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE, this.defaultOpaqueConfig)
  }

  /**
   * 小程序微信通道设置。默认 `authEnable=0`（通道关闭）、`newUserSignup=1`
   * （只对 app realm 生效，手机号必须由微信验证）、每分钟 20 次登录限流。
   * 与迁移 / seed 的 `app.auth.wechat` 行逐字段同源。
   */
  private readonly defaultWechatConfig: IWalnutAdminConstAppSettingAuthWechatKeys = {
    authEnable: 0,
    newUserSignup: 1,
    loginLimit: 20,
    loginTtl: 60,
  }

  async getAuthWechatConfig(): Promise<IWalnutAdminConstAppSettingAuthWechatKeys> {
    return this.getSetting(WalnutAdminConstAppSettingKeys.APP_AUTH_WECHAT, this.defaultWechatConfig)
  }

  private readonly defaultOAuthGitHubConfig: IWalnutAdminConstAppSettingAuthOAuthGitHubKeys = {
    authEnable: 1,
    newUserSignup: 0,
  }

  async getAuthOAuthGitHubConfig(): Promise<IWalnutAdminConstAppSettingAuthOAuthGitHubKeys> {
    return this.getSetting(
      WalnutAdminConstAppSettingKeys.APP_AUTH_GITHUB,
      this.defaultOAuthGitHubConfig,
    )
  }

  private readonly defaultOAuthGiteeConfig: IWalnutAdminConstAppSettingAuthOAuthGiteeKeys = {
    authEnable: 1,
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
      // 零配置默认从 switchable 改为 combinable —— GLOBAL scope 下
      // scopeResolver 恒取 globalValue，旧默认让用户行上的 role_mode='combinable' 被完全
      // 无视（COMBINE 用户的非 current 角色权限静默不可用）。改为 combinable 后，默认部署即合并用户全部角色；scope 语义不变（LOCAL 分支仍读用户自身 roleMode）。
      globalValue: WalnutAdminConstRoleMode.COMBINE,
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

import type { BeforeApplicationShutdown } from '@nestjs/common'
import type { CapTokenStoreMode } from './cap.storage'
import Cap, { Solution } from '@cap.js/server'
import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common'
import { AppTechCacheAppSettingsService, AppTechRedisService } from '@walnut-server/cache'
import {
  resolveCapChallengeExpiresMs,
  resolveCapCookieMaxAgeMs,
} from '@walnut-server/const/app/cap'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { AppTechCookieService } from '@walnut-server/cookie'

import type { IWalnutAdminCapDetachedHook } from './cap.shutdown'
import { createCapDetachedFromProcessHooks } from './cap.shutdown'
import { CapRedisStorage, resolveCapTokenStoreMode } from './cap.storage'

/**
 * cap.js 的 token 存储路径 —— 本地文件（`AUTH_CAP_TOKEN_STORE=file`，默认）。
 *
 * 这是「单实例前提」的物理来源（review CAP-3）：cap.js 在初始化时把 `.data/tokensList.json`
 * 读入进程内存一次，之后各副本各自维护内存态；共享持久卷并不能让 file 模式变成多副本安全
 * （副本 A `redeem` 签发、副本 B `validateToken` 在自己内存/文件里查不到 ⇒ 40116/40117 风暴）。
 * **只有** `AUTH_CAP_TOKEN_STORE=redis`（共享 Redis 适配器，见 ./cap.storage.ts）支持多副本；
 * 启动日志会打印当前存储模式。
 */
export const WALNUT_ADMIN_CAP_TOKEN_STORE_PATH = '.data/tokensList.json'

@Injectable()
export class SecurityCapService implements OnModuleInit, BeforeApplicationShutdown {
  private readonly logger = new Logger(SecurityCapService.name)
  private readonly cap: Cap
  private readonly storeMode: CapTokenStoreMode
  /** 被摘下的 cap.js 进程钩子（排查与单测用；生产路径不应再触发它们） */
  readonly detachedHooks: readonly IWalnutAdminCapDetachedHook[]

  constructor(
    private readonly cacheAppSettingsService: AppTechCacheAppSettingsService,
    private readonly cookieService: AppTechCookieService,
    // @Optional：纯单测可不装 Redis；redis 模式下缺失时所有 CAP 校验 fail-closed。
    @Optional() private readonly redisService?: AppTechRedisService,
  ) {
    this.storeMode = resolveCapTokenStoreMode()

    const config: ConstructorParameters<typeof Cap>[0] = {
      tokens_store_path: WALNUT_ADMIN_CAP_TOKEN_STORE_PATH,
    }

    if (this.storeMode === 'redis') {
      const storage = new CapRedisStorage(() => this.redisService?.getClient())
      config.noFSState = true
      config.storage = storage
    }

    // cap.js 构造期会抢注册 SIGTERM/SIGINT/SIGQUIT/beforeExit 并在 cleanup 后 process.exit(0)；
    // 每个实例创建后立即摘下这些钩子（见 ./cap.shutdown.ts 头注释与实测）。
    const detached = createCapDetachedFromProcessHooks(() => new Cap(config))
    this.cap = detached.cap
    this.detachedHooks = detached.hooks
  }

  getTokenStoreMode(): CapTokenStoreMode {
    return this.storeMode
  }

  onModuleInit() {
    if (this.storeMode === 'redis') {
      if (this.redisService === undefined) {
        this.logger.error(
          'CAP token store = shared Redis requested (AUTH_CAP_TOKEN_STORE=redis) but Redis service is not injected — CAP verification fails closed',
        )
        return
      }
      this.logger.log(
        'CAP token store = shared Redis (multi-instance ready; tokens/challenges are one-time GETDEL with TTL)',
      )
      return
    }

    this.logger.warn(
      `CAP token store = local file (${WALNUT_ADMIN_CAP_TOKEN_STORE_PATH}) — ` +
        'CAP MUST run as a SINGLE instance. Sharing this file via a persistent volume does NOT make ' +
        'file mode safe for multiple replicas (cap.js loads tokensList into process memory once). ' +
        'Multi-replica deployments MUST set AUTH_CAP_TOKEN_STORE=redis (the only multi-replica-safe mode); ' +
        'local-file replicas always fail validation (40116/40117 storm). Diagnosis and reasoning live in the CAP section of the backend docs.',
    )
  }

  /**
   * cap.js 的 token 落盘（cleanup）挂在 Nest 关闭序列的 beforeApplicationShutdown：
   * 先于 PG / Bull 排空；失败只记日志不抛出（避免 process.exit(1) 拖垮关闭）。
   * redis 模式下 deleteExpired 是空实现、不写本地文件（Redis TTL 自清理）。
   */
  async beforeApplicationShutdown(signal?: string) {
    const startedAt = Date.now()

    try {
      await this.cap.cleanup()
      this.logger.log(
        `[shutdown] CAP token store flushed in ${Date.now() - startedAt}ms (mode=${this.storeMode}, signal=${signal ?? 'app.close()'})`,
      )
    } catch (err) {
      this.logger.error(
        `[shutdown] CAP cleanup failed: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }

  async challenge() {
    const config = await this.cacheAppSettingsService.getCapJSConfig()

    return this.cap.createChallenge({
      challengeCount: config.count,
      challengeSize: config.size,
      challengeDifficulty: config.difficulty,
      // ttl 配置单位是**秒**，cap.js 要毫秒 —— 换算只走 resolve*（见 @walnut-server/const/app/cap）
      expiresMs: resolveCapChallengeExpiresMs(config.ttl),
    })
  }

  async redeem(payload: Solution, req: IWalnutAdminExpressRequest) {
    const res = await this.cap.redeemChallenge(payload)

    const config = await this.cacheAppSettingsService.getCapJSConfig()

    // 注意 cap.js 的 token 本体寿命是硬编码 20 分钟（与 ttl 无关），cookie 的 maxAge 跟着 ttl 走
    // 只表示「浏览器何时丢掉这枚凭据」，不表示「服务端认它多久」—— 权威解释见 const/app/cap.ts
    this.cookieService.setResponseCookie(req, [
      {
        key: WalnutAdminConstCookieKeys.CAPJS_TOKEN,
        value: res.token!,
        options: { maxAge: resolveCapCookieMaxAgeMs(config.ttl) },
      },
    ])

    return res
  }

  /** 校验并一次性消费 CAP token（file / Redis 同一入口；Redis 失败向上抛由 guard fail-closed） */
  async validateToken(token: string): Promise<{ success: boolean }> {
    return this.cap.validateToken(token)
  }
}

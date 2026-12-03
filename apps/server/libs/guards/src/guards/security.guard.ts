import { CanActivate, ExecutionContext, Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import {
  WalnutAdminExceptionBlackListPathDetected,
  WalnutAdminExceptionBotDetected,
  WalnutAdminExceptionSuspiciousRequest,
  WalnutAdminExceptionUserAgentBrowserNotAcceptable,
  WalnutAdminExceptionUserAgentNotAcceptable,
  WalnutAdminExceptionUserAgentOSNotAcceptable,
} from '@walnut-server/exceptions/base/406'
import { SharedIpService } from '@walnut-server/ip'
import { stripApiPrefix } from '@walnut/utils/sign-raw'
import isNil from 'lodash/isNil.js'

// permanent blacklist paths (common malicious scan paths)
// 与 BlacklistPathMiddleware 共用（guard 只覆盖已路由请求；未命中路由的扫描路径
// 不执行 guard 链，见 P1-11 的中间件兜底）
export const WALNUT_ADMIN_PERMANENT_BLACKLIST_PATHS = [
  '/admin',
  '/phpmyadmin',
  '/wp-admin',
  '/wp-login',
  '/.env',
  '/.git',
  '/config',
  '/backup',
  '/console',
  '/actuator',
  '/api/v1/admin',
  '/manager',
  '/webadmin',
] as const

export function isWalnutAdminBlacklistedPath(path: string): boolean {
  const normalizedPath = path.toLowerCase()
  return WALNUT_ADMIN_PERMANENT_BLACKLIST_PATHS.some((blacklisted) =>
    normalizedPath.startsWith(blacklisted.toLowerCase()),
  )
}

/**
 * 第一方桌面客户端（`@walnut/desktop` Electron 壳）的 UA 身份 token：
 * `@walnut/desktop/<semver>`。
 *
 * 这是所有者在 2026-12 拍板的显式放行口径（第一方桌面客户端正式进入安全模型）：
 * - Electron 默认 UA 末尾带 `<appName>/<appVersion>`（`@walnut/desktop/0.1.24`），
 *   ua-parser-js 会把 `Electron/<version>` token 识别成 browser.name=`Electron`，
 *   不在浏览器白名单里 → 登录前的 `/security/sign/initial` 直接 40602。
 * - 只认带合法 semver 形状的 token：`<major>.<minor>.<patch>`（可选 `-prerelease` /
 *   `+build`），且 token 必须以空白（或 UA 首尾）为边界。这样 `@walnut/desktop/`（无版本）、
 *   `@walnut/desktop/1.2`（段数不够）以及 `@walnut/desktop/1.2.3../../evil` 这类怪串都不命中。
 * - **裸 `Electron/<version>` 不开**：没有该 token 的 Electron UA 继续按浏览器白名单拒绝
 *   （40602），否则任何第三方 Electron 应用都能直接过。
 * - 版本段按 semver 形状校验即可，不锁定具体版本号：壳发版后后端无需同步改动。
 */
const WALNUT_DESKTOP_CLIENT_UA_PATTERN =
  /(?:^|\s)@walnut\/desktop\/(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?=\s|$)/

export function isWalnutDesktopClientUserAgent(userAgent?: string): boolean {
  return !isNil(userAgent) && WALNUT_DESKTOP_CLIENT_UA_PATTERN.test(userAgent)
}

@Injectable()
export class WalnutAdminGuardSecurity implements CanActivate {
  private readonly logger = new Logger(WalnutAdminGuardSecurity.name)

  constructor(
    private readonly cacheAppSettingsService: AppTechCacheAppSettingsService,
    private readonly sharedIpService: SharedIpService,
    private readonly configService: ConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<IWalnutAdminExpressRequest>()

    // F-44：噪声过滤，**不是安全边界** —— isPostman 已被 isDev 门住（生产恒 false），权威说明见 apps/api/src/middleware/src/user-agent.middleware.ts 的 isPostmanRuntimeRequest。
    if (req.isPostman) {
      return true
    }

    if (!req.userAgent) {
      this.logger.warn(`User agent missing`)
      throw new WalnutAdminExceptionUserAgentNotAcceptable()
    }

    // 1. check permanent blacklist paths
    // P1-11 修复（2026-10-28）：req.path 带 `/{prefix}/v{version}`，旧实现拿裸常量
    // `startsWith('/admin')` 匹配永不命中。匹配前按 sign guard 同口径 strip API 前缀。
    if (
      this.isBlacklistedPath(
        stripApiPrefix(
          req.path,
          this.configService.get<string>('app.api.prefix')!,
          this.configService.get<string>('app.api.version')!,
        ),
      )
    ) {
      // add to permanent blacklist
      await this.sharedIpService.addToPermanentBlackList(req.realIp)
      throw new WalnutAdminExceptionBlackListPathDetected()
    }

    // 2. check sensitive paths
    // sensitive paths not allow bot
    if (req.isBot) {
      this.logger.warn(`Bot blocked from sensitive path: ${req.path}`)
      throw new WalnutAdminExceptionBotDetected()
    }

    // 3. first-party desktop client (Electron shell): explicit identity token
    // `@walnut/desktop/<semver>` passes without consulting the OS / browser whitelists.
    // 放在 suspicious 之前：壳的 UA 是自定义 token 形态，ua-parser-js 不一定能解析出
    // os/browser（纯 token UA 会被判 suspicious），而所有者已拍板它属于可信第一方通道。
    // 黑名单路径与 bot 检查仍然先行 —— 放行只跳过「解析结果白名单」这一层。
    // 裸 Electron UA（不带该 token）不命中，继续走下面的浏览器白名单（40602）。
    if (isWalnutDesktopClientUserAgent(req.userAgent?.ua)) {
      return true
    }

    // 4. check sensitive paths
    // sensitive paths not allow suspicious request
    if (req.isSuspicious) {
      this.logger.warn(`Suspicious request blocked from sensitive path: ${req.path}`)
      throw new WalnutAdminExceptionSuspiciousRequest()
    }

    // 5. check user agent os whitelist
    const osWhiteList = await this.cacheAppSettingsService.getOSWhiteList()
    if (!this.isInWhiteList(req.userAgent?.os?.name, osWhiteList)) {
      this.logger.warn(
        `user agent os not acceptable: ${req.userAgent?.ua} os=${req.userAgent?.os?.name}`,
      )
      throw new WalnutAdminExceptionUserAgentOSNotAcceptable()
    }

    // 6. check user agent browser whitelist
    const browserWhiteList = await this.cacheAppSettingsService.getBrowserWhiteList()
    if (!this.isInWhiteList(req.userAgent?.browser?.name, browserWhiteList)) {
      this.logger.warn(
        `user agent browser not acceptable: ${req.userAgent?.ua} browser=${req.userAgent?.browser?.name}`,
      )
      throw new WalnutAdminExceptionUserAgentBrowserNotAcceptable()
    }

    return true
  }

  /**
   * @description check if path is blacklisted
   */
  private isBlacklistedPath(path: string): boolean {
    return isWalnutAdminBlacklistedPath(path)
  }

  /**
   * @description check if actual is in whitelist
   */
  private isInWhiteList(actual?: string, whiteList: string[] = []): boolean {
    if (isNil(actual)) return false

    const normalized = actual.toLowerCase().trim()
    return whiteList
      .map((i) => i.toLowerCase().trim())
      .some((allowed) => normalized.includes(allowed))
  }
}

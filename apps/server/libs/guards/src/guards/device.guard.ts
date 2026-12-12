import type { IWalnutAdminDeviceIdResolution } from '@walnut-server/cookie'
import type { WalnutLockService } from '@walnut-server/lock'
import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  Logger,
  Optional,
  SetMetadata,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'

import { AuthPolicyService } from '@walnut-server/auth/modules/admission/auth-policy.service'
import { setAuthContextDevice } from '@walnut-server/auth/modules/context/auth-context.writer'
import { AppTechCacheDeviceService } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import {
  WalnutAdminConstCookieKeys,
  WalnutAdminConstDeviceCookieMaxAge,
} from '@walnut-server/const/app/cookie'
import { AppTechCookieService, getWalnutAdminDeviceIdWithSource } from '@walnut-server/cookie'
import {
  WalnutAdminExceptionDeviceBanned,
  WalnutAdminExceptionDeviceLocked,
  WalnutAdminExceptionDeviceNotAcceptable,
} from '@walnut-server/exceptions/base/406'
import { WALNUT_ADMIN_LOCK } from '@walnut-server/lock'
import { isValidDeviceId, SysDeviceRepositoryService } from '@walnut-server/system'
import { resolveGuardRequestClientType } from './client-profile'

export const WalnutAdminConstDecoratorDeviceFreeKey = Symbol(
  'WALNUT_ADMIN_CONST_DECORATOR_DEVICE_FREE',
)

export function WalnutAdminGuardDeviceFree() {
  return SetMetadata(WalnutAdminConstDecoratorDeviceFreeKey, true)
}

@Injectable()
export class WalnutAdminGuardDevice implements CanActivate {
  private readonly logger = new Logger(WalnutAdminGuardDevice.name)

  constructor(
    private readonly reflector: Reflector,
    private readonly cacheDeviceService: AppTechCacheDeviceService,
    private readonly deviceRepo: SysDeviceRepositoryService,
    @Inject(WALNUT_ADMIN_LOCK) private readonly lockService: WalnutLockService,
    private readonly cookieService: AppTechCookieService,
    /**
     * 准入 PDP（K3）：`require_device` 的「要不要做」由 `evaluateDevice` 决策。
     * `@Optional` 只为单测/最小上下文（缺失时按 admin-web 最严档位 fail-closed）；
     * 生产组合根必定提供。
     */
    @Optional()
    private readonly authPolicyService?: AuthPolicyService,
  ) {}

  /**
   * （设备 cookie 死锁）后端纵深：**DEVICE_ID cookie 滑动续期**。背景：cookie 原先只在 `/system/device/initial` 写一次（30 天 maxAge、无续期），而前端
   * 的 `setupDeviceId` 只看 localStorage（有值就再也不 initial）⇒ 第 31 天起 cookie 消失、全站 40605，登录端点也在 DeviceGuard 之后 ⇒ 连重新登录都做不到（前端那一半的修复是 40605 自愈，见 admin 的 response 拦截器）。
   * 这里做「校验命中即检查续期窗口」：续期窗口（`SYSTEM:DEVICE:COOKIE_RENEW:<deviceId>`，TTL = 有效期的 80%）已过就重发 cookie 把 maxAge 拉满，于是 cookie 的剩余寿命恒
   * > 20%，永远不会走到 0。写 cookie 走 AppTechCookieService（与 initial 同一条腿、同签名/同属性），不新增旁路。只在**校验全通过**之后调用：被封禁/锁定的设备不该拿到新的 cookie。
   */
  private async renewDeviceCookieIfNeeded(request: IWalnutAdminExpressRequest, deviceId: string) {
    const shouldRenew = await this.cacheDeviceService.markDeviceCookieRenewed(deviceId)

    if (!shouldRenew) {
      return
    }

    this.cookieService.setResponseCookie(request, [
      {
        key: WalnutAdminConstCookieKeys.DEVICE_ID,
        value: deviceId,
        options: {
          maxAge: WalnutAdminConstDeviceCookieMaxAge,
        },
      },
    ])

    this.logger.debug(`Device cookie renewed (sliding): ${deviceId}`)
  }

  /**
   * 把设备事实写进请求级 `AuthContext`（K0：**只写不读**，不参与任何判定）。
   *
   * 只在「本 guard 会放行」的路径调用：被拒请求不留下半写入。`request.auth` 缺失
   * （中间件未注册 / 回滚态）时 no-op；已被冻结则 writer 抛错（装配 bug，不静默吞掉）。
   */
  private writeDeviceFacts(
    request: IWalnutAdminExpressRequest,
    resolution: IWalnutAdminDeviceIdResolution | undefined,
    verified: boolean,
    state?: IWalnutAdminAuthDeviceFacts['state'],
  ) {
    if (request.auth === undefined || resolution === undefined) {
      return
    }

    const facts: IWalnutAdminAuthDeviceFacts = {
      deviceId: resolution.deviceId,
      source: resolution.source,
      verified,
    }

    if (state !== undefined) {
      facts.state = state
    }

    setAuthContextDevice(request.auth, facts)
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const ctx = context.switchToHttp()
    const request = ctx.getRequest<IWalnutAdminExpressRequest>()

    const deviceFree = this.reflector.getAllAndOverride<boolean>(
      WalnutAdminConstDecoratorDeviceFreeKey,
      [context.getHandler(), context.getClass()],
    )

    if (deviceFree) {
      // `@DeviceFree` 直接放行，**不写** `context.device`（因此 verified 永远不成立；
      // native CAP 例外不得把 DeviceFree 当成「设备已验证」）。
      this.logger.debug('Device check bypassed for device-free endpoint')
      return true
    }

    const deviceResolution = getWalnutAdminDeviceIdWithSource(request)
    const hasUser = request.user !== undefined && request.user !== null
    const clientType = resolveGuardRequestClientType(request)

    // Device 义务由 AuthPolicyService 决策（legacy 模式复刻原 require_device 档位；
    // 策略读取失败 → 要求设备，fail-closed）。
    const decision =
      this.authPolicyService === undefined
        ? {
            requireDevice: true,
            source: 'policy-failure' as const,
            reason: 'policy_read_failed' as const,
          }
        : await this.authPolicyService.evaluateDevice({
            stage: hasUser ? 'post-auth' : 'pre-auth',
            subject: hasUser ? { clientType } : null,
            declaration: request.auth?.declaration ?? null,
            endpoint: { deviceFree: false },
          })

    // 端级档位 —— `auth_client_policy.require_device=false` 的端
    // 不强制设备身份；但**已提供**的合法 deviceId 仍走完整校验（封禁/锁定/IP 漂移），
    // 不把「不要求」解释成「不检查」。
    if (!decision.requireDevice) {
      const providedDeviceId = deviceResolution?.deviceId
      if (!isValidDeviceId(providedDeviceId)) {
        this.logger.debug(
          `Device check skipped: client ${clientType} does not require device identity`,
        )
        return true
      }
    }

    // 设备身份只认服务端签发形态（d1_ + 32 hex）；旧 HMAC 形态与伪造值在此拒绝，
    // 客户端走 40605 重新 initial。判据只此一处。cookie 优先，非浏览器端回落
    // `x-device-id`（同形态校验）；不用裸 cookie 读取 —— 签名错误时 cookie-parser 返回 false。
    const deviceId = deviceResolution?.deviceId

    if (!isValidDeviceId(deviceId)) {
      this.logger.warn(`Device ID missing or malformed: ${String(deviceId).slice(0, 12)}`)
      throw new WalnutAdminExceptionDeviceNotAcceptable()
    }

    // 噪声过滤，**不是安全边界** —— isPostman 已被 isDev 门住（生产恒 false），权威说明见 apps/api/src/middleware/src/user-agent.middleware.ts 的 isPostmanRuntimeRequest。
    if (request.isPostman) {
      this.logger.debug('Postman runtime request, bypassed device check')
      // 旁路放行：设备形态合法，但没有做存在性/封禁/锁定校验 ⇒ verified=false
      this.writeDeviceFacts(request, deviceResolution, false)
      return true
    }

    const cachedDevice = await this.cacheDeviceService.getSysDeviceCache(deviceId)

    // 缓存 miss 时回源库（sys_device.locked / banned 是落库真值），命中后回填
    // 缓存再走同一判定链 —— 缓存被清空/过期不再等价于「设备不存在」，也不放行。
    let deviceState = cachedDevice

    if (!deviceState) {
      const dbDevice = await this.deviceRepo.findDeviceByDeviceId(deviceId)

      if (!dbDevice) {
        this.logger.warn(`Device not found in cache or database: ${deviceId}`)
        throw new WalnutAdminExceptionDeviceNotAcceptable()
      }

      this.logger.debug(`Device cache miss, hydrated from database: ${deviceId}`)
      await this.cacheDeviceService.setSysDeviceCache(dbDevice)

      deviceState = {
        locked: dbDevice.locked,
        banned: dbDevice.banned,
        active: dbDevice.active,
        currentIp: dbDevice.ip as string,
      }
    }

    if (deviceState.currentIp && request.realIp && deviceState.currentIp !== request.realIp) {
      this.logger.warn(`Device IP changed: ${deviceId}`)
      const lockKey = `${WalnutAdminConstAppCacheKeys.APP_MURLOCK}:DEVICE:IP_CHANGE:${deviceId}`
      await this.lockService.runWithLock(lockKey, 200, async () => {
        const latest = await this.cacheDeviceService.getSysDeviceCache(deviceId)

        if (latest?.currentIp !== request.realIp) {
          await this.deviceRepo.updateIpAndLocation(deviceId, request.realIp)
        }
      })
    }

    if (deviceState.banned) {
      this.logger.warn(`Device banned: ${deviceId}`)
      throw new WalnutAdminExceptionDeviceBanned()
    }

    if (deviceState.locked) {
      this.logger.warn(`Device locked: ${deviceId}`)
      throw new WalnutAdminExceptionDeviceLocked()
    }

    // 校验全通过后按续期窗口重发 cookie（被封禁/锁定的设备走不到这里）
    await this.renewDeviceCookieIfNeeded(request, deviceId)

    // 全链路通过才写 device facts（K0：只写不读；state 此时必为 active）
    this.writeDeviceFacts(request, deviceResolution, true, 'active')

    this.logger.debug(`Device validated successfully: ${deviceId}`)
    return true
  }
}

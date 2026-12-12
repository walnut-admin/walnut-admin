import { Injectable } from '@nestjs/common'
import { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { toSettingBoolean } from '@walnut-server/const/app/setting'
import { WalnutAdminExceptionEndPointUnavailable } from '@walnut-server/exceptions/business/app'

/**
 * 扫码登录的开关读数（`app.auth.qrcode`，计划 §7.3 Q1）。
 *
 * 语义与其它登录通道一致：**未配置 / 关闭 = fail-closed（50301）**。
 * 读取只走 setting 缓存通道（`AppTechCacheAppSettingsService`），不直连 `app_setting`；
 * create / status / scan / confirm / cancel / exchange 每个操作都先过本方法，
 * 因此开关在流程中途被关掉时，后续请求同样 50301。
 */
@Injectable()
export class LoginIntentSettingService {
  constructor(private readonly cacheAppSettingsService: AppTechCacheAppSettingsService) {}

  /** 开关值：缺失 / 非 1 → false（未配置按关闭处理，不默认放行） */
  async isQrEnabled(): Promise<boolean> {
    const all = await this.cacheAppSettingsService.getAppSettings()

    if (all === null || !Object.hasOwn(all, WalnutAdminConstAppSettingKeys.APP_AUTH_QR)) {
      return false
    }

    return toSettingBoolean(all[WalnutAdminConstAppSettingKeys.APP_AUTH_QR as keyof typeof all])
  }

  /** 关闭态统一 50301（不区分「未配置」与「显式关闭」） */
  async assertQrEnabled(): Promise<void> {
    if (await this.isQrEnabled()) {
      return
    }

    throw new WalnutAdminExceptionEndPointUnavailable()
  }
}

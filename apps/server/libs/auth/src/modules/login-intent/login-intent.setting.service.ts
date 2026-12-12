import { Injectable } from '@nestjs/common'
import { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { toSettingBoolean } from '@walnut-server/const/app/setting'
import { WalnutAdminExceptionEndPointUnavailable } from '@walnut-server/exceptions/business/app'

/**
 * 扫码登录 / 本机桌面端一键登录的开关读数（`app.auth.qrcode` / `app.auth.deviceLogin`）。
 *
 * 语义与其它登录通道一致：**未配置 / 关闭 = fail-closed（50301）**。
 * 读取只走 setting 缓存通道（`AppTechCacheAppSettingsService`），不直连 `app_setting`；
 * 每个操作都先过本方法，因此开关在流程中途被关掉时，后续请求同样 50301。
 */
@Injectable()
export class LoginIntentSettingService {
  constructor(private readonly cacheAppSettingsService: AppTechCacheAppSettingsService) {}

  /** QR 开关值：缺失 / 非 1 → false（未配置按关闭处理，不默认放行） */
  async isQrEnabled(): Promise<boolean> {
    return this.readSwitch(WalnutAdminConstAppSettingKeys.APP_AUTH_QR)
  }

  /** 关闭态统一 50301（不区分「未配置」与「显式关闭」） */
  async assertQrEnabled(): Promise<void> {
    if (await this.isQrEnabled()) {
      return
    }

    throw new WalnutAdminExceptionEndPointUnavailable()
  }

  /**
   * 桌面一键登录开关（`app.auth.deviceLogin`）：同样的 fail-closed 读法。
   * 注意设备 intent 还要求 `DESKTOP_SUMMARY_PRIVATE_KEY` 可用（由
   * `LoginIntentSummaryService.assertSigningAvailable` 单独把关），
   * 两处任一不满足都按功能关闭处理。
   */
  async isDeviceLoginEnabled(): Promise<boolean> {
    return this.readSwitch(WalnutAdminConstAppSettingKeys.APP_AUTH_DEVICE_LOGIN)
  }

  /** 桌面一键登录关闭态统一 50301 */
  async assertDeviceLoginEnabled(): Promise<void> {
    if (await this.isDeviceLoginEnabled()) {
      return
    }

    throw new WalnutAdminExceptionEndPointUnavailable()
  }

  /** 开关读数唯一入口：缺失 / 非 1 都按关闭处理 */
  private async readSwitch(
    key: (typeof WalnutAdminConstAppSettingKeys)[keyof typeof WalnutAdminConstAppSettingKeys],
  ): Promise<boolean> {
    const all = await this.cacheAppSettingsService.getAppSettings()

    if (all === null || !Object.hasOwn(all, key)) {
      return false
    }

    return toSettingBoolean(all[key as keyof typeof all])
  }
}

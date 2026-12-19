import { Injectable } from '@nestjs/common'
import { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { isWalnutAdminPolicyManagedSettingKey } from '@walnut-server/const/app/policy-setting'

import { runAfterCommit } from '@walnut-server/db'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { omitUndefined } from '@walnut-server/utils'

import {
  AppSettingDTOCreateRequest,
  AppSettingDTOListRequest,
  AppSettingDTOUpdateRequest,
} from './dto/setting.dto'
import { AppSettingRepositoryService } from './repo/setting.repo.service'
import { AppSettingBasicRepository } from './setting.basic.repository'

/**
 * 通用 `app_setting` 写接口禁入策略 / 安全 / 访问配置键：
 * 这些键已迁移到 Policy Center（schema / 校验 / CAS / revision / reason / observe-enforce）
 * 或退化为代码不变量 / 去重合并；通用设置页不得绕过策略中心（ADR 0045）。
 */
function assertGenericSettingKeyWritable(key: string | null | undefined): void {
  if (isWalnutAdminPolicyManagedSettingKey(key)) {
    throw new WalnutAdminExceptionBadRequest({
      _devMsg: `settingKey ${String(key)} 已迁移到 Policy Center / 代码不变量，不能通过通用 app_setting 接口写入；请使用策略中心 API（带 expectedVersion 与 reason）`,
    })
  }
}

/**
 * B4 迁移（service 层）：除 Mongo model 注入摘除（原本就未使用）外零逻辑改动；
 * 缓存刷新链路（create/update → extractAppSettingIntoCache）原样保留。
 *
 * 角色策略（app.functional.role）已迁移 Policy Center：其写入校验 / 版本 / epoch bump /
 * 授权快照失效都在 PolicyCenterService.afterFamilyMutation 收口，本服务只处理通用设置。
 */
@Injectable()
export class AppSettingService {
  constructor(
    private readonly settingBasicRepo: AppSettingBasicRepository,
    private readonly cacheAppSettingsService: AppTechCacheAppSettingsService,
    private readonly settingRepoService: AppSettingRepositoryService,
  ) {}

  /**
   * 写通道收口：重提取 APP:SETTING 投影（含 Policy Center 迁移键）在 `runAfterCommit` 里 ——
   * 事务内推迟到提交后（无事务时就地执行），同进程 APP:SETTING memo 会在 setAppSettings 清掉。
   */
  private async refreshSettingsAfterWrite(): Promise<void> {
    await runAfterCommit(async () => {
      await this.settingRepoService.extractAppSettingIntoCache()
    })
  }

  // base CRUD
  async create(dto: AppSettingDTOCreateRequest) {
    assertGenericSettingKeyWritable(dto.settingKey)

    const created = await this.settingBasicRepo.create(dto)

    await this.refreshSettingsAfterWrite()

    return created
  }

  async read(id: string) {
    return this.settingBasicRepo.readById(id)
  }

  async update(id: string, dto: AppSettingDTOUpdateRequest) {
    const before = await this.settingBasicRepo.readById(id)

    // 迁移键的 legacy 行也不允许经通用接口改写（改名离开 / 改名进入都拒绝）
    assertGenericSettingKeyWritable(before.settingKey)
    assertGenericSettingKeyWritable(dto.settingKey)

    // 真 PATCH（F2）：未提供的键保持 undefined 且不进 UPDATE
    const updated = await this.settingBasicRepo.update(id, omitUndefined(dto))

    await this.refreshSettingsAfterWrite()

    return updated
  }

  async list(params: AppSettingDTOListRequest) {
    return this.settingBasicRepo.list(params)
  }

  // get auth form settings
  async getAuthSettings() {
    const res = await this.cacheAppSettingsService.getAppSettings()
    const emailConfig = await this.cacheAppSettingsService.getAuthEmailConfig()
    const smsConfig = await this.cacheAppSettingsService.getAuthSmsConfig()
    const githubConfig = await this.cacheAppSettingsService.getAuthOAuthGitHubConfig()
    const giteeConfig = await this.cacheAppSettingsService.getAuthOAuthGiteeConfig()
    const opaqueConfig = await this.cacheAppSettingsService.getAuthOpaqueConfig()
    const googleConfig = await this.cacheAppSettingsService.getAuthOAuthGoogleConfig()

    // 整表缓存缺失（未预热 / 被外部清空）时按开关关闭 fail-closed，不因 undefined 下标抛 TypeError；
    // 正常投影下这两键由 Policy Center descriptor 默认值提供（0 = 关闭）。
    const allSettings = res as unknown as Record<string, string> | null | undefined
    const qrcodeRaw = allSettings?.[WalnutAdminConstAppSettingKeys.APP_AUTH_QR]
    const deviceLoginRaw = allSettings?.[WalnutAdminConstAppSettingKeys.APP_AUTH_DEVICE_LOGIN]

    return {
      email: +emailConfig.authEnable === 1,
      phone: +smsConfig.authEnable === 1,
      qrcode: +(qrcodeRaw ?? 0) === 1,
      // 本机桌面端一键登录入口（默认 0；未开启时前端不渲染按钮、/auth/device/* 50301）
      deviceLogin: +(deviceLoginRaw ?? 0) === 1,
      gitee: +giteeConfig.authEnable === 1,
      github: +githubConfig.authEnable === 1,
      google: +googleConfig.authEnable === 1,
      opaque: {
        enable: +opaqueConfig.authEnable === 1,
        register: +opaqueConfig.register === 1,
        forget: +opaqueConfig.forget === 1,
      },
    }
  }

  // get frontend settings
  async getFrontendSettings() {
    const res = await this.cacheAppSettingsService.getFunctionalFrontend()
    return {
      fullScreen: +res.fullScreen === 1,
      locale: +res.locale === 1,
      dark: +res.dark === 1,
      search: +res.search === 1,
    }
  }

  // get private settings
  async getPrivateSettings() {
    const frontendMaskUrl = await this.cacheAppSettingsService.getFunctionalFrontMaskUrl()
    const frontendHijackRefresh =
      await this.cacheAppSettingsService.getFunctionalFrontHijackRefresh()
    const frontendWatermark = await this.cacheAppSettingsService.getFunctionalFrontWatermark()
    const frontendTransition = await this.cacheAppSettingsService.getFunctionalFrontTransition()

    return {
      maskUrl: {
        status: frontendMaskUrl.status,
        mode: frontendMaskUrl.scope,
        value: frontendMaskUrl.globalValue,
      },
      hijackRefresh: {
        status: frontendHijackRefresh.status,
        mode: frontendHijackRefresh.scope,
        value: frontendHijackRefresh.globalValue,
      },
      watermark: {
        status: frontendWatermark.status,
        mode: frontendWatermark.scope,
        value: frontendWatermark.globalValue,
      },
      transition: {
        status: frontendTransition.status,
        mode: frontendTransition.scope,
        value: frontendTransition.globalValue,
      },
    }
  }
}

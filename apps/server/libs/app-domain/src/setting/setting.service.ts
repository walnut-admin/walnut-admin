import { Injectable } from '@nestjs/common'
import { AppTechCacheAppSettingsService, AppTechCacheAuthzService } from '@walnut-server/cache'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'

import { runAfterCommit } from '@walnut-server/db'
import {
  DataScopeService,
  isWalnutDataScopeSettingKey,
  SysRoleRepoService,
} from '@walnut-server/system'
import { omitUndefined } from '@walnut-server/utils'

import {
  AppSettingDTOCreateRequest,
  AppSettingDTOListRequest,
  AppSettingDTOUpdateRequest,
} from './dto/setting.dto'
import { AppSettingRepositoryService } from './repo/setting.repo.service'
import { AppSettingBasicRepository } from './setting.basic.repository'
import { assertDefaultRoleAssignable } from './setting.role-validation'

/**
 * B4 迁移（service 层）：除 Mongo model 注入摘除（原本就未使用）外零逻辑改动；
 * 缓存刷新链路（create/update → extractAppSettingIntoCache）原样保留。
 */
@Injectable()
export class AppSettingService {
  constructor(
    private readonly settingBasicRepo: AppSettingBasicRepository,
    private readonly cacheAppSettingsService: AppTechCacheAppSettingsService,
    private readonly cacheAuthzService: AppTechCacheAuthzService,
    private readonly settingRepoService: AppSettingRepositoryService,
    private readonly dataScopeService: DataScopeService,
    private readonly roleRepoService: SysRoleRepoService,
  ) {}

  /**
   * 写通道收口（/ L2，关闭 DESIGN-ISSUES）：重提取 APP:SETTING + 按需 bump 数据权限 epoch，两者同包在 `runAfterCommit` 里 —— 事务内推迟到提交后（无事务时就地执行），且 bump 一定发生在新设置进缓存之后（新世代的首个描述符计算必须读到新设置；同进程 APP:SETTING memo 已在 setAppSettings 里清掉）。
   * `app.functional.role` 判定吃 before/after 两个 key：改名**离开**该键同样要 bump（effective roleMode 会回落到默认值）。方向只会失效，多 bump 无害。
   */
  private async refreshSettingsAndBumpEpochIfNeeded(
    ...settingKeys: Array<string | null | undefined>
  ): Promise<void> {
    await runAfterCommit(async () => {
      await this.settingRepoService.extractAppSettingIntoCache()

      if (settingKeys.some(isWalnutDataScopeSettingKey)) {
        await this.dataScopeService.bumpEpoch()
        // 配置收紧/放宽不强制重登 —— 只清用户授权快照，下一请求按新
        // roleMode 重算（不 INCR 版本）。
        await this.cacheAuthzService.invalidateAllAuthzSnapshots()
      }
    })
  }

  // base CRUD
  async create(dto: AppSettingDTOCreateRequest) {
    // 写通道收口：defaultRole 不能是 safe role / root / developer / 停用 /
    // 跨 realm 角色；非法值在落库前拒绝（40000/40099）。
    if (dto.settingKey === WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_ROLE) {
      await assertDefaultRoleAssignable(dto.settingValue, this.roleRepoService)
    }

    const created = await this.settingBasicRepo.create(dto)

    await this.refreshSettingsAndBumpEpochIfNeeded(dto.settingKey)

    return created
  }

  async read(id: string) {
    return this.settingBasicRepo.readById(id)
  }

  async update(id: string, dto: AppSettingDTOUpdateRequest) {
    // 改名离开 app.functional.role 也要 bump —— 更新前读旧 key（app_setting 是低写小表，
    // 多一次点查可接受；repo 的 update 内部读不回传 before）
    const before = await this.settingBasicRepo.readById(id)

    // 真 PATCH 语义下按「更新后的有效值」校验：只改 settingName 时
    // dto.settingValue 是 undefined，必须回落到库内旧值，不能跳过校验。
    const effectiveKey = dto.settingKey ?? before.settingKey
    if (effectiveKey === WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_ROLE) {
      await assertDefaultRoleAssignable(
        dto.settingValue ?? before.settingValue,
        this.roleRepoService,
      )
    }

    // 真 PATCH（F2）：未提供的键保持 undefined 且不进 UPDATE
    const updated = await this.settingBasicRepo.update(id, omitUndefined(dto))

    await this.refreshSettingsAndBumpEpochIfNeeded(before.settingKey, dto.settingKey)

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

    return {
      email: +emailConfig.authEnable === 1,
      phone: +smsConfig.authEnable === 1,
      qrcode: +res[WalnutAdminConstAppSettingKeys.APP_AUTH_QR as keyof typeof res] === 1,
      // 本机桌面端一键登录入口（默认 0；未开启时前端不渲染按钮、/auth/device/* 50301）
      deviceLogin:
        +res[WalnutAdminConstAppSettingKeys.APP_AUTH_DEVICE_LOGIN as keyof typeof res] === 1,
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

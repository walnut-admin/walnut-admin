import type { IWalnutAdminBlacklistRepository } from '@walnut-server/ip'
import type { EntityManager } from 'typeorm'
import { Injectable, Logger, Optional } from '@nestjs/common'
import { InjectDataSource } from '@nestjs/typeorm'
import { PolicyCenterService } from '@walnut-server/auth'
import { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheType } from '@walnut-server/const/app/cache'
import {
  isWalnutAdminMigratedAppSettingKey,
  isWalnutAdminPolicyManagedSettingKey,
  WalnutAdminConstMigratedAppSettingKeys,
  WalnutAdminConstMigratedAppSettingKeySet,
} from '@walnut-server/const/app/policy-setting'
import { runAfterCommit, WalnutPGConnectionName } from '@walnut-server/db'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { DataSource } from 'typeorm'
import { AppSettingEntity } from '../entity/setting.entity'

/**
 * app_setting 仓库（ADR 0045）：通用配置走原 PG findOne/save；迁移键（IP 黑名单端口等）
 * 委托 `PolicyCenterService`（唯一策略存储 / revision / 投影 / epoch 失效），不再写
 * app_setting 形成第二真源；`extractAppSettingIntoCache` 投影 Policy Center 迁移键有效值
 * （含 descriptor 默认值 / fail-closed 回落）进 `APP:SETTING` 缓存，现有 getter / guard
 * 消费者无需改读法。
 * `implements IWalnutAdminBlacklistRepository` 是 libs/ip 端口的编译期守护；绑定在
 * AppSettingsRepositoryModule（@Global）。
 */
@Injectable()
export class AppSettingRepositoryService implements IWalnutAdminBlacklistRepository {
  private readonly logger = new Logger(AppSettingRepositoryService.name)

  constructor(
    @InjectDataSource(WalnutPGConnectionName)
    private readonly dataSource: DataSource,

    private readonly cacheAppSettingsService: AppTechCacheAppSettingsService,

    // AppSettingsRepositoryModule 显式 import AuthPolicyCenterModule；单测可缺省
    // （缺省时迁移键写通道 fail-closed，绝不回落 app_setting 影子写）。
    @Optional()
    private readonly policyCenterService?: PolicyCenterService,
  ) {}

  private getManager(em?: EntityManager): EntityManager {
    return em ?? this.dataSource.manager
  }

  // extract all app setting into cache
  async extractAppSettingIntoCache() {
    // 数据权限：app_setting 在注册表豁免清单（全局配置，所有用户同一份），
    // 这里直连 repository 不构成 scope 绕过 —— 故不触发 no-restricted-syntax。
    const manager = this.getManager()
    const allAppSettings = await manager.getRepository(AppSettingEntity).find()

    // Policy Center 为迁移键唯一真源：旧 app_setting 遗留行不再投影进 APP:SETTING
    // （避免 legacy 行作为影子配置被消费者读回）
    const dataToCache: Record<string, string> = Object.fromEntries(
      allAppSettings
        .filter((i) => !isWalnutAdminPolicyManagedSettingKey(i.settingKey))
        .map((i) => [i.settingKey, i.settingValue]),
    )

    // 迁移键唯一投影来源 = Policy Center 有效值：包含 descriptor 默认值（fresh seed 无
    // sys_policy_value 行时仍与旧 app_setting seed 语义对齐）与 failClosedValue（读失败 /
    // 非法存储值保持 fail-closed）；policy-center 值覆盖默认值，legacy 行不再参与。
    let projectedFromPolicyCenter = false
    if (this.policyCenterService !== undefined) {
      try {
        const effective = await this.policyCenterService.getEffective({})
        for (const item of effective.items) {
          if (!WalnutAdminConstMigratedAppSettingKeySet.has(item.key)) continue
          dataToCache[item.key] = JSON.stringify(item.value)
          projectedFromPolicyCenter = true
        }
      } catch (error) {
        this.logger.warn(
          `[AppSetting] failed to project Policy Center effective values into APP:SETTING cache: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }

    // 单测 / 未装配 PolicyCenterService（或上述调用异常）时退回直接读 sys_policy_value 的
    // 兼容投影，不阻断通用设置刷新。
    if (!projectedFromPolicyCenter) {
      try {
        if (typeof (manager as { query?: unknown }).query === 'function') {
          const rows = await manager.query<Array<{ policy_key?: unknown; value?: unknown }>>(
            'SELECT policy_key, value FROM sys_policy_value WHERE policy_key = ANY($1::text[])',
            [WalnutAdminConstMigratedAppSettingKeys],
          )
          for (const row of Array.isArray(rows) ? rows : []) {
            if (
              typeof row.policy_key === 'string' &&
              WalnutAdminConstMigratedAppSettingKeySet.has(row.policy_key)
            ) {
              dataToCache[row.policy_key] = JSON.stringify(row.value)
            }
          }
        }
      } catch (error) {
        this.logger.warn(
          `[AppSetting] failed to project sys_policy_value into APP:SETTING cache: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }

    await this.cacheAppSettingsService.setAppSettings(dataToCache, {
      t: WalnutAdminConstAppCacheType.BUILT_IN,
    })

    return allAppSettings.length
  }

  /**
   * @description find app setting by key
   */
  async findAppSettingByKey<T>(key: string, em?: EntityManager): Promise<T | null> {
    if (isWalnutAdminMigratedAppSettingKey(key)) {
      if (this.policyCenterService === undefined) {
        throw new WalnutAdminExceptionBadRequest({
          _devMsg: `Policy Center service unavailable for migrated setting key ${key}`,
        })
      }
      const effective = await this.policyCenterService.getEffective({ key }, em)
      const item = effective.items.find((entry) => entry.key === key)
      if (item === undefined) return null
      if (item.readFailed) {
        throw new Error(`Policy Center effective read failed for migrated setting key ${key}`)
      }
      return item.value as T
    }

    const doc = await this.getManager(em)
      .getRepository(AppSettingEntity)
      .findOne({ where: { settingKey: key } })
    return doc && Reflect.has(doc, 'settingValue') ? (JSON.parse(doc.settingValue) as T) : null
  }

  /**
   * @description update app setting by key
   */
  async updateAppSettingByKey(key: string, value: string, em?: EntityManager) {
    if (isWalnutAdminPolicyManagedSettingKey(key)) {
      if (!isWalnutAdminMigratedAppSettingKey(key) || this.policyCenterService === undefined) {
        throw new WalnutAdminExceptionBadRequest({
          _devMsg: `settingKey ${key} 由 Policy Center / 代码不变量管理，不能经通用设置写通道更新`,
        })
      }
      // 统一走 Policy Center 写路径：schema 校验（含 defaultRole 完整判据）/ CAS /
      // revision / 投影刷新 / 角色 epoch + 授权快照失效
      await this.policyCenterService.updateFamilyValueSystem({
        key,
        value,
        reason: 'system:app-setting-write',
        em,
      })
      return
    }

    const repository = this.getManager(em).getRepository(AppSettingEntity)
    const doc = await repository.findOne({ where: { settingKey: key } })

    if (doc) {
      doc.settingValue = value
      await repository.save(doc)
    }

    // extract app setting into cache after transaction commit
    await runAfterCommit(async () => {
      await this.extractAppSettingIntoCache()
    })
  }
}

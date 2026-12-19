import type { IPolicyValueSchema } from '@walnut-server/auth/modules/policy-center/policy-center.registry'
import { CanActivate, ExecutionContext, Injectable, Logger } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import {
  parseLegacySettingValue,
  POLICY_FAMILY_BY_KEY,
  validatePolicyValue,
} from '@walnut-server/auth/modules/policy-center/policy-center.registry'
import { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import {
  IWalnutAdminConstAppSettingKeys,
  WalnutAdminConstAppSettingKeys,
} from '@walnut-server/const/app/cache'
import { isWalnutAdminMigratedAppSettingKey } from '@walnut-server/const/app/policy-setting'
import { WalnutAdminConstDecoratorFunctionalMetadataKey } from '@walnut-server/const/decorator/functional'

import { WalnutAdminExceptionEndPointUnavailable } from '@walnut-server/exceptions/business/app'
import { Recordable } from 'easy-fns-ts'

/** 功能开关开启值只接受数字 1 或数字字符串 "1"（布尔 true / 其它类型按损坏关闭处理） */
function isEnabledSwitchValue(value: unknown): boolean {
  if (typeof value === 'number') return value === 1
  if (typeof value === 'string') return value.trim() !== '' && Number(value) === 1
  return false
}

/**
 * 历史设置行允许缺省的可选字段（与 `AppTechCacheAppSettingsService` 的 fail-closed
 * getter 对齐）：email/phone 旧 JSON 行没有 `dailyLimit`，语义为 0（不限）。
 */
const MIGRATED_OBJECT_OPTIONAL_FIELDS: Readonly<Partial<Record<string, readonly string[]>>> = {
  [WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL]: ['dailyLimit'],
  [WalnutAdminConstAppSettingKeys.APP_AUTH_PHONE]: ['dailyLimit'],
}

interface IValidatedMigratedSetting {
  value: unknown
  schema: IPolicyValueSchema
}

@Injectable()
export class WalnutAdminGuardFunctional implements CanActivate {
  private readonly logger = new Logger(WalnutAdminGuardFunctional.name)

  constructor(
    private readonly reflector: Reflector,
    private readonly cacheAppSettingsService: AppTechCacheAppSettingsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const mainKey = this.reflector.getAllAndOverride<IWalnutAdminConstAppSettingKeys>(
      WalnutAdminConstDecoratorFunctionalMetadataKey.MAIN_KEY,
      [context.getHandler(), context.getClass()],
    )

    const detailKey: string = this.reflector.getAllAndOverride(
      WalnutAdminConstDecoratorFunctionalMetadataKey.DETAIL_KEY,
      [context.getHandler(), context.getClass()],
    )

    // 未配置态语义：安全敏感的迁移/策略管理键（app.auth.* 等）恒 fail-closed（缺失 /
    // 坏 JSON / 缺字段都按通道关闭 50301），避免缓存缺键或损坏时把已关闭的 OPAQUE /
    // OAuth 登录放行；通用前端功能键保留历史「缺省放行」口径，显式 defaultClosed 仍生效。
    const defaultClosed =
      this.reflector.getAllAndOverride<boolean>(
        WalnutAdminConstDecoratorFunctionalMetadataKey.DEFAULT_CLOSED,
        [context.getHandler(), context.getClass()],
      ) === true
    const failClosed = defaultClosed || isWalnutAdminMigratedAppSettingKey(mainKey)

    const settingCache = await this.cacheAppSettingsService.getAppSettings()

    if (
      settingCache === null ||
      typeof settingCache !== 'object' ||
      Array.isArray(settingCache) ||
      !Reflect.has(settingCache, mainKey)
    ) {
      this.logger.log(`Cache missing..., key: ${mainKey}`)
      if (failClosed) {
        throw new WalnutAdminExceptionEndPointUnavailable()
      }
      return true
    }

    const rawSetting = settingCache[mainKey as keyof typeof settingCache]

    // 迁移键缓存值是完整 schema 对象的 JSON 投影：只读 detailKey 会被部分对象绕过
    // （getter 已 fail-closed 全关）；先按 registry schema 校验完整形状，缺失/非法/部分对象一律拒绝。
    if (isWalnutAdminMigratedAppSettingKey(mainKey)) {
      const validated = this.validateMigratedSetting(mainKey, rawSetting)
      if (validated === null) {
        throw new WalnutAdminExceptionEndPointUnavailable()
      }

      if (validated.schema.kind === 'object') {
        if (!detailKey) {
          this.logger.warn(`Migrated object setting requires a detailKey..., key: ${mainKey}`)
          throw new WalnutAdminExceptionEndPointUnavailable()
        }

        const parsedMainData = validated.value as Recordable
        if (!Object.hasOwn(validated.schema.fields, detailKey)) {
          this.logger.warn(
            `DetailKey is not declared by the setting schema..., key: ${mainKey}, detailKey: ${detailKey}`,
          )
          throw new WalnutAdminExceptionEndPointUnavailable()
        }

        if (!isEnabledSwitchValue(parsedMainData[detailKey])) {
          throw new WalnutAdminExceptionEndPointUnavailable()
        }

        return true
      }

      if (detailKey) {
        this.logger.warn(
          `Scalar setting does not accept a nested detailKey..., key: ${mainKey}, detailKey: ${detailKey}`,
        )
        throw new WalnutAdminExceptionEndPointUnavailable()
      }

      if (!isEnabledSwitchValue(validated.value)) {
        throw new WalnutAdminExceptionEndPointUnavailable()
      }

      return true
    }

    // nested config with detail key（通用前端 functional 键口径保持不变）
    if (detailKey) {
      // 设置值是「管理端可写」的自由文本（Redis 里的 JSON 串），坏 JSON 不能把
      // 挂本 guard 的**整域**端点打成 50000 —— 解析失败按「设置缺失」语义收口：
      // failClosed 端点 50301，通用键放行，并留 warn 现场。
      const parsedMainData = this.parseMainData(rawSetting, mainKey)

      if (parsedMainData === null) {
        if (failClosed) {
          throw new WalnutAdminExceptionEndPointUnavailable()
        }
        return true
      }

      if (parsedMainData[detailKey] === undefined) {
        this.logger.log(`Cache missing..., key: ${mainKey}, detailKey: ${detailKey}`)
        if (failClosed) {
          throw new WalnutAdminExceptionEndPointUnavailable()
        }
        return true
      }

      if (!isEnabledSwitchValue(parsedMainData[detailKey])) {
        throw new WalnutAdminExceptionEndPointUnavailable()
      }
    } else {
      if (!isEnabledSwitchValue(rawSetting)) {
        throw new WalnutAdminExceptionEndPointUnavailable()
      }
    }

    return true
  }

  /**
   * 校验迁移设置值的完整形状：必须来自 JSON 投影（对象型键要求字符串），字段齐全
   * （email/phone 的 dailyLimit 兼容历史缺省）、类型与范围符合 Policy Center
   * registry schema；额外遗留字段（如 adminSignup）忽略但保留，与 getter 兼容口径一致。
   * 返回 null = 形状非法，调用方按 fail-closed 处理。
   */
  private validateMigratedSetting(
    mainKey: IWalnutAdminConstAppSettingKeys,
    raw: unknown,
  ): IValidatedMigratedSetting | null {
    const family = POLICY_FAMILY_BY_KEY.get(mainKey)
    if (family === undefined) {
      this.logger.warn(`Migrated setting has no policy registry family..., key: ${mainKey}`)
      return null
    }

    const schema = family.valueSchema

    if (schema.kind === 'object') {
      if (typeof raw !== 'string' || raw === '') {
        this.logger.warn(
          `Cache value is not a JSON string..., key: ${mainKey}, type: ${typeof raw}`,
        )
        return null
      }

      const parsed = parseLegacySettingValue(raw)
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        this.logger.warn(`Cache value is not a JSON object..., key: ${mainKey}`)
        return null
      }

      const record = parsed as Record<string, unknown>
      const optionalFields = new Set(MIGRATED_OBJECT_OPTIONAL_FIELDS[mainKey] ?? [])
      const normalized: Record<string, unknown> = {}
      for (const field of Object.keys(schema.fields)) {
        if (Object.hasOwn(record, field)) {
          normalized[field] = record[field]
        } else if (!optionalFields.has(field)) {
          this.logger.warn(
            `Cache value is missing required field..., key: ${mainKey}, field: ${field}`,
          )
          return null
        }
      }

      const issues = validatePolicyValue(family, normalized)
      if (issues.length > 0) {
        this.logger.warn(
          `Cache value shape is invalid..., key: ${mainKey}, issues: ${issues
            .map((issue) => issue.message)
            .join(', ')}`,
        )
        return null
      }

      return { value: normalized, schema }
    }

    const parsed = parseLegacySettingValue(raw)
    const issues = validatePolicyValue(family, parsed)
    if (issues.length > 0) {
      this.logger.warn(
        `Cache value shape is invalid..., key: ${mainKey}, issues: ${issues
          .map((issue) => issue.message)
          .join(', ')}`,
      )
      return null
    }

    return { value: parsed, schema }
  }

  /**
   * @description 解析功能开关的嵌套配置（JSON 串）
   * 返回 null = 值不可用（非字符串 / 空串 / 坏 JSON）—— 调用方按「设置缺失」语义处理。
   * 不抛错：单个坏值会连带该 guard 覆盖的所有端点不可用。
   */
  private parseMainData(raw: unknown, mainKey: IWalnutAdminConstAppSettingKeys): Recordable | null {
    if (typeof raw !== 'string' || raw === '') {
      this.logger.warn(`Cache value is not a JSON string..., key: ${mainKey}, type: ${typeof raw}`)
      return null
    }

    try {
      const parsed = JSON.parse(raw) as unknown

      // JSON.parse 的合法产物可能是数组 / 标量：只有对象能按 detailKey 取嵌套开关
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        this.logger.warn(`Cache value is not a JSON object..., key: ${mainKey}`)
        return null
      }

      return parsed
    } catch (error) {
      this.logger.warn(
        `Cache value is broken JSON, treat as missing..., key: ${mainKey}, error: ${error instanceof Error ? error.message : String(error)}`,
      )
      return null
    }
  }
}

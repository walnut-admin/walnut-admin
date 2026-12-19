import type { ValidationArguments, ValidatorConstraintInterface } from 'class-validator'
import type {
  IWalnutAdminConstSecurityLevel,
  IWalnutAdminConstVerifyMethod,
} from './sensitive.const'
import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { BACKUP_CODE_MAX_LENGTH, VERIFY_CODE_LENGTH } from '@walnut/contract'
import { Validate, ValidatorConstraint } from 'class-validator'
import {
  IWalnutAdminConstSecuritySensitiveType,
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
  WalnutAdminConstVerifyMethod,
} from './sensitive.const'

/**
 * （C10-1 微修复）：`credential` 的**条件**长度校验 —— 仅 method=mfa 时要求 6..20。
 *
 * 服务端校验核心本身 fail-closed（错码 / 超长一律 40000），这里补的是管道层防御纵深。
 * 6..20 与登录链 `SysUserMfaDeviceVerifyTotpDTO` 同源（`@walnut/contract` 的
 * `VERIFY_CODE_LENGTH` / `BACKUP_CODE_MAX_LENGTH`）：TOTP 6 位、备用码最多 20 字符。
 * 其余 method（email / sms）长度由各自 OTP 通道判定，这里一律跳过 —— 因此不能用
 * `@ValidateIf` 挂在字段上（它会把该字段的 IsString / IsNotEmpty 一并跳过），改用
 * 「条件内返回 true」的约束实现，基础校验始终生效。
 */
@ValidatorConstraint({ name: 'sensitiveCredentialMfaLength', async: false })
class SensitiveCredentialMfaLengthConstraint implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments): boolean {
    const { method } = args.object as SecuritySensitiveVerifyRequestDTO

    if (method !== WalnutAdminConstVerifyMethod.MFA) {
      return true
    }

    return (
      typeof value === 'string' &&
      value.length >= VERIFY_CODE_LENGTH &&
      value.length <= BACKUP_CODE_MAX_LENGTH
    )
  }

  defaultMessage(): string {
    return `credential must be ${VERIFY_CODE_LENGTH}-${BACKUP_CODE_MAX_LENGTH} characters when method is mfa`
  }
}

/**
 * 敏感操作检查的 wire 响应面。
 *
 * （F-28 同一口径）：下面三个字段随 `needsVerification` 分支出现 ——
 * 已授权时只有 `remainingSeconds`，需要验证时有 `availableMethods` /
 * `preferredMethod`，缺席的那个分支里键根本不出现。原先用「`?` 类型标记」表达，
 * 等于给「可空」造第二个真源；现在按本文件 F-28 的既有写法收口：类型写 `| null`，
 * 可选性由字段装饰器的 `default: null` 表达。响应面不做入参校验，wire 零变化。
 */
export class SecuritySensitiveCheckResponseDTO {
  constructor(partial?: Partial<SecuritySensitiveCheckResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldBoolean({
    swaggerOptions: {
      title: 'needs verification',
    },
  })
  needsVerification: boolean

  @WalnutAdminDecoratorFieldNumber({
    default: null,
    swaggerOptions: {
      title: 'remaining seconds',
    },
  })
  remainingSeconds: number | null

  @WalnutAdminDecoratorFieldEnum(() => WalnutAdminConstVerifyMethod, {
    default: null,
    isArray: true,
    swaggerOptions: {
      title: 'available methods',
    },
  })
  availableMethods: IWalnutAdminConstVerifyMethod[] | null

  @WalnutAdminDecoratorFieldEnum(() => WalnutAdminConstVerifyMethod, {
    default: null,
    swaggerOptions: {
      title: 'preferred method',
    },
  })
  preferredMethod: IWalnutAdminConstVerifyMethod | null
}

export class SecuritySensitiveVerifyRequestDTO {
  constructor(partial?: Partial<SecuritySensitiveVerifyRequestDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldEnum(() => WalnutAdminConstSecurityLevel, {
    swaggerOptions: {
      title: 'security level',
    },
  })
  level: IWalnutAdminConstSecurityLevel

  @WalnutAdminDecoratorFieldEnum(() => WalnutAdminConstVerifyMethod, {
    swaggerOptions: {
      title: 'verify method',
    },
  })
  method: IWalnutAdminConstVerifyMethod

  // 条件长度（仅 method=mfa，6..20）—— 见文件顶部约束类；email/sms 不受限。
  @Validate(SensitiveCredentialMfaLengthConstraint)
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'credential',
    },
  })
  credential: string

  /**
   * 40119 `meta.challengeId`：服务端在拒绝目标请求时签发的短时挑战（绑定本次 action / resource /
   * body / user / device / sid / realm）。verify 必须回传同一 challenge，凭据验证通过后才为
   * **这个目标请求**签发一次性 ticket（不再写设备级 15 分钟授权）。
   */
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'sensitive challenge id (from 40119 meta.challengeId)',
      description: 'one-time challenge bound to the exact target request; from 40119 meta',
    },
  })
  challengeId: string

  // F-28：字段可选性只由装饰器的 `default` 表达（AGENTS 硬规矩：DTO 不写 ? 与 !）——原先写 `operationType?` 且无 default，等于给「可空」造了第二个真源，调用侧只能靠
  // 非空断言（sensitive.controller 的 `dto.operationType!`）把它压回非空。
  // 语义：缺省 = 按 level 的整档策略（getOperationStrategy 的 operationType 参数可选）。
  @WalnutAdminDecoratorFieldEnum(() => WalnutAdminConstSecuritySensitiveType, {
    default: null,
    swaggerOptions: {
      title: 'operation type',
      description: 'sensitive operation type; omitted => use the level strategy',
    },
  })
  operationType: IWalnutAdminConstSecuritySensitiveType | null
}

/**
 * `POST /security/sensitive/verify` 成功后的 wire 响应。
 * `ticket` 为一次性高熵票据（只回给当前客户端一次；服务端只存 hash）；目标请求以
 * `X-Sign-Ticket: <ticket>` 重放一次，TTL 45s、消费即焚。`expiresAt` 为 epoch ms。
 */
export class SecuritySensitiveVerifyResponseDTO {
  constructor(partial?: Partial<SecuritySensitiveVerifyResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'one-time sensitive ticket',
      description: 'send back in X-Sign-Ticket on the single target-request replay',
    },
  })
  ticket: string

  @WalnutAdminDecoratorFieldNumber({
    swaggerOptions: {
      title: 'ticket expires at (epoch ms)',
    },
  })
  expiresAt: number
}

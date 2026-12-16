import { WalnutAdminDecoratorFieldString } from '@walnut-server/decorators/field'
import { RealPickType } from '@walnut-server/utils/dto'
import { BACKUP_CODE_MAX_LENGTH, VERIFY_CODE_LENGTH } from '@walnut/contract'
import { SysUserDeviceDTO } from '../../user_device/dto/user_device.dto'
import { SysUserMfaDTOBase } from '../dto/user_mfa.dto'

export class SysUserMfaDTO extends SysUserMfaDTOBase {
  constructor(partial?: Partial<SysUserMfaDTO>) {
    super()
    Object.assign(this, partial)
  }
}

/**
 * generate 也收再认证 ticket ：首绑/换绑必须证明持有一枚旧口令或 OTP。
 * 字段不挂 required 校验 —— 缺失/无效统一由服务层抛 40103（与 reauth 票据同码），
 * 不让「没带票」在 wire 层变成 40000 参数错误。
 */
export class SysUserMfaGenerateTotpDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    swaggerOptions: {
      title: 'one-time re-auth ticket (MFA_ENROLL)',
    },
  })
  reauthToken?: string
}

export class SysUserMfaGenerateTotpResponseDTO {
  constructor(partial?: Partial<SysUserMfaGenerateTotpResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'totp id',
    },
  })
  totpId: string

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'totp secret',
    },
  })
  secret: string

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'qr code',
    },
  })
  qrCode: string

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'account',
    },
  })
  account: string
}

export class SysUserMfaBindTotpDTO extends RealPickType(SysUserMfaDTOBase, ['name'] as const) {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    swaggerOptions: {
      title: 'one-time re-auth ticket (MFA_ENROLL)',
    },
  })
  reauthToken?: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: {
      maxLen: VERIFY_CODE_LENGTH,
      minLen: VERIFY_CODE_LENGTH,
      numberString: true,
    },
    swaggerOptions: {
      title: 'code',
    },
  })
  code: string

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'temp totp id',
    },
  })
  tempTotpId: string
}

export class SysUserMfaBindTotpResponseDTO {
  constructor(partial?: Partial<SysUserMfaBindTotpResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({
    isArray: true,
    swaggerOptions: {
      title: 'backup codes',
    },
  })
  backupCodes: string[]
}

export class SysUserMfaDeviceVerifyTotpDTO extends RealPickType(SysUserDeviceDTO, [
  'trusted',
] as const) {
  @WalnutAdminDecoratorFieldString({
    // 同一端点兼收 TOTP（6 位数字）与备用码（12 位字母数字，
    // 可带分隔符 → 最长 14 字符）—— 通道由 service 先 TOTP 后备用码回落判定。
    // 起上下限取 `@walnut/contract`（admin 验证码输入框引用同一份）。
    validateOptions: {
      maxLen: BACKUP_CODE_MAX_LENGTH,
      minLen: VERIFY_CODE_LENGTH,
    },
    swaggerOptions: {
      title: 'code',
    },
  })
  code: string
}
export class SysUserMfaUpdateStatusDTO extends RealPickType(SysUserMfaDTO, ['status'] as const) {}

/**
 * 重新生成备用码：需要一枚 MFA_ENROLL 再认证 ticket + 现有因子证明（当前 TOTP 或备用码）。
 * 字段可选/约束与 verify 同口径，缺失票由 service 抛 40103；错误码由 service 抛 40000。
 */
export class SysUserMfaRegenerateBackupCodesDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    swaggerOptions: {
      title: 'one-time re-auth ticket (MFA_ENROLL)',
    },
  })
  reauthToken?: string

  @WalnutAdminDecoratorFieldString({
    validateOptions: {
      maxLen: BACKUP_CODE_MAX_LENGTH,
      minLen: VERIFY_CODE_LENGTH,
    },
    swaggerOptions: {
      title: 'current TOTP code or one backup code (existing factor proof)',
    },
  })
  code: string
}

export class SysUserMfaRegenerateBackupCodesResponseDTO {
  constructor(partial?: Partial<SysUserMfaRegenerateBackupCodesResponseDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({
    isArray: true,
    swaggerOptions: {
      title: 'new backup codes (shown once; old codes are invalid immediately)',
    },
  })
  backupCodes: string[]
}

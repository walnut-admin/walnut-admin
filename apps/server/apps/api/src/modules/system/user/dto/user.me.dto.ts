import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { WalnutAdminDecoratorFieldObject } from '@walnut-server/decorators/field/object.decorator'
import {
  SysUserGenderConst,
  USER_AGE_MAX,
  USER_AGE_MIN,
  USER_AVATAR_MAX_LENGTH,
  USER_DESCRIPTION_MAX_LENGTH,
  USER_NICKNAME_MAX_LENGTH,
} from '@walnut/contract'
import { Transform } from 'class-transformer'

/**
 * 自助资料更新入参（app / admin 双域共用）：只含展示字段（BE-07），每个字段带
 * 契约常量驱动的长度 / 范围约束与「可显式清空为 null」语义；`nickName` 必须出现
 * （可为 null，避免空 body 静默成功）。**不含 `userName`**：登录标识与授权输入
 * 由全局 ValidationPipe（whitelist + forbidNonWhitelisted）直接判 40099。
 */
export class SysUserMeDTOUpdateProfileRequest {
  @WalnutAdminDecoratorFieldString({
    default: null,
    validateOptions: { maxLen: USER_NICKNAME_MAX_LENGTH, nullable: true },
    // 关掉 string 字段默认的 booleanString Transform：它会把「未提交」物化成 null，
    // 使必填 nullable 字段无法区分「缺键」与「显式清空」。缺键保持 undefined → IsString 拒绝。
    transformOptions: { req: { booleanString: false } },
    swaggerOptions: {
      title: 'user nick name',
      description: 'display name; required key, may be null',
      nullable: true,
    },
  })
  declare nickName: string | null

  @WalnutAdminDecoratorFieldString({
    default: null,
    validateOptions: {
      optional: true,
      maxLen: USER_DESCRIPTION_MAX_LENGTH,
      nullable: true,
    },
    transformOptions: { req: { booleanString: false } },
    swaggerOptions: {
      title: 'description',
      description: 'self introduction / bio',
      nullable: true,
    },
  })
  declare description: string | null

  @WalnutAdminDecoratorFieldString({
    default: null,
    validateOptions: { optional: true, maxLen: USER_AVATAR_MAX_LENGTH, nullable: true },
    transformOptions: { req: { booleanString: false } },
    swaggerOptions: {
      title: 'avatar',
      description: 'avatar URL (https/http or site-relative)',
      nullable: true,
    },
  })
  declare avatar: string | null

  @WalnutAdminDecoratorFieldNumber({
    default: null,
    validateOptions: {
      optional: true,
      int: true,
      min: USER_AGE_MIN,
      max: USER_AGE_MAX,
    },
    swaggerOptions: {
      title: 'age',
      description: `integer ${USER_AGE_MIN}..${USER_AGE_MAX}; null clears the value`,
      nullable: true,
    },
  })
  declare age: number | null

  // 与 SysUserDTOBase.gender 同一宽进口径：字典值列是字符串，只把数字字符串转数值，
  // 越枚举（如 '3'）仍由 IsEnum 判 40099；显式 null 由 optional 短路校验（清空语义）。
  @Transform(
    ({ value }: { value: unknown }) =>
      typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value))
        ? Number(value)
        : value,
    { toClassOnly: true },
  )
  @WalnutAdminDecoratorFieldEnum(() => SysUserGenderConst, {
    validateOptions: { optional: true },
    swaggerOptions: {
      title: 'gender',
      description: 'GB standard numeric enum; null clears to undescribed',
      example: SysUserGenderConst.UNDESCRIBED,
    },
  })
  declare gender: number
}

/**
 * 单种 MFA 因子的总状态行（`getUserMfaTotalStatus` 的固定形状：
 * 未绑定时 `{ status: false, verified: false }`）。
 */
export class SysUserMeMfaStatusMethodDTO {
  @WalnutAdminDecoratorFieldBoolean({
    swaggerOptions: {
      title: 'whether the mfa method is enabled',
    },
  })
  status: boolean

  @WalnutAdminDecoratorFieldBoolean({
    swaggerOptions: {
      title: 'whether the mfa method is verified (bound)',
    },
  })
  verified: boolean
}

/**
 * `GET /system/user/me/mfa-status` 响应 —— 当前用户 totp / webauthn 两种 MFA 因子的
 * 总状态（admin `views/me/tabs/security/tab2` 消费）。
 */
export class SysUserMeMfaStatusResponseDTO {
  @WalnutAdminDecoratorFieldObject(SysUserMeMfaStatusMethodDTO, {
    swaggerOptions: {
      title: 'totp status',
    },
  })
  totp: SysUserMeMfaStatusMethodDTO

  @WalnutAdminDecoratorFieldObject(SysUserMeMfaStatusMethodDTO, {
    swaggerOptions: {
      title: 'webauthn status',
    },
  })
  webauthn: SysUserMeMfaStatusMethodDTO
}

import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import { ApiProperty } from '@nestjs/swagger'
import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldDate,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { WalnutAdminDecoratorFieldObject } from '@walnut-server/decorators/field/object.decorator'
import { RealPickType } from '@walnut-server/utils/dto'
import { Expose } from 'class-transformer'
import { SysUserDeviceDTO } from '../../user_device/dto/user_device.dto'
import { SysUserMfaDTOBase } from '../dto/user_mfa.dto'

export class SysUserMfaWebauthnRegisterOptionsDTO extends RealPickType(SysUserMfaDTOBase, [
  'name',
] as const) {
  /** 一次性再认证 ticket（缺失/无效由服务层统一 40103） */
  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    swaggerOptions: { description: 'one-time re-auth ticket (MFA_ENROLL)' },
  })
  reauthToken?: string
}

// WebAuthn 选项 DTO：逐字段镜像 @simplewebauthn/server 的 *OptionsJSON，供 admin 类型使用。
// 纯文档元数据：不挂 @Type（避免 ClassSerializer 裁剪 wire），也不挂校验装饰器 ——
// `?` 是镜像外部协议可选键的唯一表达，不是必填性的第二真源。

/** 认证器 transport 联合（@simplewebauthn 的 AuthenticatorTransportFuture）。*/
const WebauthnAuthenticatorTransports = [
  'ble',
  'cable',
  'hybrid',
  'internal',
  'nfc',
  'smart-card',
  'usb',
]

/** 认证器提示联合（@simplewebauthn 的 PublicKeyCredentialHint）。*/
const WebauthnPublicKeyCredentialHints = ['hybrid', 'security-key', 'client-device']

const WebauthnUserVerificationRequirements = ['discouraged', 'preferred', 'required']

export class SysUserMfaWebauthnRpEntityDTO {
  @ApiProperty({ type: String, description: 'Relying Party name' })
  @Expose()
  name: string

  @ApiProperty({ type: String, description: 'Relying Party id (domain)', required: false })
  @Expose()
  id?: string
}

export class SysUserMfaWebauthnUserEntityDTO {
  @ApiProperty({ type: String, description: 'user handle (base64url)' })
  @Expose()
  id: string

  @ApiProperty({ type: String, description: 'user name' })
  @Expose()
  name: string

  @ApiProperty({ type: String, description: 'user display name' })
  @Expose()
  displayName: string
}

export class SysUserMfaWebauthnPubKeyCredParamDTO {
  @ApiProperty({ type: Number, description: 'COSE algorithm identifier' })
  @Expose()
  alg: number

  @ApiProperty({ type: String, enum: ['public-key'], description: 'credential type' })
  @Expose()
  type: 'public-key'
}

export class SysUserMfaWebauthnCredentialDescriptorDTO {
  @ApiProperty({ type: String, description: 'credential id (base64url)' })
  @Expose()
  id: string

  // v14 起上游 PublicKeyCredentialDescriptorJSON.type 由字面量 'public-key' 放宽为 string
  // （v14 发布说明：同批把 transports 类型放宽为 string[]）；镜像类型随之放宽，wire 值不变。
  @ApiProperty({ type: String, enum: ['public-key'], description: 'credential type' })
  @Expose()
  type: string

  @ApiProperty({
    type: [String],
    enum: WebauthnAuthenticatorTransports,
    description: 'authenticator transports',
    required: false,
  })
  @Expose()
  transports?: string[]
}

export class SysUserMfaWebauthnAuthenticatorSelectionDTO {
  @ApiProperty({
    type: String,
    enum: ['cross-platform', 'platform'],
    description: 'authenticator attachment',
    required: false,
  })
  @Expose()
  authenticatorAttachment?: string

  @ApiProperty({ type: Boolean, description: 'require resident key', required: false })
  @Expose()
  requireResidentKey?: boolean

  @ApiProperty({
    type: String,
    enum: WebauthnUserVerificationRequirements,
    description: 'resident key requirement',
    required: false,
  })
  @Expose()
  residentKey?: string

  @ApiProperty({
    type: String,
    enum: WebauthnUserVerificationRequirements,
    description: 'user verification requirement',
    required: false,
  })
  @Expose()
  userVerification?: string
}

export class SysUserMfaWebauthnExtensionInputsDTO {
  @ApiProperty({ type: String, description: 'appid extension input', required: false })
  @Expose()
  appid?: string

  @ApiProperty({ type: Boolean, description: 'credProps extension input', required: false })
  @Expose()
  credProps?: boolean

  @ApiProperty({ type: Boolean, description: 'hmacCreateSecret extension input', required: false })
  @Expose()
  hmacCreateSecret?: boolean

  @ApiProperty({ type: Boolean, description: 'minPinLength extension input', required: false })
  @Expose()
  minPinLength?: boolean
}

/** `POST /system/user/mfa/webauthn/register/options` 的 `options` 形态。*/
export class SysUserMfaWebauthnCreationOptionsDTO {
  @ApiProperty({ type: String, description: 'cryptographic challenge (base64url)' })
  @Expose()
  challenge: string

  @ApiProperty({ type: () => SysUserMfaWebauthnRpEntityDTO, description: 'relying party entity' })
  @Expose()
  rp: SysUserMfaWebauthnRpEntityDTO

  @ApiProperty({ type: () => SysUserMfaWebauthnUserEntityDTO, description: 'user entity' })
  @Expose()
  user: SysUserMfaWebauthnUserEntityDTO

  @ApiProperty({
    type: () => [SysUserMfaWebauthnPubKeyCredParamDTO],
    description: 'acceptable public key algorithms',
  })
  @Expose()
  pubKeyCredParams: SysUserMfaWebauthnPubKeyCredParamDTO[]

  @ApiProperty({ type: Number, description: 'timeout in ms', required: false })
  @Expose()
  timeout?: number

  @ApiProperty({
    type: String,
    enum: ['direct', 'enterprise', 'indirect', 'none'],
    description: 'attestation conveyance preference',
    required: false,
  })
  @Expose()
  attestation?: string

  @ApiProperty({
    type: () => [SysUserMfaWebauthnCredentialDescriptorDTO],
    description: 'credentials already registered by the user',
    required: false,
  })
  @Expose()
  excludeCredentials?: SysUserMfaWebauthnCredentialDescriptorDTO[]

  @ApiProperty({
    type: () => SysUserMfaWebauthnAuthenticatorSelectionDTO,
    description: 'authenticator selection criteria',
    required: false,
  })
  @Expose()
  authenticatorSelection?: SysUserMfaWebauthnAuthenticatorSelectionDTO

  @ApiProperty({
    type: () => SysUserMfaWebauthnExtensionInputsDTO,
    description: 'client extension inputs',
    required: false,
  })
  @Expose()
  extensions?: SysUserMfaWebauthnExtensionInputsDTO

  @ApiProperty({
    type: [String],
    enum: WebauthnPublicKeyCredentialHints,
    description: 'authenticator hints',
    required: false,
  })
  @Expose()
  hints?: string[]
}

/** `POST /system/user/mfa/webauthn/authenticate/options` 的 `options` 形态。*/
export class SysUserMfaWebauthnRequestOptionsDTO {
  @ApiProperty({ type: String, description: 'cryptographic challenge (base64url)' })
  @Expose()
  challenge: string

  @ApiProperty({ type: Number, description: 'timeout in ms', required: false })
  @Expose()
  timeout?: number

  @ApiProperty({ type: String, description: 'relying party id (domain)', required: false })
  @Expose()
  rpId?: string

  @ApiProperty({
    type: () => [SysUserMfaWebauthnCredentialDescriptorDTO],
    description: 'credentials the client may use',
    required: false,
  })
  @Expose()
  allowCredentials?: SysUserMfaWebauthnCredentialDescriptorDTO[]

  @ApiProperty({
    type: String,
    enum: WebauthnUserVerificationRequirements,
    description: 'user verification requirement',
    required: false,
  })
  @Expose()
  userVerification?: string

  @ApiProperty({
    type: () => SysUserMfaWebauthnExtensionInputsDTO,
    description: 'client extension inputs',
    required: false,
  })
  @Expose()
  extensions?: SysUserMfaWebauthnExtensionInputsDTO

  @ApiProperty({
    type: [String],
    enum: WebauthnPublicKeyCredentialHints,
    description: 'authenticator hints',
    required: false,
  })
  @Expose()
  hints?: string[]
}

export class SysUserMfaWebauthnRegisterResponseDTO {
  constructor(partial: Partial<SysUserMfaWebauthnRegisterResponseDTO>) {
    Object.assign(this, partial)
  }

  @ApiProperty({
    type: () => SysUserMfaWebauthnCreationOptionsDTO,
    description: 'WebAuthn Register Options',
  })
  @Expose()
  options: SysUserMfaWebauthnCreationOptionsDTO

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: { description: 'WebAuthn Device Name' },
  })
  deviceName: string
}

export class SysUserMfaWebauthnRegisterVerifyDTO extends RealPickType(SysUserMfaDTOBase, [
  'name',
] as const) {
  /** 一次性再认证 ticket（finish 腿原子消费） */
  @WalnutAdminDecoratorFieldString({
    validateOptions: { optional: true },
    swaggerOptions: { description: 'one-time re-auth ticket (MFA_ENROLL)' },
  })
  reauthToken?: string

  @WalnutAdminDecoratorFieldObject(Object, {
    swaggerOptions: { description: 'WebAuthn 注册响应' },
    validateOptions: {
      any: true,
    },
  })
  response: RegistrationResponseJSON
}

export class SysUserMfaWebauthnAuthenticateOptionsDTO {
  constructor(partial: Partial<SysUserMfaWebauthnAuthenticateOptionsDTO>) {
    Object.assign(this, partial)
  }

  @ApiProperty({
    type: () => SysUserMfaWebauthnRequestOptionsDTO,
    description: 'WebAuthn Authenticate Options',
  })
  @Expose()
  options: SysUserMfaWebauthnRequestOptionsDTO
}

export class SysUserMfaWebauthnAuthenticateVerifyDTO extends RealPickType(SysUserDeviceDTO, [
  'trusted',
] as const) {
  @WalnutAdminDecoratorFieldObject(Object, {
    swaggerOptions: { description: 'WebAuthn 认证响应' },
    validateOptions: {
      any: true,
    },
  })
  response: AuthenticationResponseJSON
}

/**
 * 当前用户已注册 WebAuthn 凭证的管理元数据。
 * 永不返回公钥密文 / 完整认证器材料；`credentialIdPrefix` 只给前 8 位用于 UI 辨识。
 */
export class SysUserMfaWebauthnCredentialDTO {
  constructor(partial: Partial<SysUserMfaWebauthnCredentialDTO>) {
    Object.assign(this, partial)
  }

  /** sys_user_mfa 行主键（解绑目标 id） */
  @WalnutAdminDecoratorFieldString({})
  id: string

  /** 注册时用户填写的设备显示名 */
  @WalnutAdminDecoratorFieldString({})
  name: string

  /** 注册时的设备 id（松引用，不保证设备行仍存在） */
  @WalnutAdminDecoratorFieldString({})
  deviceId: string

  /** 凭据 id 前缀（base64url 前 8 位）；缺凭据 id 的坏行回 null */
  @WalnutAdminDecoratorFieldString({ swaggerOptions: { required: false, nullable: true } })
  credentialIdPrefix: string | null

  @WalnutAdminDecoratorFieldBoolean({})
  status: boolean

  @WalnutAdminDecoratorFieldDate({})
  createdAt: Date

  /** 最近一次 WebAuthn 认证成功时间；注册后从未使用为 null */
  @WalnutAdminDecoratorFieldDate({ swaggerOptions: { required: false, nullable: true } })
  lastUsedAt: Date | null
}

export class SysUserMfaWebauthnListDTO {
  constructor(partial: Partial<SysUserMfaWebauthnListDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldObject(SysUserMfaWebauthnCredentialDTO, { isArray: true })
  items: SysUserMfaWebauthnCredentialDTO[]
}

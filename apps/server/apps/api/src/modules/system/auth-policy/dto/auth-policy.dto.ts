import type {
  IWalnutAdminClientPolicyOnNewLogin,
  IWalnutAdminClientPolicyReplaceScope,
  IWalnutAdminClientPolicySource,
  IWalnutAdminClientType,
  IWalnutAdminLoginChannel,
  IWalnutAdminRealm,
} from '@walnut/contract'
import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldObject,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { CreateWalnutAdminResponseListDTO } from '@walnut-server/list'
import {
  CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS,
  CLIENT_POLICY_MAX_SESSIONS_MAX,
  CLIENT_POLICY_MAX_SESSIONS_MIN,
  CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS,
  CLIENT_POLICY_REASON_MAX_LENGTH,
  CLIENT_POLICY_REASON_MIN_LENGTH,
  ClientPolicyOnNewLogin,
  ClientPolicyReplaceScope,
  ClientPolicySource,
  ClientType,
  LoginChannel,
  Realm,
} from '@walnut/contract'

/** 每个字段的生效来源（响应内嵌对象） */
export class AuthClientPolicySourcesDTO {
  @WalnutAdminDecoratorFieldEnum(() => ClientPolicySource, {
    swaggerOptions: { title: 'allowConcurrent source' },
  })
  allowConcurrent: IWalnutAdminClientPolicySource

  @WalnutAdminDecoratorFieldEnum(() => ClientPolicySource, {
    swaggerOptions: { title: 'shareToken source' },
  })
  shareToken: IWalnutAdminClientPolicySource

  @WalnutAdminDecoratorFieldEnum(() => ClientPolicySource, {
    swaggerOptions: { title: 'maxSessions source' },
  })
  maxSessions: IWalnutAdminClientPolicySource

  @WalnutAdminDecoratorFieldEnum(() => ClientPolicySource, {
    swaggerOptions: { title: 'onNewLogin source' },
  })
  onNewLogin: IWalnutAdminClientPolicySource

  @WalnutAdminDecoratorFieldEnum(() => ClientPolicySource, {
    swaggerOptions: { title: 'replaceScope source' },
  })
  replaceScope: IWalnutAdminClientPolicySource

  @WalnutAdminDecoratorFieldEnum(() => ClientPolicySource, {
    swaggerOptions: { title: 'absoluteTtlSeconds source' },
  })
  absoluteTtlSeconds: IWalnutAdminClientPolicySource

  @WalnutAdminDecoratorFieldEnum(() => ClientPolicySource, {
    swaggerOptions: { title: 'allowedLoginChannels source' },
  })
  allowedLoginChannels: IWalnutAdminClientPolicySource

  @WalnutAdminDecoratorFieldEnum(() => ClientPolicySource, {
    swaggerOptions: { title: 'requireDevice source' },
  })
  requireDevice: IWalnutAdminClientPolicySource

  @WalnutAdminDecoratorFieldEnum(() => ClientPolicySource, {
    swaggerOptions: { title: 'requireSign source' },
  })
  requireSign: IWalnutAdminClientPolicySource

  @WalnutAdminDecoratorFieldEnum(() => ClientPolicySource, {
    swaggerOptions: { title: 'requireCap source' },
  })
  requireCap: IWalnutAdminClientPolicySource

  @WalnutAdminDecoratorFieldEnum(() => ClientPolicySource, {
    swaggerOptions: { title: 'requireMfa source' },
  })
  requireMfa: IWalnutAdminClientPolicySource

  @WalnutAdminDecoratorFieldEnum(() => ClientPolicySource, {
    swaggerOptions: { title: 'requireMfaSetup source' },
  })
  requireMfaSetup: IWalnutAdminClientPolicySource

  @WalnutAdminDecoratorFieldEnum(() => ClientPolicySource, {
    swaggerOptions: { title: 'status source' },
  })
  status: IWalnutAdminClientPolicySource
}

/**
 * 策略管理视图（响应）：每个配置字段的**生效值** + 来源 + 乐观锁版本。
 * 不叫 `*DTOBase` —— 它是独立 wire 形状，不参与 DTO-entity drift 的 recoverable 清单。
 */
export class AuthClientPolicyDTOView {
  @WalnutAdminDecoratorFieldEnum(() => ClientType, {
    swaggerOptions: { title: 'client type' },
  })
  clientType: IWalnutAdminClientType

  @WalnutAdminDecoratorFieldEnum(() => Realm, {
    swaggerOptions: { title: 'account realm (policy dimension, not derived from clientType)' },
  })
  realm: IWalnutAdminRealm

  @WalnutAdminDecoratorFieldBoolean({
    swaggerOptions: { title: 'allow concurrent sessions on this client' },
  })
  allowConcurrent: boolean

  @WalnutAdminDecoratorFieldBoolean({
    swaggerOptions: { title: 'allow token sharing across clients' },
  })
  shareToken: boolean

  @WalnutAdminDecoratorFieldNumber({
    swaggerOptions: { title: 'max sessions per user per client' },
  })
  maxSessions: number

  @WalnutAdminDecoratorFieldEnum(() => ClientPolicyOnNewLogin, {
    swaggerOptions: { title: 'new login policy' },
  })
  onNewLogin: IWalnutAdminClientPolicyOnNewLogin

  @WalnutAdminDecoratorFieldEnum(() => ClientPolicyReplaceScope, {
    swaggerOptions: { title: 'replace scope for new login' },
  })
  replaceScope: IWalnutAdminClientPolicyReplaceScope

  @WalnutAdminDecoratorFieldNumber({
    swaggerOptions: { title: 'effective absolute session TTL (seconds)' },
  })
  absoluteTtlSeconds: number

  @WalnutAdminDecoratorFieldEnum(() => LoginChannel, {
    isArray: true,
    swaggerOptions: { title: 'effective allowed login channels' },
  })
  allowedLoginChannels: readonly IWalnutAdminLoginChannel[]

  @WalnutAdminDecoratorFieldBoolean({
    swaggerOptions: { title: 'require device proof' },
  })
  requireDevice: boolean

  @WalnutAdminDecoratorFieldBoolean({
    swaggerOptions: { title: 'require request signature' },
  })
  requireSign: boolean

  @WalnutAdminDecoratorFieldBoolean({
    swaggerOptions: { title: 'require human verification (CAP)' },
  })
  requireCap: boolean

  @WalnutAdminDecoratorFieldBoolean({
    swaggerOptions: { title: 'require MFA' },
  })
  requireMfa: boolean

  @WalnutAdminDecoratorFieldBoolean({
    swaggerOptions: { title: 'require MFA setup (unbound users blocked)' },
  })
  requireMfaSetup: boolean

  @WalnutAdminDecoratorFieldBoolean({
    swaggerOptions: { title: 'client policy enabled' },
  })
  status: boolean

  @WalnutAdminDecoratorFieldNumber({
    swaggerOptions: { title: 'optimistic lock version (0 = inherited, no row)' },
  })
  version: number

  @WalnutAdminDecoratorFieldString({
    validateOptions: { nullable: true },
    swaggerOptions: {
      title: 'row updated at (ISO); null when inherited (no row)',
      format: 'date-time',
      nullable: true,
    },
  })
  updatedAt: string | null

  @WalnutAdminDecoratorFieldObject(AuthClientPolicySourcesDTO, {
    swaggerOptions: { title: 'per-field effective value source' },
  })
  sources: AuthClientPolicySourcesDTO
}

export class AuthClientPolicyDTOListResponse extends CreateWalnutAdminResponseListDTO(
  AuthClientPolicyDTOView,
) {}

/**
 * 部分更新：每个配置字段都可选、可空（`null` = 恢复继承）。
 * 不出现 `clientType` / `realm` / `status` —— 全局 whitelist 会把多余字段判 40099；
 * `status` 走独立启停端点。
 */
export class AuthClientPolicyDTOUpdateRequest {
  @WalnutAdminDecoratorFieldBoolean({
    validateOptions: { optional: true },
    swaggerOptions: { title: 'allow concurrent sessions (null = inherit)', nullable: true },
  })
  allowConcurrent?: boolean | null

  @WalnutAdminDecoratorFieldBoolean({
    validateOptions: { optional: true },
    swaggerOptions: { title: 'allow token sharing (null = inherit)', nullable: true },
  })
  shareToken?: boolean | null

  @WalnutAdminDecoratorFieldNumber({
    validateOptions: {
      optional: true,
      int: true,
      min: CLIENT_POLICY_MAX_SESSIONS_MIN,
      max: CLIENT_POLICY_MAX_SESSIONS_MAX,
    },
    swaggerOptions: { title: 'max sessions (null = inherit)', nullable: true },
  })
  maxSessions?: number | null

  @WalnutAdminDecoratorFieldEnum(() => ClientPolicyOnNewLogin, {
    validateOptions: { optional: true },
    swaggerOptions: { title: 'new login policy (null = inherit)', nullable: true },
  })
  onNewLogin?: IWalnutAdminClientPolicyOnNewLogin | null

  @WalnutAdminDecoratorFieldEnum(() => ClientPolicyReplaceScope, {
    validateOptions: { optional: true },
    swaggerOptions: { title: 'replace scope (null = inherit)', nullable: true },
  })
  replaceScope?: IWalnutAdminClientPolicyReplaceScope | null

  @WalnutAdminDecoratorFieldNumber({
    validateOptions: {
      optional: true,
      int: true,
      min: CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS,
      max: CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS,
    },
    swaggerOptions: { title: 'absolute TTL seconds (null = inherit)', nullable: true },
  })
  absoluteTtlSeconds?: number | null

  @WalnutAdminDecoratorFieldEnum(() => LoginChannel, {
    isArray: true,
    validateOptions: { optional: true },
    swaggerOptions: {
      title: 'allowed login channels whitelist (null = inherit; [] = all disabled)',
      nullable: true,
    },
  })
  allowedLoginChannels?: IWalnutAdminLoginChannel[] | null

  @WalnutAdminDecoratorFieldBoolean({
    validateOptions: { optional: true },
    swaggerOptions: { title: 'require device (null = inherit)', nullable: true },
  })
  requireDevice?: boolean | null

  @WalnutAdminDecoratorFieldBoolean({
    validateOptions: { optional: true },
    swaggerOptions: { title: 'require signature (null = inherit)', nullable: true },
  })
  requireSign?: boolean | null

  @WalnutAdminDecoratorFieldBoolean({
    validateOptions: { optional: true },
    swaggerOptions: { title: 'require CAP (null = inherit)', nullable: true },
  })
  requireCap?: boolean | null

  @WalnutAdminDecoratorFieldBoolean({
    validateOptions: { optional: true },
    swaggerOptions: { title: 'require MFA (null = inherit)', nullable: true },
  })
  requireMfa?: boolean | null

  @WalnutAdminDecoratorFieldBoolean({
    validateOptions: { optional: true },
    swaggerOptions: { title: 'require MFA setup (null = inherit)', nullable: true },
  })
  requireMfaSetup?: boolean | null

  @WalnutAdminDecoratorFieldNumber({
    validateOptions: { int: true, min: 0 },
    swaggerOptions: {
      title: 'expected optimistic lock version (0 = row absent, upsert)',
    },
  })
  expectedVersion: number

  @WalnutAdminDecoratorFieldString({
    validateOptions: {
      minLen: CLIENT_POLICY_REASON_MIN_LENGTH,
      maxLen: CLIENT_POLICY_REASON_MAX_LENGTH,
      // 纯空白不算有效原因（trim 后长度由 service 再判一次）
      pattern: /\S/,
    },
    swaggerOptions: {
      title: 'why this policy changes (audit only, not stored on the row)',
      minLength: CLIENT_POLICY_REASON_MIN_LENGTH,
      maxLength: CLIENT_POLICY_REASON_MAX_LENGTH,
    },
  })
  reason: string
}

/** 启停请求 */
export class AuthClientPolicyDTOStatusRequest {
  @WalnutAdminDecoratorFieldBoolean({
    swaggerOptions: { title: 'enable / disable this client' },
  })
  status: boolean

  @WalnutAdminDecoratorFieldNumber({
    validateOptions: { int: true, min: 0 },
    swaggerOptions: { title: 'expected optimistic lock version' },
  })
  expectedVersion: number

  @WalnutAdminDecoratorFieldString({
    validateOptions: {
      minLen: CLIENT_POLICY_REASON_MIN_LENGTH,
      maxLen: CLIENT_POLICY_REASON_MAX_LENGTH,
      pattern: /\S/,
    },
    swaggerOptions: {
      title: 'why this policy changes (audit only)',
      minLength: CLIENT_POLICY_REASON_MIN_LENGTH,
      maxLength: CLIENT_POLICY_REASON_MAX_LENGTH,
    },
  })
  reason: string
}

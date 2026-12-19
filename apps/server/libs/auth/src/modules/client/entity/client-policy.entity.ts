import type {
  IWalnutAdminClientPolicyOnNewLogin,
  IWalnutAdminClientPolicyReplaceScope,
  IWalnutAdminClientType,
  IWalnutAdminLoginChannel,
  IWalnutAdminRealm,
} from '@walnut/contract'
import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm'

/**
 * auth_client_policy —— 每 `(realm, clientType)` 的登录/会话/安全档位（K7b）。
 * 配置字段可空：NULL = 未显式配置 → env → contract 默认；status 不参与继承（无行=启用）。
 * @Column default 只是 DDL 默认，不是运行时缺省值；version 是乐观锁（每次写 +1）。
 * 无行/读取失败按内置默认 + env 兜底，本表不是登录硬依赖。
 */
@Index('uq_client_policy_realm_client_type', ['realm', 'clientType'], { unique: true })
@Entity({ name: 'auth_client_policy' })
export class AuthClientPolicyEntity {
  @PrimaryColumn({ type: 'uuid', name: 'id', default: () => 'gen_random_uuid()' })
  id: string

  /**
   * 账号域（`admin` / `app`）。DB 侧有 `CHECK ck_client_policy_realm`；同一 clientType
   * 可以在两个域下分别配置（K7b 的关键维度），因此唯一键必须是 `(realm, client_type)`。
   */
  @Column({ type: 'varchar', length: 16, name: 'realm' })
  realm: IWalnutAdminRealm

  /**
   * 端类型。DB 侧有值域 `CHECK ck_client_policy_client_type`
   *（179344 建表时创建，179346 只补 RT/审计两表的 CHECK、**没有删这条**），
   * 因此列类型收窄为 contract 的联合类型；读侧仍保留 `isWalnutAdminClientType`
   * 运行时校验作为纵深（约束被运维临时摘掉时不至于把任意字符串当策略）。
   */
  @Column({ type: 'varchar', length: 24, name: 'client_type' })
  clientType: IWalnutAdminClientType

  // NULL = 未显式配置（继承 env / 默认）
  @Column({ type: 'boolean', name: 'allow_concurrent', nullable: true, default: true })
  allowConcurrent: boolean | null

  @Column({ type: 'boolean', name: 'share_token', nullable: true, default: false })
  shareToken: boolean | null

  @Column({ type: 'integer', name: 'max_sessions', nullable: true, default: 5 })
  maxSessions: number | null

  // CHECK 在 migration（reject / replace / allow）
  @Column({ type: 'varchar', length: 16, name: 'on_new_login', nullable: true, default: 'reject' })
  onNewLogin: IWalnutAdminClientPolicyOnNewLogin | null

  // CHECK 在 migration（same_client / all_clients）
  @Column({
    type: 'varchar',
    length: 16,
    name: 'replace_scope',
    nullable: true,
    default: 'same_client',
  })
  replaceScope: IWalnutAdminClientPolicyReplaceScope | null

  // 本来就是「NULL = 继承」的唯一字段；179350 把同一语义推广到其余配置列
  @Column({ type: 'integer', name: 'absolute_ttl_seconds', nullable: true })
  absoluteTtlSeconds: number | null

  @Column({ type: 'boolean', name: 'require_device', nullable: true, default: true })
  requireDevice: boolean | null

  @Column({ type: 'boolean', name: 'require_sign', nullable: true, default: true })
  requireSign: boolean | null

  @Column({ type: 'boolean', name: 'require_cap', nullable: true, default: true })
  requireCap: boolean | null

  @Column({ type: 'boolean', name: 'require_mfa', nullable: true, default: false })
  requireMfa: boolean | null

  // NULL = 按 LOGIN_CHANNEL_POLICY 默认；显式数组 = 白名单（空数组 = 禁用全部通道）
  @Column({ type: 'jsonb', name: 'allowed_login_channels', nullable: true })
  allowedLoginChannels: IWalnutAdminLoginChannel[] | null

  // NULL = 按 REALM_POLICY 默认（admin true / app false）；端级覆盖
  @Column({ type: 'boolean', name: 'require_mfa_setup', nullable: true })
  requireMfaSetup: boolean | null

  // status 不参与继承：无行 = 启用；行内值恒为显式布尔
  @Column({ type: 'boolean', name: 'status', default: true })
  status: boolean

  /** 乐观锁版本（每次写入 +1；缺行 upsert 用 0 作为期望版本） */
  @Column({ type: 'integer', name: 'version', default: 1 })
  version: number

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt: Date
}

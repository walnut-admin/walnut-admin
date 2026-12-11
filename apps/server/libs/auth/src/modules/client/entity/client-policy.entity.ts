import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm'

/**
 * auth_client_policy —— 每 clientType 的登录 / 会话 / 安全档位（P1-3，2026-12-11）。
 *
 * - 一行 = 一个端的策略；`client_type` 单列唯一。
 * - **没有 `realm` 列**（179346 去重）：realm 由 clientType 按 contract 的
 *   `getRealmByClientType` 推导（映射是唯一规则），落库只会多一套可漂移的真源。
 * - `on_new_login` 决定同设备重复登录的语义：reject（40109，P1 之前的默认）/
 *   replace（撤销旧会话后签发）/ allow（并存，受 max_sessions 约束）。
 * - `absolute_ttl_seconds` 为空表示按推导出的 realm 默认（D5：admin 7 天 / app 30 天）。
 * - 服务端读取失败 / 无行时按内置默认 + env 兜底（见 AuthClientPolicyService），
 *   因此本表不是硬依赖，删行不会导致登录不可用。
 */
@Index('uq_client_policy_client_type', ['clientType'], { unique: true })
@Entity({ name: 'auth_client_policy' })
export class AuthClientPolicyEntity {
  @PrimaryColumn({ type: 'uuid', name: 'id', default: () => 'gen_random_uuid()' })
  id: string

  /**
   * 端类型。**有意保持 `string`**：`auth_client_policy.client_type` 没有值域 CHECK
   * （179346 只给 RT/审计两表补了 CHECK，策略表以「按 client_type 查行 + 读侧
   * `isWalnutAdminClientType` 校验、非法值回落默认端」为边界），DB 可能残留手工写入的
   * 任意值 —— 读腿必须能看见它并做运行时校验，不能收窄成联合类型假装合法。
   */
  @Column({ type: 'varchar', length: 24, name: 'client_type' })
  clientType: string

  @Column({ type: 'boolean', name: 'allow_concurrent', default: true })
  allowConcurrent: boolean

  @Column({ type: 'boolean', name: 'share_token', default: false })
  shareToken: boolean

  @Column({ type: 'integer', name: 'max_sessions', default: 5 })
  maxSessions: number

  // CHECK 在 migration（reject / replace / allow）
  @Column({ type: 'varchar', length: 16, name: 'on_new_login', default: 'reject' })
  onNewLogin: string

  // CHECK 在 migration（same_client / all_clients）
  @Column({ type: 'varchar', length: 16, name: 'replace_scope', default: 'same_client' })
  replaceScope: string

  @Column({ type: 'integer', name: 'absolute_ttl_seconds', nullable: true })
  absoluteTtlSeconds: number | null

  @Column({ type: 'boolean', name: 'require_device', default: true })
  requireDevice: boolean

  @Column({ type: 'boolean', name: 'require_sign', default: true })
  requireSign: boolean

  @Column({ type: 'boolean', name: 'require_cap', default: true })
  requireCap: boolean

  @Column({ type: 'boolean', name: 'require_mfa', default: false })
  requireMfa: boolean

  @Column({ type: 'boolean', name: 'status', default: true })
  status: boolean

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt: Date
}

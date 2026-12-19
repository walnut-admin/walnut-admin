import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, Unique } from 'typeorm'

/**
 * sys_policy_revision —— append-only 策略变更历史（策略键 / 作用域 / before/after /
 * actor / reason / mode / effectiveAt / expiresAt / version）。只 INSERT，不提供 UPDATE / DELETE API。
 * before/after 只存脱敏后的策略快照（不含密钥 / 口令 / PII）。
 */
@Unique('uq_policy_revision_kind_key_scope_version', ['kind', 'policyKey', 'scopeKey', 'version'])
@Index('idx_policy_revision_policy_key', ['policyKey'])
@Index('idx_policy_revision_scope_key', ['scopeKey'])
@Index('idx_policy_revision_version', ['version'])
@Index('idx_policy_revision_created_at', ['createdAt'])
@Entity({ name: 'sys_policy_revision' })
export class PolicyRevisionEntity {
  @PrimaryColumn({ type: 'uuid', name: 'id', default: () => 'gen_random_uuid()' })
  id: string

  @Column({ type: 'varchar', length: 24, name: 'kind', default: 'family-value' })
  kind: string

  @Column({ type: 'varchar', length: 128, name: 'policy_key' })
  policyKey: string

  @Column({ type: 'jsonb', name: 'scope', default: () => "'{}'::jsonb" })
  scope: Record<string, unknown>

  /** canonical scope JSON（唯一键 / 索引 / rollback 定位） */
  @Column({ type: 'text', name: 'scope_key', default: '{}' })
  scopeKey: string

  @Column({ type: 'jsonb', name: 'before', nullable: true })
  before: unknown

  @Column({ type: 'jsonb', name: 'after', nullable: true })
  after: unknown

  @Column({ type: 'uuid', name: 'actor_id', nullable: true })
  actorId: string | null

  @Column({ type: 'text', name: 'actor_name', nullable: true })
  actorName: string | null

  @Column({ type: 'text', name: 'reason' })
  reason: string

  @Column({ type: 'varchar', length: 16, name: 'mode', default: 'enforce' })
  mode: string

  @Column({ type: 'timestamptz', name: 'effective_at', default: () => 'now()' })
  effectiveAt: Date

  @Column({ type: 'timestamptz', name: 'expires_at', nullable: true })
  expiresAt: Date | null

  @Column({ type: 'integer', name: 'version' })
  version: number

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date
}

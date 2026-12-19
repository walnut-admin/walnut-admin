import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm'

/**
 * sys_policy_mode —— 每策略族/规则（可选作用域）的 observe / enforce 状态。
 * 默认 enforce；observe 允许仅限 descriptor.observeAllowed=true 的族，且必须带 expiresAt。
 * 过期 observe 在有效值计算时自动回落 enforce（不删行，留审计证据）。
 */
@Index('idx_policy_mode_policy_key', ['policyKey'])
@Entity({ name: 'sys_policy_mode' })
export class PolicyModeEntity {
  @PrimaryColumn({ type: 'varchar', length: 128, name: 'policy_key' })
  policyKey: string

  @PrimaryColumn({ type: 'text', name: 'scope_key', default: '{}' })
  scopeKey: string

  @Column({ type: 'jsonb', name: 'scope', default: () => "'{}'::jsonb" })
  scope: Record<string, unknown>

  @Column({ type: 'varchar', length: 16, name: 'mode', default: 'enforce' })
  mode: string

  @Column({ type: 'text', name: 'reason', nullable: true })
  reason: string | null

  @Column({ type: 'timestamptz', name: 'expires_at', nullable: true })
  expiresAt: Date | null

  @Column({ type: 'integer', name: 'version', default: 1 })
  version: number

  @Column({ type: 'uuid', name: 'updated_by', nullable: true })
  updatedBy: string | null

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt: Date
}

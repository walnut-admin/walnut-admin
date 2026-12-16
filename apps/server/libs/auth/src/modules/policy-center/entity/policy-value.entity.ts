import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm'

/**
 * sys_policy_value —— Policy Center 权威策略族值存储（含版本，写路径 has CAS + revision + 失效）。
 * 与 app_setting 的拆分：安全/策略族迁移后由本表作权威；旧 app_setting 仅作兼容回读与缓存投影来源。
 */
@Index('uq_policy_value_policy_key', ['policyKey'], { unique: true })
@Entity({ name: 'sys_policy_value' })
export class PolicyValueEntity {
  @PrimaryColumn({ type: 'uuid', name: 'id', default: () => 'gen_random_uuid()' })
  id: string

  @Column({ type: 'varchar', length: 128, name: 'policy_key' })
  policyKey: string

  @Column({ type: 'jsonb', name: 'value' })
  value: unknown

  @Column({ type: 'integer', name: 'version', default: 1 })
  version: number

  @Column({ type: 'uuid', name: 'updated_by', nullable: true })
  updatedBy: string | null

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt: Date
}

import type { IWalnutAdminRealm } from '@walnut/contract'
import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm'

/**
 * sys_role —— MongoDB `sys_role` 集合的 PostgreSQL 实体（phase2 4.2）。
 * - role_name 按 phase2 收紧 NOT NULL（旧库 null 行由 ETL 预检拦截，phase2 7.3）。
 * - 属性名 `order` 保持原样，列名因 ORDER 是 SQL 关键字改名 `sort_order`（phase2 2.1）——
 * 这正是列名必须显式声明、不能用全局命名策略的根因之一。
 * - 原 menus: ObjectId[] 拆为关联表 sys_role_menu（见 role-menu.entity.ts）。
 */
@Entity({ name: 'sys_role' })
export class SysRoleEntity {
  @PrimaryColumn({ type: 'uuid', name: 'id', default: () => 'gen_random_uuid()' })
  id: string

  // 角色名在 realm 内唯一（uq_sys_role_realm_name），不再是全局唯一
  @Index('uq_sys_role_realm_name', ['realm', 'roleName'], { unique: true })
  @Column({ type: 'text', name: 'role_name' })
  roleName: string

  /**
   * 账号域：admin / app；现有行迁移回填 admin。
   * 无单列索引（179346 删除 `idx_sys_role_realm`）：`uq_sys_role_realm_name`
   * 的 realm 前缀已覆盖按 realm 的过滤。CHECK `ck_sys_role_realm` 在 migration。
   */
  @Column({ type: 'varchar', length: 16, name: 'realm', default: 'admin' })
  realm: IWalnutAdminRealm

  @Column({ type: 'text', name: 'description', nullable: true })
  description: string | null

  @Column({ type: 'integer', name: 'sort_order', nullable: true })
  order: number | null

  @Column({ type: 'boolean', name: 'status', default: true })
  status: boolean

  // 数据权限六档：1=ALL 2=CUSTOM(部门清单 sys_role_dept) 3=DEPT 4=DEPT_AND_CHILD
  // 5=SELF 6=DEPT_OR_SELF；值集与 libs/const/src/app/dataScope.ts 同源。
  // DEFAULT 1 保证上线不缩小既有角色的可见面（CHECK 在 migration）。
  @Column({ type: 'smallint', name: 'data_scope', default: 1 })
  dataScope: number

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt: Date
}

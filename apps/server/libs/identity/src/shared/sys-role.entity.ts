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

  // 全局唯一角色名（uq_role_name）
  @Index('uq_role_name', ['roleName'], { unique: true })
  @Column({ type: 'text', name: 'role_name' })
  roleName: string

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

  // 角色显式安全属性（seed 控制；后台 API 只放开 requireMfa 编辑）：
  // is_super = 全量全局权限 + 越过显式角色名门；is_read_only = 只派生只读动作集；
  // require_mfa = 绑定该角色即要求 MFA；is_protected = 不可经角色 API 改/删。
  @Column({ type: 'boolean', name: 'is_super', default: false })
  isSuper: boolean

  @Column({ type: 'boolean', name: 'is_read_only', default: false })
  isReadOnly: boolean

  @Column({ type: 'boolean', name: 'require_mfa', default: true })
  requireMfa: boolean

  @Column({ type: 'boolean', name: 'is_protected', default: false })
  isProtected: boolean

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt: Date
}

import type { IWalnutAdminRealm, RoleModeType } from '@walnut/contract'
import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm'

/**
 * sys_user —— PostgreSQL 实体。
 * 列名全部显式 `@Column({ name })` 与 migration 逐列对齐，不注册全局 SnakeNamingStrategy
 * （保留字改名策略表达不了，且隐式全局命名违反仓库纪律）。
 * 主键默认值在 DB 端（migration 的 DEFAULT gen_random_uuid）；实体 default 只是同源声明，
 * 不用 @PrimaryGeneratedColumn('uuid')（会强制 v4）。实体只建不注册，运行时零变化。
 * FK / CHECK / partial / trgm 索引的 DDL 真源在 `apps/api/migrations/`；实体侧 @Index 与
 * migration 对齐（synchronize:false）。`*_created_at DESC` 与 trgm GIN 是 migration-only，
 * generate 对账出现这两类 diff 属预期。
 */
@Entity({ name: 'sys_user' })
export class SysUserEntity {
  @PrimaryColumn({ type: 'uuid', name: 'id', default: () => 'gen_random_uuid()' })
  id: string

  // 原 partial unique（$type: string 过滤）→ WHERE user_name IS NOT NULL，语义等价
  @Index('uq_user_name', { unique: true, where: '"user_name" IS NOT NULL' })
  @Column({ type: 'text', name: 'user_name', nullable: true })
  userName: string | null

  @Column({ type: 'text', name: 'nick_name', nullable: true })
  nickName: string | null

  // CHECK (age > 0) 由 migration 承担（schema 校验 int + positive）
  @Column({ type: 'integer', name: 'age', nullable: true })
  age: number | null

  // GB 标准（0/1/2/9），CHECK 枚举在 migration；DB 默认 9（UNDESCRIBED）
  @Column({ type: 'smallint', name: 'gender', default: 9 })
  gender: number

  @Column({ type: 'text', name: 'avatar', nullable: true })
  avatar: string | null

  @Column({ type: 'text', name: 'description', nullable: true })
  description: string | null

  @Column({ type: 'boolean', name: 'status', default: true })
  status: boolean

  // CHECK (IN ('switchable','combinable')) 在 migration（ck_user_role_mode）—— DB 值域
  // 只有两值，故类型收窄为 contract 的 RoleModeType
  @Column({ type: 'varchar', length: 16, name: 'role_mode', default: 'switchable' })
  roleMode: RoleModeType

  // 松引用 vs FK：这里按 phase2 建 FK（ON DELETE SET NULL），DDL 在 migration；
  // 列可空 = 用户无当前角色
  @Index('idx_user_current_role')
  @Column({ type: 'uuid', name: 'current_role_id', nullable: true })
  currentRole: string | null

  @Column({ type: 'boolean', name: 'mfa_setup', default: false })
  mfaSetup: boolean

  // 所属部门：可空（DEPT 档位对 NULL 默认拒绝），FK→sys_dept ON DELETE RESTRICT
  // 与 partial index idx_user_dept 的 DDL 在 migration。
  @Index('idx_user_dept', { where: '"dept_id" IS NOT NULL' })
  @Column({ type: 'uuid', name: 'dept_id', nullable: true })
  deptId: string | null

  // 原 roles: ObjectId[] 拆为关联表 sys_user_role（见 user-role.entity.ts）

  /**
   * 账号域：`admin`（后台）/ `app`（C 端）。现有行由迁移回填 admin；
   * 新用户按登录入口的 realm 写入。用户角色轴按 realm 过滤（app 用户不会进入
   * admin 角色轴）。
   * 无单列索引（179346 删除 `idx_sys_user_realm`）：用户查询按 id / user_name，
   * 角色轴过滤走 `sys_user_role` join，不按 `sys_user.realm` 过滤。
   * CHECK `ck_sys_user_realm` 在 migration。
   */
  @Column({ type: 'varchar', length: 16, name: 'realm', default: 'admin' })
  realm: IWalnutAdminRealm

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date

  // 由 UpdateDateColumn 维护（phase2 5.4：不用触发器；raw SQL UPDATE 必须显式 SET updated_at = now）
  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt: Date
}

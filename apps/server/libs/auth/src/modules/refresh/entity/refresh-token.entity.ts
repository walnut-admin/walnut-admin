import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm'

/**
 * auth_refresh_token —— MongoDB `auth_refresh_token` 集合的 PostgreSQL 实体（phase2 4.24）。
 * - 追加型大表：PK 默认 **uuidv7**（phase2 3.3 ）；`updatedAt: false` → 只有 created_at。
 * - user_id FK → sys_user ON DELETE CASCADE（用户彻底删除则其会话令牌随之失效，正确语义）。
 * - device_id 按**业务键** FK → sys_device(device_id) ON DELETE CASCADE（设备被删
 * 则会话令牌随之清理）。两条 FK 的 DDL 都在 migration。
 * - idx_rt_expired (expired_at) 服务过期清理 purge job（纳入 Phase 3 交付物）。
 */
@Index('idx_rt_user', ['userId'])
// 部分唯一索引（DDL 在 migration 1793370000000，由 1793450000000 扩为 `(user_id, device_id, client_type)`）—— 把「同设备同端未撤销现役行恒恰一行」这条
// 不变量从应用层约定下沉到 DB。只收 revoked = false：revoke-and-insert 轮换的历轮旧行
// 都是 revoked = true，不参与索引；synchronize 关闭，索引真源是 migration。
@Index('uq_rt_active_device_user', ['userId', 'deviceId', 'clientType'], {
  unique: true,
  where: '"revoked" = false',
})
@Entity({ name: 'auth_refresh_token' })
export class AuthRefreshTokenEntity {
  @PrimaryColumn({ type: 'uuid', name: 'id', default: () => 'uuidv7()' })
  id: string

  @Index('uq_jti', { unique: true })
  @Column({ type: 'text', name: 'jti' })
  jti: string

  @Column({ type: 'uuid', name: 'user_id' })
  userId: string

  @Index('idx_rt_device')
  @Column({ type: 'text', name: 'device_id' })
  deviceId: string

  // RT 行与会话的强关联（RT JWT 的 sid 落库）。旧行可空（滚动升级窗口），新行/轮换行必写；刷新时若行值非空且与 RT JWT sid 不一致 → 40102。
  // 无 `session_id` 索引（179346 删除 `idx_rt_session`）：会话列表按 user_id 取行后
  // 在应用层匹配 sid，刷新按 jti / 设备，没有「按 session_id 反查 RT」的 SQL 查询。
  @Column({ type: 'uuid', name: 'session_id', nullable: true })
  sessionId: string | null

  /**
   * 端类型（RT 行是端级会话策略与跨端混用拒绝的权威来源）。
   * 旧行由迁移回填 `admin-web`；新行按登录入口写入。
   * 注：`idx_rt_client_session` 无查询使用点（会话列表按 user_id、刷新按 jti/设备），
   * 复审后由迁移 1793450000000 删除，减少写放大。
   */
  @Column({ type: 'varchar', length: 24, name: 'client_type', default: 'admin-web' })
  clientType: IWalnutAdminClientType

  /**
   * 会话所属账号域（会话列表按 realm 过滤 / 审计归因）。
   * 旧行迁移回填 `admin`；新行按登录用户 realm 写入。
   * 快照列，保留（RT 行必须在用户改域/删除后仍能解释归属）；CHECK `ck_rt_realm` 在 migration。
   */
  @Column({ type: 'varchar', length: 16, name: 'realm', default: 'admin' })
  realm: IWalnutAdminRealm

  /**
   * 绝对会话上限。轮换不重置（滑动 `expiredAt` 可以续，绝对上限不能）。
   * 旧行迁移回填 `expired_at`；新行按 client policy / 默认写入。
   */
  @Column({ type: 'timestamptz', name: 'absolute_expires_at', nullable: true })
  absoluteExpiresAt: Date | null

  @Column({ type: 'text', name: 'encrypted_token' })
  encryptedToken: string

  @Index('idx_rt_expired')
  @Column({ type: 'timestamptz', name: 'expired_at' })
  expiredAt: Date

  @Column({ type: 'boolean', name: 'revoked', default: false })
  revoked: boolean

  /**
   * 存量跨端/跨域会话维护的会话键清理待办标记。
   * 只由维护任务在撤销 legacy 行时置 true（历史行由迁移 1793620000000 按同一判据回填），
   * Redis 会话键删除成功后清回 false —— 正常管理员 forceQuitOnline 行保持 false，不被重放。
   */
  @Column({ type: 'boolean', name: 'legacy_session_cleanup_pending', default: false })
  legacySessionCleanupPending: boolean

  // 取值 = WalnutAdminConstRevokeRTType（含 RT 轮换的 'rotate'），CHECK 在 migration；可空 = 未撤销
  @Column({ type: 'varchar', length: 24, name: 'revoke_reason', nullable: true })
  revokeReason: string | null

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date
}

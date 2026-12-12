import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm'

/**
 * sys_user_wechat —— 小程序微信绑定（app realm）。
 *
 * `(app_id, openid)` 唯一（同一手机号可绑多个微信，但每个 openid 只能绑一个 app 用户）；
 * `unionid` 可选，只做无歧义二次归并提示，不单独建号/登录。
 * **刻意不建 `session_key` 列**：微信会话密钥只在 code2Session 调用栈内，不落库/不返回/不进日志。
 * FK、CHECK 与索引的 DDL 真源在 migration。
 */
@Index('uq_user_wechat_app_openid', ['appId', 'openid'], { unique: true })
@Entity({ name: 'sys_user_wechat' })
export class SysUserWechatEntity {
  @PrimaryColumn({ type: 'uuid', name: 'id', default: () => 'gen_random_uuid()' })
  id: string

  @Index('idx_user_wechat_user')
  @Column({ type: 'uuid', name: 'user_id' })
  userId: string

  @Column({ type: 'varchar', length: 64, name: 'app_id' })
  appId: string

  @Column({ type: 'varchar', length: 128, name: 'openid' })
  openid: string

  @Index('idx_user_wechat_unionid', { where: '"unionid" IS NOT NULL' })
  @Column({ type: 'varchar', length: 128, name: 'unionid', nullable: true })
  unionid: string | null

  @Column({ type: 'boolean', name: 'status', default: true })
  status: boolean

  @Column({ type: 'timestamptz', name: 'last_login_at', nullable: true })
  lastLoginAt: Date | null

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt: Date
}

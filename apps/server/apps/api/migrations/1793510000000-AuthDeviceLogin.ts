// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 本机桌面端一键登录（H0a）：`sys_log_auth.type` 的 CHECK 增加 `'device'`。
 *
 * 背景：`@walnut/contract/audit` 的 `WalnutAdminConstDecoratorLogAuthType` 已新增
 * `DEVICE: 'device'`（登录日志落库值），基线 `ck_log_auth_type` 仍是旧值集；值集未同步
 * 的存量库会在这条审计日志写入时 23514（check_violation）。UP 幂等；DOWN 恢复
 * 不含 `device` 的原值集（存在 `type='device'` 的审计行时失败 —— 有意的，不静默丢审计）。
 *
 * 基线 `1792922206018-InitSchema` 已同步为含 `device` 的值集；本迁移只服务既有库。
 */
const LOG_AUTH_TYPES_WITH_DEVICE = `type IN ('opaque', 'qrcode', 'otp', 'emailAddress', 'phoneNumber', 'github', 'gitee', 'googleFedCM', 'wechat', 'device')`
const LOG_AUTH_TYPES_ORIGINAL = `type IN ('opaque', 'qrcode', 'otp', 'emailAddress', 'phoneNumber', 'github', 'gitee', 'googleFedCM', 'wechat')`

const UP_SQL = [
  `ALTER TABLE sys_log_auth DROP CONSTRAINT IF EXISTS ck_log_auth_type`,
  `ALTER TABLE sys_log_auth ADD CONSTRAINT ck_log_auth_type CHECK (${LOG_AUTH_TYPES_WITH_DEVICE})`,
]

const DOWN_SQL = [
  // 存在 type='device' 的行时这里失败（有意的，不静默丢审计）
  `ALTER TABLE sys_log_auth DROP CONSTRAINT IF EXISTS ck_log_auth_type`,
  `ALTER TABLE sys_log_auth ADD CONSTRAINT ck_log_auth_type CHECK (${LOG_AUTH_TYPES_ORIGINAL})`,
]

export class AuthDeviceLogin1793510000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const sql of UP_SQL) {
      await queryRunner.query(sql)
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const sql of DOWN_SQL) {
      await queryRunner.query(sql)
    }
  }
}

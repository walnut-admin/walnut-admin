// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 存量会话维护的会话键清理收敛标记（`auth_refresh_token.legacy_session_cleanup_pending`）。
 * 旧实现按 forceQuitOnline 倒序取最近 1000 行无限重试：成功行不清、>1000 漏、普通管理员行被卷入。
 * UP：加列（默认 false）+ 按 legacy 异常判据回填历史已撤销且 session_id 非空行 + `(created_at, id)` 部分索引。
 * 普通 forceQuitOnline 行保持 false，不再被重放；DOWN 只删本迁移新增对象；UP 幂等。
 */

/** 与 contract ClientTypeList 同值的 SQL 字面量（迁移不能走 @walnut-server/* 别名） */
const CLIENT_TYPE_IN = `('admin-web', 'admin-desktop', 'miniapp', 'mobile-app')`

const UP_SQL = [
  `ALTER TABLE auth_refresh_token
     ADD COLUMN IF NOT EXISTS legacy_session_cleanup_pending boolean NOT NULL DEFAULT false`,
  `UPDATE auth_refresh_token rt
      SET legacy_session_cleanup_pending = true
     FROM sys_user u
    WHERE u.id = rt.user_id
      AND rt.revoked = true
      AND rt.revoke_reason = 'forceQuitOnline'
      AND rt.session_id IS NOT NULL
      AND rt.legacy_session_cleanup_pending = false
      AND (
        rt.realm <> u.realm
        OR rt.client_type NOT IN ${CLIENT_TYPE_IN}
      )`,
  `CREATE INDEX IF NOT EXISTS idx_rt_legacy_cleanup_pending
     ON auth_refresh_token (created_at, id)
     WHERE legacy_session_cleanup_pending = true`,
]

const DOWN_SQL = [
  `DROP INDEX IF EXISTS idx_rt_legacy_cleanup_pending`,
  `ALTER TABLE auth_refresh_token
     DROP COLUMN IF EXISTS legacy_session_cleanup_pending`,
]

export class SessionMaintenanceRetry1793620000000 implements MigrationInterface {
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

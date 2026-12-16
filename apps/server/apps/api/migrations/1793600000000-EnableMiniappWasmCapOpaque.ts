// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 小程序 WXWebAssembly 适配落地：miniapp 具备 `capSolver='cap-wx'` 与 `opaqueClient:true`
 * （contract 唯一真源），两行 `(admin, miniapp)` / `(app, miniapp)` 的 `require_cap` 归一
 * NULL（继承 cap-wx 默认 true）；缺行补全 NULL + status=true；已存在行只清 require_cap
 * 并确保 status=true，其它列保留。DOWN 还原 require_cap=NULL（与 179350 归一后的历史形态
 * 一致）并护栏显式非 NULL 配置（不静默丢配置）；UP 幂等。
 */

const TARGET_ROWS_SQL = `(
  (realm = 'admin' AND client_type = 'miniapp')
  OR (realm = 'app' AND client_type = 'miniapp')
)`

const DOWN_EXPLICIT_CAP_GUARD = `DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM auth_client_policy
     WHERE ${TARGET_ROWS_SQL}
       AND require_cap IS NOT NULL
  ) THEN
    RAISE EXCEPTION '179360 down: miniapp 策略行 require_cap 已被显式配置；请先导出/还原为 NULL（不静默丢配置）';
  END IF;
END $$`

const UP_SQL = [
  // ── 1. 两行归一：require_cap = NULL（继承 cap-wx 能力默认 = true）+ status=true ──
  // 缺行补齐为全 NULL + status=true；已存在行只清 require_cap / 翻 status，保留其它显式配置。
  // -- row:{"realm":"admin","clientType":"miniapp","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"allowedLoginChannels":null,"requireMfaSetup":null,"status":true}

  // -- row:{"realm":"app","clientType":"miniapp","allowConcurrent":null,"shareToken":null,"maxSessions":null,"onNewLogin":null,"replaceScope":null,"absoluteTtlSeconds":null,"requireDevice":null,"requireSign":null,"requireCap":null,"requireMfa":null,"allowedLoginChannels":null,"requireMfaSetup":null,"status":true}

  `INSERT INTO auth_client_policy
     (realm, client_type, allow_concurrent, share_token, max_sessions,
      on_new_login, replace_scope, absolute_ttl_seconds,
      require_device, require_sign, require_cap, require_mfa,
      allowed_login_channels, require_mfa_setup, status)
   VALUES
     ('admin', 'miniapp', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true),
     ('app', 'miniapp', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true)
   ON CONFLICT (realm, client_type) DO UPDATE
      SET require_cap = NULL,
          status = true,
          updated_at = now()
    WHERE auth_client_policy.require_cap IS NOT NULL
       OR auth_client_policy.status = false`,
]

const DOWN_SQL = [
  DOWN_EXPLICIT_CAP_GUARD,
  // 还原为 NULL（179350 归一后的历史形态；旧 contract 下 miniapp capSolver=null）
  `UPDATE auth_client_policy
      SET require_cap = NULL,
          updated_at = now()
    WHERE ${TARGET_ROWS_SQL}`,
]

export class EnableMiniappWasmCapOpaque1793600000000 implements MigrationInterface {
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

// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 多端内核数据归一（179344 / 179346 的收尾）。
 * 1. 内置策略按 client_type 播种，`-- row:` 注释是 parity 真源。
 * 2. 旧种子的常量 TTL（604800 / 2592000）只对「创建后未编辑」的行归一为 NULL，让 env 兜底生效。
 * 3. app_setting 的 auth 数值字段 string → number；newUserSignup 强制 0（安全默认）。
 * 4. 角色 / 菜单唯一键保持全局口径（`uq_role_name` / `uq_menu_name`，见 InitSchema），不再拆分。
 * DOWN 不回滚数据归一；唯一键未变，无需恢复。
 */

const UP_SQL = [
  // ── 1. 内置策略行（唯一键是 client_type）─────────────────────────────────
  // 与 contract createDefaultClientPolicy 逐字段一致；下面四行是 parity 可机读真源。

  // -- row:{"clientType":"admin-web","allowConcurrent":true,"shareToken":false,"maxSessions":5,"onNewLogin":"reject","replaceScope":"same_client","absoluteTtlSeconds":null,"requireDevice":true,"requireSign":true,"requireCap":true,"requireMfa":false,"status":true}

  // -- row:{"clientType":"admin-desktop","allowConcurrent":true,"shareToken":false,"maxSessions":5,"onNewLogin":"reject","replaceScope":"same_client","absoluteTtlSeconds":null,"requireDevice":true,"requireSign":true,"requireCap":false,"requireMfa":false,"status":true}

  // -- row:{"clientType":"miniapp","allowConcurrent":true,"shareToken":false,"maxSessions":5,"onNewLogin":"reject","replaceScope":"same_client","absoluteTtlSeconds":null,"requireDevice":true,"requireSign":true,"requireCap":false,"requireMfa":false,"status":true}

  // -- row:{"clientType":"mobile-app","allowConcurrent":true,"shareToken":false,"maxSessions":5,"onNewLogin":"reject","replaceScope":"same_client","absoluteTtlSeconds":null,"requireDevice":true,"requireSign":true,"requireCap":false,"requireMfa":false,"status":true}

  `INSERT INTO auth_client_policy
     (client_type, allow_concurrent, share_token, max_sessions,
      on_new_login, replace_scope, absolute_ttl_seconds,
      require_device, require_sign, require_cap, require_mfa, status)
   VALUES
     ('admin-web', true, false, 5, 'reject', 'same_client', NULL, true, true, true, false, true),
     ('admin-desktop', true, false, 5, 'reject', 'same_client', NULL, true, true, false, false, true),
     ('miniapp', true, false, 5, 'reject', 'same_client', NULL, true, true, false, false, true),
     ('mobile-app', true, false, 5, 'reject', 'same_client', NULL, true, true, false, false, true)
   ON CONFLICT (client_type) DO NOTHING`,

  // ── 2. 旧种子 TTL → NULL（只动创建后未编辑过的内置行）────────────────────
  `UPDATE auth_client_policy
      SET absolute_ttl_seconds = NULL,
          updated_at = now()
    WHERE updated_at = created_at
      AND absolute_ttl_seconds IS NOT NULL
      AND (
        (client_type IN ('admin-web', 'admin-desktop') AND absolute_ttl_seconds = 604800)
        OR (client_type IN ('miniapp', 'mobile-app') AND absolute_ttl_seconds = 2592000)
      )`,

  // ── 3. app_setting auth 配置：string → number + newUserSignup 归零 ────────
  `UPDATE app_setting AS setting
      SET setting_value = normalized.value::text
     FROM (
       SELECT id,
              jsonb_object_agg(
                entry.key,
                CASE
                  WHEN entry.key = 'newUserSignup' THEN to_jsonb(0)
                  WHEN entry.key IN (
                         'authEnable', 'sendEnable', 'verifyFigure', 'verifyTtl',
                         'sendLimit', 'sendTtl', 'register', 'forget', 'change'
                       )
                       AND jsonb_typeof(entry.value) = 'string'
                       AND (entry.value #>> '{}') ~ '^-?[0-9]+$'
                    THEN to_jsonb(((entry.value #>> '{}')::int))
                  ELSE entry.value
                END
              ) AS value
         FROM app_setting,
              LATERAL jsonb_each(setting_value::jsonb) AS entry
        WHERE setting_key IN ('app.auth.email', 'app.auth.phone', 'app.auth.github',
                              'app.auth.gitee', 'app.auth.google', 'app.auth.opaque')
          AND setting_value ~ '^\\s*\\{'
        GROUP BY id
     ) AS normalized
    WHERE setting.id = normalized.id
      AND setting.setting_value IS DISTINCT FROM normalized.value::text`,
]

const DOWN_SQL: string[] = []

export class AuthDataCanon1793470000000 implements MigrationInterface {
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

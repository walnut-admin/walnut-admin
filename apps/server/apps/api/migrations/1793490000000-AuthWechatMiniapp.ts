// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 小程序微信 Auth 基座（Batch A）。
 * 1. `sys_user_wechat`（`(app_id, openid)` 唯一、optional unionid、status、last_login_at；**不建 session_key 列**）。
 * 2. `sys_log_auth` 的 type CHECK 增加 `'wechat'`（DOWN 恢复原值集）。
 * 3. app 默认角色 `app-user`（固定 uuid，与常量 / seed 逐字一致；SELF / 零菜单）+ 设置
 *    `app.auth.wechat`（authEnable=0、newUserSignup=1、每分钟 20 次限流）。
 * 4. miniapp 端策略 `on_new_login=replace`（D-MP-6，避免同设备重登 40109）。
 * 5. 登录手机号/邮箱身份 `(type, purpose, value_hash)` 部分唯一兜底（有重复先审计失败）。
 * UP 幂等；DOWN 不自动删用户 / identity / 绑定数据（与 179344/179347 回滚口径一致）。
 */
const APP_USER_ROLE_ID = '929c8e52-b0f6-5971-ad1b-39b3ff548d50'
const APP_WECHAT_SETTING_ID = 'fc935c57-47e3-5a6b-ba53-24d9c080d923'

const LOG_AUTH_TYPES_WITH_WECHAT = `type IN ('opaque', 'qrcode', 'otp', 'emailAddress', 'phoneNumber', 'github', 'gitee', 'googleFedCM', 'wechat')`
const LOG_AUTH_TYPES_ORIGINAL = `type IN ('opaque', 'qrcode', 'otp', 'emailAddress', 'phoneNumber', 'github', 'gitee', 'googleFedCM')`

const UP_SQL = [
  // ── 1. 微信绑定表 ──────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS sys_user_wechat (
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     user_id uuid NOT NULL REFERENCES sys_user(id) ON DELETE CASCADE,
     app_id varchar(64) NOT NULL,
     openid varchar(128) NOT NULL,
     unionid varchar(128),
     status boolean NOT NULL DEFAULT true,
     last_login_at timestamptz,
     created_at timestamptz NOT NULL DEFAULT now(),
     updated_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_user_wechat_app_openid
     ON sys_user_wechat (app_id, openid)`,
  `CREATE INDEX IF NOT EXISTS idx_user_wechat_user ON sys_user_wechat (user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_user_wechat_unionid
     ON sys_user_wechat (unionid) WHERE unionid IS NOT NULL`,

  // ── 2. 登录日志类型增加 wechat ─────────────────────────────────────────────
  `ALTER TABLE sys_log_auth DROP CONSTRAINT IF EXISTS ck_log_auth_type`,
  `ALTER TABLE sys_log_auth ADD CONSTRAINT ck_log_auth_type CHECK (${LOG_AUTH_TYPES_WITH_WECHAT})`,

  // ── 3. app realm 默认角色 ──────────────────────────────────────────────────
  // 与 WalnutAdminConstAppRealmDefaultRole / db/seed/sys_role.json 同源。
  // data_scope=5（SELF）、零菜单：登录只要求角色存在且启用。
  `INSERT INTO sys_role (id, role_name, realm, description, sort_order, status, data_scope)
   VALUES ('${APP_USER_ROLE_ID}', 'app-user', 'app', '小程序默认用户', 0, true, 5)
   ON CONFLICT (realm, role_name) DO NOTHING`,

  // ── 4. app.auth.wechat 设置 ────────────────────────────────────────────────
  // 与 AppTechCacheAppSettingsService 的 defaultWechatConfig 逐字段一致。
  `INSERT INTO app_setting
     (id, setting_name, setting_key, setting_value, setting_type, remark)
   VALUES (
     '${APP_WECHAT_SETTING_ID}',
     '小程序微信登录',
     'app.auth.wechat',
     '{"authEnable":0,"newUserSignup":1,"loginLimit":20,"loginTtl":60}',
     'auth',
     'authEnable: 1/0 微信小程序登录开关（默认关闭）；newUserSignup: 1/0 允许/禁止手机号验证后建号；loginLimit/loginTtl: 每 IP 每 TTL 秒的登录限流'
   )
   ON CONFLICT (setting_key) DO NOTHING`,

  // ── 5. miniapp 端策略（D-MP-6）────────────────────────────────────────────
  `UPDATE auth_client_policy
      SET on_new_login = 'replace',
          replace_scope = 'same_client',
          updated_at = now()
    WHERE client_type = 'miniapp'`,

  // ── 6. 登录身份唯一性兜底 ──────────────────────────────────────────────────
  // 审计：同一 (type='phoneNumber'/'emailAddress', purpose='login', value_hash) 若挂了
  // 多个用户，先让运维清理再重跑 —— 不在脏库上强加唯一索引（计划 §2.4 的风险登记）。
  `DO $$
DECLARE
  duplicate_groups integer;
BEGIN
  SELECT count(*) INTO duplicate_groups
    FROM (
      SELECT 1
        FROM sys_user_identity
       WHERE purpose = 'login'
         AND type IN ('phoneNumber', 'emailAddress')
       GROUP BY type, purpose, value_hash
      HAVING count(*) > 1
    ) duplicates;

  IF duplicate_groups > 0 THEN
    RAISE EXCEPTION
      'sys_user_identity 存在 % 组重复的 login 手机号/邮箱身份（同一 value_hash 挂多个用户）。'
      '先清理重复行再重跑本迁移；不要在脏数据上强加唯一索引。', duplicate_groups;
  END IF;
END $$`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_identity_login_hash
     ON sys_user_identity (type, purpose, value_hash)
     WHERE purpose = 'login' AND type IN ('phoneNumber', 'emailAddress')`,
]

const DOWN_SQL = [
  // 删除登录身份唯一性兜底（先删索引再动其他数据）
  `DROP INDEX IF EXISTS uq_identity_login_hash`,

  // 恢复 miniapp 端策略（回到 179347 的 reject / same_client）
  `UPDATE auth_client_policy
      SET on_new_login = 'reject',
          replace_scope = 'same_client',
          updated_at = now()
    WHERE client_type = 'miniapp'`,

  // 设置行（只删本迁移的固定 id，避免误删运营改过的同键行）
  `DELETE FROM app_setting WHERE id = '${APP_WECHAT_SETTING_ID}'`,

  // 角色：仅在无用户绑定时删除（有绑定则保留，避免静默清空 sys_user_role）
  `DELETE FROM sys_role
    WHERE id = '${APP_USER_ROLE_ID}'
      AND NOT EXISTS (SELECT 1 FROM sys_user_role WHERE role_id = '${APP_USER_ROLE_ID}')`,

  // 恢复登录日志 CHECK（存在 type='wechat' 的行时失败 —— 有意的，不静默丢审计）
  `ALTER TABLE sys_log_auth DROP CONSTRAINT IF EXISTS ck_log_auth_type`,
  `ALTER TABLE sys_log_auth ADD CONSTRAINT ck_log_auth_type CHECK (${LOG_AUTH_TYPES_ORIGINAL})`,

  `DROP INDEX IF EXISTS idx_user_wechat_unionid`,
  `DROP INDEX IF EXISTS idx_user_wechat_user`,
  `DROP INDEX IF EXISTS uq_user_wechat_app_openid`,
  `DROP TABLE IF EXISTS sys_user_wechat`,
]

export class AuthWechatMiniapp1793490000000 implements MigrationInterface {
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

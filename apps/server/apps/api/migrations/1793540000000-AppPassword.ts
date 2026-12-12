// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * app realm 账号密码（B4，无 WASM）。
 *
 * 1. `sys_log_auth.type` 的 CHECK 增加 `'password'`（app 密码登录审计落库值；
 *    DOWN 恢复不含 password 的值集 —— 存在该类审计行时失败，不静默丢审计）。
 * 2. `app_setting` 插入 `app.auth.password`（`authEnable=0`，与 cache 默认 / seed 同源）。
 * UP 幂等；不迁移 / 不回填任何 OPAQUE 口令行。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §12.4
 */
const APP_PASSWORD_SETTING_ID = '0a7f3d21-5c64-5e8b-9d24-7b1f6a0c3e58'

const LOG_AUTH_TYPES_WITH_PASSWORD = `type IN ('opaque', 'qrcode', 'otp', 'emailAddress', 'phoneNumber', 'github', 'gitee', 'googleFedCM', 'wechat', 'device', 'password')`
const LOG_AUTH_TYPES_WITHOUT_PASSWORD = `type IN ('opaque', 'qrcode', 'otp', 'emailAddress', 'phoneNumber', 'github', 'gitee', 'googleFedCM', 'wechat', 'device')`

const UP_SQL = [
  `ALTER TABLE sys_log_auth DROP CONSTRAINT IF EXISTS ck_log_auth_type`,
  `ALTER TABLE sys_log_auth ADD CONSTRAINT ck_log_auth_type CHECK (${LOG_AUTH_TYPES_WITH_PASSWORD})`,

  `INSERT INTO app_setting
     (id, setting_name, setting_key, setting_value, setting_type, remark)
   VALUES (
     '${APP_PASSWORD_SETTING_ID}',
     '小程序账号密码登录',
     'app.auth.password',
     '{"authEnable":0}',
     'auth',
     'authEnable: 1/0  app realm（miniapp/mobile-app）账号密码登录 / 设置 / 修改 / reauth 总开关（默认关闭）'
   )
   ON CONFLICT (setting_key) DO NOTHING`,
]

const DOWN_SQL = [
  // 存在 type='password' 的审计行时这里失败（有意的，不静默丢审计）
  `ALTER TABLE sys_log_auth DROP CONSTRAINT IF EXISTS ck_log_auth_type`,
  `ALTER TABLE sys_log_auth ADD CONSTRAINT ck_log_auth_type CHECK (${LOG_AUTH_TYPES_WITHOUT_PASSWORD})`,

  // 只删本迁移的固定 id，避免误删运营改过的同键行
  `DELETE FROM app_setting WHERE id = '${APP_PASSWORD_SETTING_ID}'`,
]

export class AppPassword1793540000000 implements MigrationInterface {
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

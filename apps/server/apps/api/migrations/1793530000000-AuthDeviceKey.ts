// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 桌面设备密钥表（ADR 0042 Decision 4 / 计划 §4.5）：`key_id` 全局唯一，
 * 部分唯一索引保证同设备至多一把 `status='active'`（轮换 = 旧行 rotated + 新行 active）。
 * 与 `auth_refresh_token` 同口径：auth 基础设施、不进 RLS、只经系统通道读写；
 * `user_id` 是松引用（不建 FK）。`revoked` 不可复活由 repo 写面保证。
 * UP 幂等；DOWN 有数据护栏（不为空则响亮失败，不静默删设备身份）。首版可 revert。
 * LINK: apps/docs/src/zh-CN/content/adr/0042-desktop-quick-login-fixed-port-device-key.md
 */
const UP_SQL = [
  `CREATE TABLE IF NOT EXISTS auth_device_key (
     id uuid NOT NULL DEFAULT uuidv7(),
     device_id text NOT NULL,
     key_id text NOT NULL,
     public_key text NOT NULL,
     device_label varchar(64) NULL,
     alg varchar(16) NOT NULL,
     status varchar(16) NOT NULL DEFAULT 'active',
     user_id uuid NULL,
     created_at timestamptz NOT NULL DEFAULT now(),
     last_used_at timestamptz NULL,
     revoked_at timestamptz NULL,
     expires_at timestamptz NULL,
     CONSTRAINT pk_auth_device_key PRIMARY KEY (id),
     CONSTRAINT ck_device_key_alg CHECK (alg IN ('ed25519')),
     CONSTRAINT ck_device_key_status CHECK (status IN ('active', 'rotated', 'revoked')),
     -- revoked_at 与 status 必须成对：避免「revoked 行没有时间」与「非 revoked 行带撤销时间」
     CONSTRAINT ck_device_key_revoked_at CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)),
     -- 注册时应用层会去控制字符 / 截断；这里再兜一层（NULL = 未命名）
     CONSTRAINT ck_device_key_device_label CHECK (
       device_label IS NULL OR device_label !~ '[[:cntrl:]]'
     )
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_device_key_key_id ON auth_device_key (key_id)`,
  // 同设备至多一把现役密钥：轮换 / 重复注册在 DB 层受控拒绝（23505）
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_device_key_active_device
     ON auth_device_key (device_id)
     WHERE status = 'active'`,
  `CREATE INDEX IF NOT EXISTS idx_device_key_device ON auth_device_key (device_id)`,
  `CREATE INDEX IF NOT EXISTS idx_device_key_user ON auth_device_key (user_id)`,
]

const DOWN_SQL = [
  // 有数据时不允许静默删表：设备身份与「谁在何时批准过」的线索都在这里
  `DO $$
BEGIN
  IF to_regclass('public.auth_device_key') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM auth_device_key) THEN
      RAISE EXCEPTION '179353 down: auth_device_key 仍有设备密钥行；请先吊销/导出并清理（不静默删设备身份）';
    END IF;
  END IF;
END $$`,
  `DROP TABLE IF EXISTS auth_device_key`,
]

export class AuthDeviceKey1793530000000 implements MigrationInterface {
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

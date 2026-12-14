// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 锁屏密码的「计次 / 退避 / 最近变更」三列 + 一条操作日志取值。
 *
 * 计数放 DB 而不是 Redis：清缓存不得重置爆破预算；三列分别记失败次数、退避截止与
 * 最近变更时间。退避曲线唯一真源是 `libs/identity/src/user_lock/lock-pwd-backoff.ts`，
 * 这里只落列。管理员重置要写审计，`sys_log_operate.operation` 的 CHECK 同步加入
 * `user.lock.reset`（新库 InitSchema 与存量库两边同集，drift spec 钉住）。
 * 生产未上线，存量 `lock_pwd_hash` 为空的行按「未设置密码」处理，无需回填。
 */

const FK_COLUMNS = [
  `ALTER TABLE sys_user_lock ADD COLUMN IF NOT EXISTS lock_pwd_fail_count integer NOT NULL DEFAULT 0`,
  `ALTER TABLE sys_user_lock ADD COLUMN IF NOT EXISTS lock_pwd_locked_until timestamptz NULL`,
  `ALTER TABLE sys_user_lock ADD COLUMN IF NOT EXISTS lock_pwd_updated_at timestamptz NULL`,
]

const OPERATION_CONSTRAINT = 'ck_log_operate_operation'

const OPERATION_VALUES = [
  'deleted.recover',
  'appMonitorUser.forceQuit',
  'user.updatePassword',
  'user.clearPassword',
  'device.lock',
  'device.unlock',
  'device.ban',
  'device.unban',
  'appSetting.refreshCache',
  'auth.opaque.changePassword',
  'user.lock.reset',
]

const OPERATION_VALUES_BEFORE = OPERATION_VALUES.filter((v) => v !== 'user.lock.reset')

function operationConstraintSql(values: string[]) {
  return `ALTER TABLE sys_log_operate ADD CONSTRAINT ${OPERATION_CONSTRAINT} CHECK (operation IN (${values.map((v) => `'${v}'`).join(', ')}))`
}

const UP_SQL = [
  ...FK_COLUMNS,
  `ALTER TABLE sys_log_operate DROP CONSTRAINT IF EXISTS ${OPERATION_CONSTRAINT}`,
  operationConstraintSql(OPERATION_VALUES),
]

// down 只回滚 schema 形状：`user.lock.reset` 的存量日志行**不删**（数据操作不属于迁移），
// 因此 down 也可能因存量行撞 23514 —— 这是刻意保留的响亮失败：先人工决定日志去留。
const DOWN_SQL = [
  `ALTER TABLE sys_log_operate DROP CONSTRAINT IF EXISTS ${OPERATION_CONSTRAINT}`,
  operationConstraintSql(OPERATION_VALUES_BEFORE),
  `ALTER TABLE sys_user_lock DROP COLUMN IF EXISTS lock_pwd_updated_at`,
  `ALTER TABLE sys_user_lock DROP COLUMN IF EXISTS lock_pwd_locked_until`,
  `ALTER TABLE sys_user_lock DROP COLUMN IF EXISTS lock_pwd_fail_count`,
]

export class UserLockPwdAttempts1793400000000 implements MigrationInterface {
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

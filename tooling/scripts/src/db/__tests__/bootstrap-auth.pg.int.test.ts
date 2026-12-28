/**
 * `db:bootstrap-auth` 真库整链路（默认跳过）：只在本轮临时库上模拟「seed 后干净空库」，
 * 验证 干净空库 → dry-run 不写 → bootstrap → 严格 readiness 绿 → 再跑幂等 noop；
 * 以及 GLOBAL SWITCHABLE 策略、写后自验失败回滚、safe-id 冲突、seed 缺失 admin 的创建。
 * 启用：WALNUT_BOOTSTRAP_AUTH_IT=1 + 可用后端 env（WALNUT_BOOTSTRAP_AUTH_IT_ENV_FILE 可覆盖），
 * 且该 env 的 PG 账号能 CREATE DATABASE；teardown 只 drop 本轮临时库。
 */
import type { Client as PgClient } from 'pg'
import type { AuthReadinessEnv } from '../auth-readiness.ts'
import type { BootstrapSecrets } from '../bootstrap-auth.ts'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import {
  decryptIdentityValue,
  encryptIdentityValue,
  hashIdentityValue,
  verifyPasswordIdentity,
} from '../admin-credential.ts'
import {
  evaluateAuthReadiness,
  readAuthReadinessEnv,
  readAuthReadinessSnapshot,
} from '../auth-readiness.ts'
import {
  formatBootstrapAuthLines,
  runBootstrapAuth,
  SEED_ADMIN_ROLE_ID,
  SEED_ADMIN_USER_ID,
} from '../bootstrap-auth.ts'
import { resolvePgTarget } from '../pg-conn.ts'
import {
  SAFE_DEVELOPER_ROLE_ID,
  SAFE_DEVELOPER_USER_ID,
  SAFE_ROOT_ROLE_ID,
  SAFE_ROOT_USER_ID,
} from '../safe-identities.ts'

// eslint-disable-next-line turbo/no-undeclared-env-vars -- 仅测试进程读取的 opt-in 真库 IT 开关
const IT_ENV_FILE_OVERRIDE = process.env.WALNUT_BOOTSTRAP_AUTH_IT_ENV_FILE
const ENV_FILE = IT_ENV_FILE_OVERRIDE ?? 'apps/server/env-local/.env.development'
const ENV_PATH = resolve(REPO_ROOT, ENV_FILE)
// 仅本测试进程读取的 opt-in 开关；root turbo.json 的 globalPassThroughEnv 不在本分支改动面。
// eslint-disable-next-line turbo/no-undeclared-env-vars -- 仅测试进程读取的 opt-in 真库 IT 开关
const ENABLED = process.env.WALNUT_BOOTSTRAP_AUTH_IT === '1' && existsSync(ENV_PATH)

const VISITOR_USER_ID = '44444444-4444-4444-8444-444444444444'
const VISITOR_ROLE_ID = '55555555-5555-4555-8555-555555555555'
const FOREIGN_USER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

const SECRETS: BootstrapSecrets = {
  adminPassword: 'Bootstrap-Admin-Pass-3!',
  rootPassword: 'Bootstrap-Root-Pass-1!',
  developerPassword: 'Bootstrap-Dev-Pass-2!',
  rootEmail: 'root@example.com',
  rootPhone: '13800138000',
}

const SCHEMA_SQL = `
CREATE TABLE sys_user (
  id uuid PRIMARY KEY,
  user_name text,
  nick_name text,
  status boolean NOT NULL DEFAULT true,
  role_mode varchar(16) NOT NULL DEFAULT 'switchable',
  current_role_id uuid,
  mfa_setup boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sys_role (
  id uuid PRIMARY KEY,
  role_name text NOT NULL,
  description text,
  sort_order integer,
  status boolean NOT NULL DEFAULT true,
  is_super boolean NOT NULL DEFAULT false,
  is_read_only boolean NOT NULL DEFAULT false,
  require_mfa boolean NOT NULL DEFAULT true,
  is_protected boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sys_user_role (
  user_id uuid NOT NULL,
  role_id uuid NOT NULL,
  PRIMARY KEY (user_id, role_id)
);

CREATE TABLE sys_user_identity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  type varchar(16) NOT NULL,
  purpose varchar(8) NOT NULL,
  value text NOT NULL,
  value_hash text NOT NULL,
  masked_value text NOT NULL DEFAULT '********',
  verified boolean NOT NULL DEFAULT false,
  verified_at timestamptz,
  is_primary boolean NOT NULL DEFAULT true,
  status boolean NOT NULL DEFAULT true,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_identity UNIQUE (user_id, type, purpose)
);

CREATE TABLE sys_policy_value (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  policy_key varchar(128) NOT NULL UNIQUE,
  value jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1
)`

describe.skipIf(!ENABLED)('bootstrap auth (isolated PG)', () => {
  let admin!: PgClient
  let db!: PgClient
  let dbName = ''
  let env!: AuthReadinessEnv

  beforeAll(async () => {
    const { target, envFile } = resolvePgTarget(REPO_ROOT, ENV_FILE, 'postgres')
    env = readAuthReadinessEnv(envFile)

    admin = new Client(target)
    await admin.connect()

    dbName = `walnut_bootstrap_auth_it_${Date.now()}_${process.pid}_${Math.random()
      .toString(36)
      .slice(2, 8)}`.toLowerCase()
    if (!/^walnut_bootstrap_auth_it_[a-z0-9_]+$/.test(dbName)) {
      throw new Error(`拒绝使用非临时库名：${dbName}`)
    }

    await admin.query(`CREATE DATABASE "${dbName}"`)
    db = new Client({ ...target, database: dbName })
    await db.connect()
    await db.query(SCHEMA_SQL)
  })

  beforeEach(async () => {
    await db.query(
      'TRUNCATE sys_user_identity, sys_user_role, sys_role, sys_user, sys_policy_value CASCADE',
    )
  })

  afterAll(async () => {
    await db?.end()
    if (dbName !== '') await admin?.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`)
    await admin?.end()
  })

  async function insertRole(
    id: string,
    roleName: string,
    sortOrder: number,
    flags: {
      isSuper?: boolean
      isReadOnly?: boolean
      requireMfa?: boolean
      isProtected?: boolean
    } = {},
  ): Promise<void> {
    await db.query(
      `INSERT INTO sys_role (id, role_name, description, sort_order, status, is_super, is_read_only, require_mfa, is_protected)
       VALUES ($1, $2, $3, $4, true, $5, $6, $7, $8)`,
      [
        id,
        roleName,
        roleName,
        sortOrder,
        flags.isSuper ?? false,
        flags.isReadOnly ?? false,
        flags.requireMfa ?? true,
        flags.isProtected ?? false,
      ],
    )
  }

  async function insertUser(
    id: string,
    userName: string,
    currentRoleId: string,
    mfaSetup = false,
  ): Promise<void> {
    await db.query(
      `INSERT INTO sys_user (id, user_name, nick_name, status, role_mode, current_role_id, mfa_setup)
       VALUES ($1, $2, $2, true, 'switchable', $3, $4)`,
      [id, userName, currentRoleId, mfaSetup],
    )
  }

  async function bind(userId: string, roleId: string): Promise<void> {
    await db.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [userId, roleId])
  }

  /** seed + demo 之后、尚未 bootstrap 的干净空库：内置角色齐、admin（mfa 已绑）与 visitor 在、无任何 identity */
  async function seedBaseline(options: { withAdmin?: boolean; withAdminRole?: boolean } = {}) {
    await insertRole(SAFE_ROOT_ROLE_ID, 'root', -999, { isSuper: true, isProtected: true })
    await insertRole(SAFE_DEVELOPER_ROLE_ID, 'developer', -888, { isProtected: true })
    if (options.withAdminRole !== false) await insertRole(SEED_ADMIN_ROLE_ID, 'admin', -1)
    await insertRole(VISITOR_ROLE_ID, 'visitor', 0)
    if (options.withAdmin !== false) {
      await insertUser(SEED_ADMIN_USER_ID, 'admin', SEED_ADMIN_ROLE_ID, true)
      await bind(SEED_ADMIN_USER_ID, SEED_ADMIN_ROLE_ID)
    }
    await insertUser(VISITOR_USER_ID, 'visitor', VISITOR_ROLE_ID)
    await bind(VISITOR_USER_ID, VISITOR_ROLE_ID)
  }

  it('dry-run：只出计划（3 个账号、root 将新增），库仍是干净空库（bootstrap-required）', async () => {
    await seedBaseline()
    const before = await readAuthReadinessSnapshot(db)
    expect(evaluateAuthReadiness(before, env.keys).verdict).toBe('bootstrap-required')

    const result = await runBootstrapAuth(db, env, SECRETS, { dryRun: true })
    expect(result).toMatchObject({ dryRun: true, committed: false })
    expect(result.accounts.map((account) => account.userName).sort()).toEqual([
      'admin',
      'developer',
      'root',
    ])
    const root = result.accounts.find((account) => account.userName === 'root')!
    expect(root).toMatchObject({
      userAction: 'insert',
      passwordAction: 'write',
      bindingAction: 'insert',
    })
    expect(root.contacts.map((contact) => contact.action)).toEqual([
      'insert',
      'insert',
      'insert',
      'insert',
    ])
    expect(root.handshakeSessionKeyLength).toBeGreaterThan(0)

    const text = formatBootstrapAuthLines(result).join('\n')
    expect(text).toContain('将新增')
    expect(text).toContain('将写入')
    expect(text).not.toContain(SECRETS.rootPassword)
    expect(text).not.toContain(SECRETS.rootEmail)
    expect(text).not.toContain(SECRETS.rootPhone)

    const after = await readAuthReadinessSnapshot(db)
    expect(after.identities).toEqual([])
    expect(after.users.some((user) => user.userName === 'root')).toBe(false)
    expect(after.users.some((user) => user.userName === 'developer')).toBe(false)
    expect(evaluateAuthReadiness(after, env.keys).verdict).toBe('bootstrap-required')
  })

  it('干净空库 → bootstrap → 严格 readiness 绿；再跑一次幂等 noop（真实临时 PG）', async () => {
    await seedBaseline()
    const first = await runBootstrapAuth(db, env, SECRETS, { dryRun: false })
    expect(first).toMatchObject({ dryRun: false, committed: true, readinessVerdict: 'ok' })
    for (const account of first.accounts) {
      expect(account.passwordAction).toBe('write')
      expect(account.handshakeSessionKeyLength).toBeGreaterThan(0)
    }

    const snapshot = await readAuthReadinessSnapshot(db)
    const strict = evaluateAuthReadiness(snapshot, env.keys)
    expect(strict.verdict).toBe('ok')
    expect(strict.findings.filter((item) => item.severity === 'fail')).toEqual([])
    expect(strict.counts).toMatchObject({
      users: 4,
      identities: 7,
      passwordIdentities: 3,
      passwordLoginIdentities: 3,
      emailIdentities: 2,
      phoneIdentities: 2,
    })

    const rootUser = snapshot.users.find((user) => user.userName === 'root')!
    expect(rootUser).toMatchObject({
      id: SAFE_ROOT_USER_ID,
      status: true,
      roleMode: 'switchable',
      currentRoleId: SAFE_ROOT_ROLE_ID,
    })
    expect(snapshot.users.find((user) => user.userName === 'developer')?.id).toBe(
      SAFE_DEVELOPER_USER_ID,
    )
    // admin 是既有 seed 账号（id 保留），mfa_setup 不被 bootstrap 重置
    expect(snapshot.users.find((user) => user.userName === 'admin')?.id).toBe(SEED_ADMIN_USER_ID)
    const adminMfa = await db.query('SELECT mfa_setup FROM sys_user WHERE id = $1', [
      SEED_ADMIN_USER_ID,
    ])
    expect(adminMfa.rows[0]?.mfa_setup).toBe(true)

    // 真实 OPAQUE 握手：从库里的密文解出 registration record 再重放
    const rootPasswordRow = snapshot.identities.find(
      (row) =>
        row.userId === SAFE_ROOT_USER_ID && row.type === 'password' && row.purpose === 'login',
    )!
    expect(rootPasswordRow.metadata?.format).toBe('opaque-v1')
    const record = decryptIdentityValue(rootPasswordRow.value!, env.keys.encryptionKey)
    expect(verifyPasswordIdentity('root', SECRETS.rootPassword, record, env.opaqueSecret).ok).toBe(
      true,
    )
    // root 四条联系身份：verified/status + 解密回 canonical 值
    for (const [type, purpose, expected] of [
      ['emailAddress', 'login', SECRETS.rootEmail],
      ['emailAddress', 'security', SECRETS.rootEmail],
      ['phoneNumber', 'login', SECRETS.rootPhone],
      ['phoneNumber', 'security', SECRETS.rootPhone],
    ] as const) {
      const row = snapshot.identities.find(
        (identity) =>
          identity.userId === SAFE_ROOT_USER_ID &&
          identity.type === type &&
          identity.purpose === purpose,
      )!
      expect(row).toMatchObject({ verified: true, status: true })
      expect(decryptIdentityValue(row.value!, env.keys.encryptionKey)).toBe(expected)
    }

    const text = formatBootstrapAuthLines(first).join('\n')
    for (const secret of [
      SECRETS.adminPassword,
      SECRETS.rootPassword,
      SECRETS.developerPassword,
      SECRETS.rootEmail,
      SECRETS.rootPhone,
    ]) {
      expect(text).not.toContain(secret)
    }

    // 再跑一次：全部 noop，严格 readiness 仍然绿
    const second = await runBootstrapAuth(db, env, SECRETS, { dryRun: false })
    expect(second.committed).toBe(true)
    for (const account of second.accounts) {
      expect(account).toMatchObject({
        userAction: 'noop',
        roleAction: 'noop',
        bindingAction: 'noop',
        passwordAction: 'noop',
      })
      expect(account.contacts.every((contact) => contact.action === 'noop')).toBe(true)
    }
    expect(evaluateAuthReadiness(await readAuthReadinessSnapshot(db), env.keys).verdict).toBe('ok')
  })

  it('在 GLOBAL SWITCHABLE 策略下同样收敛：bootstrap 把 current_role/role_mode 归一到各自角色', async () => {
    await seedBaseline()
    await db.query(
      `INSERT INTO sys_policy_value (policy_key, value) VALUES ('app.functional.role', $1::jsonb)`,
      [
        JSON.stringify({
          scope: 'global',
          globalValue: 'switchable',
          localKey: 'roleMode',
          defaultRole: SEED_ADMIN_ROLE_ID,
        }),
      ],
    )

    const result = await runBootstrapAuth(db, env, SECRETS, { dryRun: false })
    expect(result.committed).toBe(true)
    const evaluation = evaluateAuthReadiness(await readAuthReadinessSnapshot(db), env.keys)
    expect(evaluation.functionalRolePolicy).toMatchObject({
      source: 'policy-center',
      globalValue: 'switchable',
    })
    expect(evaluation.verdict).toBe('ok')
  })

  it('写后严格 readiness 不通过（预置旧格式 visitor 口令）→ 整笔回滚，不留半套 root/developer', async () => {
    await seedBaseline()
    const legacy = 'legacy-visitor-record'
    await db.query(
      `INSERT INTO sys_user_identity (user_id, type, purpose, value, value_hash, verified, status, metadata)
       VALUES ($1, 'password', 'login', $2, $3, true, true, '{}'::jsonb)`,
      [
        VISITOR_USER_ID,
        encryptIdentityValue(legacy, env.keys.encryptionKey),
        hashIdentityValue(legacy, env.keys.hashSalt),
      ],
    )

    await expect(runBootstrapAuth(db, env, SECRETS, { dryRun: false })).rejects.toThrowError(
      /严格 readiness 仍未通过|已回滚/,
    )

    const after = await readAuthReadinessSnapshot(db)
    expect(after.users.some((user) => user.userName === 'root')).toBe(false)
    expect(after.users.some((user) => user.userName === 'developer')).toBe(false)
    expect(after.identities).toHaveLength(1)
    expect(after.identities[0]?.userId).toBe(VISITOR_USER_ID)
    const bindings = await db.query(
      'SELECT count(*)::int AS n FROM sys_user_role WHERE user_id IN ($1, $2)',
      [SAFE_ROOT_USER_ID, SAFE_DEVELOPER_USER_ID],
    )
    expect(bindings.rows[0]?.n).toBe(0)
  })

  it('safe-id 冲突（同名 root 但 id 非内置 safe id）→ 规划期拒绝，不写任何行', async () => {
    await seedBaseline()
    await insertUser(FOREIGN_USER_ID, 'root', SAFE_ROOT_ROLE_ID)
    await bind(FOREIGN_USER_ID, SAFE_ROOT_ROLE_ID)

    await expect(runBootstrapAuth(db, env, SECRETS, { dryRun: true })).rejects.toThrowError(
      /不是内置 safe user id/,
    )
    const after = await readAuthReadinessSnapshot(db)
    expect(after.identities).toEqual([])
    expect(after.users.find((user) => user.userName === 'root')?.id).toBe(FOREIGN_USER_ID)
  })

  it('admin 账号 / admin 角色缺失（seed 未跑）→ 用 seed 同 id 创建并收敛通过', async () => {
    await seedBaseline({ withAdmin: false, withAdminRole: false })
    const result = await runBootstrapAuth(db, env, SECRETS, { dryRun: false })
    expect(result.committed).toBe(true)

    const snapshot = await readAuthReadinessSnapshot(db)
    expect(snapshot.users.find((user) => user.userName === 'admin')?.id).toBe(SEED_ADMIN_USER_ID)
    expect(snapshot.roles.find((role) => role.roleName === 'admin')?.id).toBe(SEED_ADMIN_ROLE_ID)
    expect(evaluateAuthReadiness(snapshot, env.keys).verdict).toBe('ok')
  })
})

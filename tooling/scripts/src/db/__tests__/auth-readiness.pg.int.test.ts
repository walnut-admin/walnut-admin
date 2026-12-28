/**
 * `db:auth-readiness` 真库集成用例（默认跳过）：只在本轮临时库上建最小 schema 并灌合成行，
 * 不读写 dev 库数据。启用：WALNUT_AUTH_READINESS_IT=1 + 可用的后端 env
 * （WALNUT_AUTH_READINESS_IT_ENV_FILE 可覆盖，默认 apps/server/env-local/.env.development），
 * 且该 env 的 PG 账号能 CREATE DATABASE。teardown 只 drop 本轮临时库。
 *
 * 覆盖：真实 SQL 读回的快照形状（uuid→text、jsonb metadata、boolean）与判定矩阵
 * （健康 / 干净空库 bootstrap / 旧格式 / 联系身份缺失）。
 */
import type { Client as PgClient } from 'pg'
import type { AuthReadinessEnv } from '../auth-readiness.ts'
import type { IdentityCryptoKeys } from '../credential-check.ts'
import { Buffer } from 'node:buffer'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import { encryptIdentityValue, hashIdentityValue } from '../admin-credential.ts'
import {
  evaluateAuthReadiness,
  readAuthReadinessEnv,
  readAuthReadinessSnapshot,
} from '../auth-readiness.ts'
import { normalizeLoginIdentifier } from '../login-identifier-migration.ts'
import { resolvePgTarget } from '../pg-conn.ts'
import {
  SAFE_DEVELOPER_ROLE_ID,
  SAFE_DEVELOPER_USER_ID,
  SAFE_ROOT_ROLE_ID,
  SAFE_ROOT_USER_ID,
} from '../safe-identities.ts'

// 仅本测试进程读取的 opt-in 开关；root turbo.json 的 globalPassThroughEnv 不在本分支改动面。
// eslint-disable-next-line turbo/no-undeclared-env-vars -- 仅测试进程读取的 opt-in 真库 IT 开关
const IT_ENV_FILE_OVERRIDE = process.env.WALNUT_AUTH_READINESS_IT_ENV_FILE
const ENV_FILE = IT_ENV_FILE_OVERRIDE ?? 'apps/server/env-local/.env.development'
const ENV_PATH = resolve(REPO_ROOT, ENV_FILE)
// eslint-disable-next-line turbo/no-undeclared-env-vars -- 同上（WALNUT_AUTH_READINESS_IT=1 才跑真库 IT）
const ENABLED = process.env.WALNUT_AUTH_READINESS_IT === '1' && existsSync(ENV_PATH)

const ADMIN_USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ADMIN_ROLE_ID = '09240451-323b-5349-9d58-7635f638a24d'
const FAKE_RECORD = `${'A'.repeat(252)}-_==`
const ROOT_EMAIL = 'root@example.com'
const ROOT_PHONE = '13800138000'

const SCHEMA_SQL = `
CREATE TABLE sys_user (
  id uuid PRIMARY KEY,
  user_name text,
  status boolean NOT NULL DEFAULT true,
  role_mode varchar(16) NOT NULL DEFAULT 'switchable',
  current_role_id uuid
);

CREATE TABLE sys_role (
  id uuid PRIMARY KEY,
  role_name text,
  status boolean NOT NULL DEFAULT true,
  is_super boolean NOT NULL DEFAULT false,
  is_read_only boolean NOT NULL DEFAULT false,
  require_mfa boolean NOT NULL DEFAULT true,
  is_protected boolean NOT NULL DEFAULT false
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

const OPAQUE_METADATA = { format: 'opaque-v1', algo: 'opaque', version: 1 }

describe.skipIf(!ENABLED)('auth readiness (isolated PG)', () => {
  let admin!: PgClient
  let db!: PgClient
  let dbName = ''
  let env!: AuthReadinessEnv
  let keys!: IdentityCryptoKeys

  beforeAll(async () => {
    const { target, envFile } = resolvePgTarget(REPO_ROOT, ENV_FILE, 'postgres')
    env = readAuthReadinessEnv(envFile)
    keys = env.keys

    admin = new Client(target)
    await admin.connect()

    dbName = `walnut_auth_readiness_it_${Date.now()}_${process.pid}_${Math.random()
      .toString(36)
      .slice(2, 8)}`.toLowerCase()

    if (!/^walnut_auth_readiness_it_[a-z0-9_]+$/.test(dbName)) {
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

  async function insertUser(
    id: string,
    userName: string,
    currentRoleId: string | null,
    roleMode = 'switchable',
  ): Promise<void> {
    await db.query(
      `INSERT INTO sys_user (id, user_name, status, role_mode, current_role_id)
       VALUES ($1, $2, true, $3, $4)`,
      [id, userName, roleMode, currentRoleId],
    )
  }

  async function insertRole(
    id: string,
    roleName: string,
    flags: {
      isSuper?: boolean
      isReadOnly?: boolean
      requireMfa?: boolean
      isProtected?: boolean
    } = {},
  ): Promise<void> {
    await db.query(
      `INSERT INTO sys_role (id, role_name, status, is_super, is_read_only, require_mfa, is_protected)
       VALUES ($1, $2, true, $3, $4, $5, $6)`,
      [
        id,
        roleName,
        flags.isSuper ?? false,
        flags.isReadOnly ?? false,
        flags.requireMfa ?? true,
        flags.isProtected ?? false,
      ],
    )
  }

  async function bind(userId: string, roleId: string): Promise<void> {
    await db.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [userId, roleId])
  }

  async function setGlobalRolePolicy(globalValue: 'combinable' | 'switchable'): Promise<void> {
    await db.query(
      `INSERT INTO sys_policy_value (policy_key, value)
       VALUES ('app.functional.role', $1::jsonb)
       ON CONFLICT (policy_key) DO UPDATE SET value = EXCLUDED.value`,
      [
        JSON.stringify({
          scope: 'global',
          globalValue,
          localKey: 'roleMode',
          defaultRole: ADMIN_ROLE_ID,
        }),
      ],
    )
  }

  async function insertPassword(
    userId: string,
    options: { metadata?: Record<string, unknown>; encryptKey?: string } = {},
  ): Promise<void> {
    const key = options.encryptKey ?? keys.encryptionKey
    await db.query(
      `INSERT INTO sys_user_identity (user_id, type, purpose, value, value_hash, verified, status, metadata)
       VALUES ($1, 'password', 'login', $2, $3, true, true, $4::jsonb)`,
      [
        userId,
        encryptIdentityValue(FAKE_RECORD, key),
        hashIdentityValue(FAKE_RECORD, keys.hashSalt),
        JSON.stringify(options.metadata ?? OPAQUE_METADATA),
      ],
    )
  }

  async function insertContact(
    userId: string,
    type: 'emailAddress' | 'phoneNumber',
    purpose: 'login' | 'security',
    raw: string,
  ): Promise<void> {
    const channel = type === 'emailAddress' ? 'email' : 'sms'
    const normalized = normalizeLoginIdentifier(channel, raw)
    if (!normalized.ok) throw new Error(`测试值不合法：${raw}`)
    await db.query(
      `INSERT INTO sys_user_identity (user_id, type, purpose, value, value_hash, verified, status, metadata)
       VALUES ($1, $2, $3, $4, $5, true, true, '{}'::jsonb)`,
      [
        userId,
        type,
        purpose,
        encryptIdentityValue(raw, keys.encryptionKey),
        hashIdentityValue(normalized.value, keys.hashSalt),
      ],
    )
  }

  async function seedBaseRoles(): Promise<void> {
    await insertRole(SAFE_ROOT_ROLE_ID, 'root', { isSuper: true, isProtected: true })
    await insertRole(SAFE_DEVELOPER_ROLE_ID, 'developer', { isProtected: true })
    await insertRole(ADMIN_ROLE_ID, 'admin')
  }

  async function seedHealthy(): Promise<void> {
    await seedBaseRoles()
    await insertUser(SAFE_ROOT_USER_ID, 'root', SAFE_ROOT_ROLE_ID)
    await insertUser(SAFE_DEVELOPER_USER_ID, 'developer', SAFE_DEVELOPER_ROLE_ID)
    await insertUser(ADMIN_USER_ID, 'admin', ADMIN_ROLE_ID)
    await bind(SAFE_ROOT_USER_ID, SAFE_ROOT_ROLE_ID)
    await bind(SAFE_DEVELOPER_USER_ID, SAFE_DEVELOPER_ROLE_ID)
    await bind(ADMIN_USER_ID, ADMIN_ROLE_ID)
    for (const userId of [SAFE_ROOT_USER_ID, SAFE_DEVELOPER_USER_ID, ADMIN_USER_ID]) {
      await insertPassword(userId)
    }
    await insertContact(SAFE_ROOT_USER_ID, 'emailAddress', 'login', ROOT_EMAIL)
    await insertContact(SAFE_ROOT_USER_ID, 'emailAddress', 'security', ROOT_EMAIL)
    await insertContact(SAFE_ROOT_USER_ID, 'phoneNumber', 'login', ROOT_PHONE)
    await insertContact(SAFE_ROOT_USER_ID, 'phoneNumber', 'security', ROOT_PHONE)
  }

  it('真实 PG 读回健康库 → verdict=ok；uuid 文本化 / jsonb metadata / boolean 列都对', async () => {
    await seedHealthy()
    const snapshot = await readAuthReadinessSnapshot(db)
    const evaluation = evaluateAuthReadiness(snapshot, keys)

    expect(evaluation.verdict).toBe('ok')
    expect(evaluation.counts).toEqual({
      users: 3,
      identities: 7,
      passwordIdentities: 3,
      passwordLoginIdentities: 3,
      emailIdentities: 2,
      phoneIdentities: 2,
    })
    expect(snapshot.users.map((user) => user.userName).sort()).toEqual([
      'admin',
      'developer',
      'root',
    ])
    expect(
      snapshot.identities.every(
        (row) => row.metadata?.format === 'opaque-v1' || row.type !== 'password',
      ),
    ).toBe(true)
    expect(evaluation.findings.filter((item) => item.severity === 'fail')).toEqual([])
  })

  it('seed 后 / 未 bootstrap：identity 0 行 + 无 root/developer → bootstrap-required；--allow-bootstrap → bootstrap-allowed', async () => {
    await seedBaseRoles()
    await insertUser(ADMIN_USER_ID, 'admin', ADMIN_ROLE_ID)
    await bind(ADMIN_USER_ID, ADMIN_ROLE_ID)

    const snapshot = await readAuthReadinessSnapshot(db)
    expect(snapshot.identities).toEqual([])

    const strict = evaluateAuthReadiness(snapshot, keys)
    expect(strict.verdict).toBe('bootstrap-required')
    expect(strict.bootstrapState).toBe(true)

    const relaxed = evaluateAuthReadiness(snapshot, keys, { allowBootstrap: true })
    expect(relaxed.verdict).toBe('bootstrap-allowed')
    expect(relaxed.findings.filter((item) => item.severity === 'fail')).toEqual([])
  })

  it('旧格式 metadata（{}）→ failed；旧的 password 行不会被 bootstrap 开关放行', async () => {
    await seedHealthy()
    await db.query(
      `UPDATE sys_user_identity SET metadata = '{}'::jsonb WHERE user_id = $1 AND type = 'password'`,
      [SAFE_ROOT_USER_ID],
    )

    const snapshot = await readAuthReadinessSnapshot(db)
    const evaluation = evaluateAuthReadiness(snapshot, keys, { allowBootstrap: true })
    expect(evaluation.verdict).toBe('failed')
    expect(evaluation.passwordRows.some((row) => row.format === 'stale-format')).toBe(true)
    expect(evaluation.findings.find((item) => item.id === 'password:all-usable')?.severity).toBe(
      'fail',
    )
  })

  it('换过 USER_ID_ENCRYPTION_KEY 的 password 行 → failed（真实 AES-GCM 解密失败）', async () => {
    await seedHealthy()
    await db.query(`DELETE FROM sys_user_identity WHERE user_id = $1 AND type = 'password'`, [
      SAFE_DEVELOPER_USER_ID,
    ])
    await insertPassword(SAFE_DEVELOPER_USER_ID, {
      encryptKey: Buffer.alloc(32, 9).toString('base64'),
    })

    const snapshot = await readAuthReadinessSnapshot(db)
    const evaluation = evaluateAuthReadiness(snapshot, keys)
    expect(evaluation.verdict).toBe('failed')
    expect(evaluation.passwordRows.some((row) => row.detail.includes('AES-GCM 解密失败'))).toBe(
      true,
    )
  })

  it('root 缺一条联系身份 → failed；补回后 → ok（真实库查询路径）', async () => {
    await seedHealthy()
    await db.query(
      `DELETE FROM sys_user_identity WHERE user_id = $1 AND type = 'phoneNumber' AND purpose = 'security'`,
      [SAFE_ROOT_USER_ID],
    )

    let evaluation = evaluateAuthReadiness(await readAuthReadinessSnapshot(db), keys)
    expect(evaluation.verdict).toBe('failed')
    expect(evaluation.findings.find((item) => item.id === 'root:contact')?.detail).toContain(
      '缺失：phone security',
    )

    await insertContact(SAFE_ROOT_USER_ID, 'phoneNumber', 'security', ROOT_PHONE)
    evaluation = evaluateAuthReadiness(await readAuthReadinessSnapshot(db), keys)
    expect(evaluation.verdict).toBe('ok')
  })

  it('app.functional.role 真实行：无行默认 GLOBAL COMBINABLE 通过；改成 GLOBAL SWITCHABLE 后同数据失败', async () => {
    await seedHealthy()
    // root 绑 root+admin，current_role 指向 admin（旧实现会误红；默认 COMBINABLE 下应通过）
    await bind(SAFE_ROOT_USER_ID, ADMIN_ROLE_ID)
    await db.query(
      `UPDATE sys_user SET role_mode = 'switchable', current_role_id = $1 WHERE id = $2`,
      [ADMIN_ROLE_ID, SAFE_ROOT_USER_ID],
    )

    let evaluation = evaluateAuthReadiness(await readAuthReadinessSnapshot(db), keys)
    expect(evaluation.functionalRolePolicy).toMatchObject({
      scope: 'global',
      globalValue: 'combinable',
      source: 'default',
    })
    expect(evaluation.verdict).toBe('ok')

    await setGlobalRolePolicy('switchable')
    evaluation = evaluateAuthReadiness(await readAuthReadinessSnapshot(db), keys)
    expect(evaluation.functionalRolePolicy).toMatchObject({
      source: 'policy-center',
      globalValue: 'switchable',
    })
    expect(evaluation.verdict).toBe('failed')
    expect(evaluation.findings.find((item) => item.id === 'account:root')?.detail).toContain(
      'effectiveRoleMode=switchable',
    )

    // 把 current_role 切回 root 即恢复通过（SWITCHABLE 只看 current）
    await db.query('UPDATE sys_user SET current_role_id = $1 WHERE id = $2', [
      SAFE_ROOT_ROLE_ID,
      SAFE_ROOT_USER_ID,
    ])
    expect(evaluateAuthReadiness(await readAuthReadinessSnapshot(db), keys).verdict).toBe('ok')
  })

  it('读 sys_policy_value 失败（表缺失）→ fail-closed GLOBAL SWITCHABLE + policy warn（真实库）', async () => {
    await seedHealthy()
    await bind(SAFE_ROOT_USER_ID, ADMIN_ROLE_ID)
    await db.query(
      `UPDATE sys_user SET role_mode = 'combinable', current_role_id = $1 WHERE id = $2`,
      [ADMIN_ROLE_ID, SAFE_ROOT_USER_ID],
    )

    await db.query('ALTER TABLE sys_policy_value RENAME TO sys_policy_value_tmp')
    try {
      const evaluation = evaluateAuthReadiness(await readAuthReadinessSnapshot(db), keys)
      expect(evaluation.functionalRolePolicy).toMatchObject({
        source: 'fail-closed',
        globalValue: 'switchable',
      })
      expect(evaluation.verdict).toBe('failed')
      expect(
        evaluation.findings.find((item) => item.id === 'policy:functional-role')?.severity,
      ).toBe('warn')
      expect(evaluation.findings.find((item) => item.id === 'account:root')?.detail).toContain(
        'effectiveRoleMode=switchable',
      )
    } finally {
      await db.query('ALTER TABLE sys_policy_value_tmp RENAME TO sys_policy_value')
    }
  })

  it('指纹来自 env 文件：三把密钥都在、sha256 前 10 位、不含原值', () => {
    expect(env.fingerprints.map((item) => item.name)).toEqual([
      'AUTH_OPAQUE_SECRET',
      'USER_ID_ENCRYPTION_KEY',
      'USER_ID_HASH_SALT',
    ])
    for (const item of env.fingerprints) {
      expect(item.sha256Prefix).toMatch(/^[0-9a-f]{10}$/)
      expect(item.length).toBeGreaterThan(0)
    }
    const serialized = JSON.stringify(env.fingerprints)
    expect(serialized).not.toContain(env.keys.encryptionKey)
    expect(serialized).not.toContain(env.keys.hashSalt)
  })
})

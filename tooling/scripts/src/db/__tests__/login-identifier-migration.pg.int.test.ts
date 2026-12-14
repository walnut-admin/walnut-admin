/**
 * 真库集成用例（默认跳过）：审计 / 迁移只在**本轮临时库**上跑，不读写 dev 库的数据。
 * 启用：WALNUT_LOGIN_IDENTIFIERS_IT=1 + 可用的后端 env（WALNUT_LOGIN_IDENTIFIERS_IT_ENV_FILE
 * 可覆盖，默认 apps/server/env-local/.env.development），且该 env 的 PG 账号能 CREATE DATABASE。
 * 每次 run 建 walnut_login_id_it_<timestamp>_<pid>_<rand>，teardown 只 drop 这个名字。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §3.9
 */
import type { Client as PgClient } from 'pg'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import {
  decryptIdentityValue,
  encryptIdentityValue,
  hashIdentityValue,
} from '../admin-credential.ts'
import { readIdentityCryptoKeys } from '../credential-check.ts'
import {
  analyzeLoginIdentities,
  applyLoginIdentityMigration,
  maskLoginIdentifier,
  readLoginIdentityRows,
} from '../login-identifier-migration.ts'
import { resolvePgTarget } from '../pg-conn.ts'
import { parseEnvFile } from '../seed.ts'

const ENV_FILE =
  process.env.WALNUT_LOGIN_IDENTIFIERS_IT_ENV_FILE ?? 'apps/server/env-local/.env.development'
const ENV_PATH = resolve(REPO_ROOT, ENV_FILE)
const ENABLED = process.env.WALNUT_LOGIN_IDENTIFIERS_IT === '1' && existsSync(ENV_PATH)

const USER_ADMIN = '11111111-1111-4111-8111-111111111111'
const USER_APP = '22222222-2222-4222-8222-222222222222'

const SCHEMA_SQL = `
CREATE TABLE sys_user (
  id uuid PRIMARY KEY,
  realm varchar(16) NOT NULL DEFAULT 'admin'
);

CREATE TABLE sys_user_identity (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES sys_user(id) ON DELETE CASCADE,
  type varchar(16) NOT NULL,
  purpose varchar(8) NOT NULL,
  value text NOT NULL,
  value_hash text NOT NULL,
  masked_value text NOT NULL,
  verified boolean NOT NULL DEFAULT false,
  verified_at timestamptz,
  is_primary boolean NOT NULL DEFAULT true,
  status boolean NOT NULL DEFAULT true,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_identity UNIQUE (user_id, type, purpose)
);

CREATE UNIQUE INDEX uq_identity_login_hash
  ON sys_user_identity (type, purpose, value_hash)
  WHERE purpose = 'login' AND type IN ('phoneNumber', 'emailAddress')`

describe.skipIf(!ENABLED)('login identifier migration (isolated PG)', () => {
  let admin!: PgClient
  let db!: PgClient
  let dbName = ''
  let keys!: ReturnType<typeof readIdentityCryptoKeys>

  beforeAll(async () => {
    const devEnv = parseEnvFile(readFileSync(ENV_PATH, 'utf8'))
    const { target, envFile } = resolvePgTarget(REPO_ROOT, ENV_FILE, 'postgres')
    keys = readIdentityCryptoKeys(envFile)

    admin = new Client(target)
    await admin.connect()

    dbName = `walnut_login_id_it_${Date.now()}_${process.pid}_${Math.random()
      .toString(36)
      .slice(2, 8)}`.toLowerCase()

    if (!/^walnut_login_id_it_[a-z0-9_]+$/.test(dbName) || dbName === devEnv.DATABASE_PG_NAME) {
      throw new Error(`拒绝使用非临时库名：${dbName}`)
    }

    await admin.query(`CREATE DATABASE "${dbName}"`)

    db = new Client({ ...target, database: dbName })
    await db.connect()
    await db.query(SCHEMA_SQL)
  })

  beforeEach(async () => {
    await db.query('TRUNCATE sys_user_identity, sys_user CASCADE')
    await db.query(`INSERT INTO sys_user (id, realm) VALUES ($1, 'admin'), ($2, 'app')`, [
      USER_ADMIN,
      USER_APP,
    ])
  })

  afterAll(async () => {
    await db?.end()

    if (dbName !== '') {
      await admin?.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`)
    }

    await admin?.end()
  })

  async function insertIdentity(input: {
    id: string
    userId: string
    type: 'emailAddress' | 'phoneNumber' | 'password'
    raw: string
    hashRaw?: string
    masked?: string
  }): Promise<void> {
    await db.query(
      `INSERT INTO sys_user_identity (id, user_id, type, purpose, value, value_hash, masked_value)
       VALUES ($1, $2, $3, 'login', $4, $5, $6)`,
      [
        input.id,
        input.userId,
        input.type,
        encryptIdentityValue(input.raw, keys.encryptionKey),
        hashIdentityValue(input.hashRaw ?? input.raw, keys.hashSalt),
        input.masked ?? 'legacy-mask',
      ],
    )
  }

  async function identityRows(): Promise<
    Array<{ id: string; value: string; value_hash: string; masked_value: string }>
  > {
    const result = await db.query<{
      id: string
      value: string
      value_hash: string
      masked_value: string
    }>(`SELECT id, value, value_hash, masked_value FROM sys_user_identity ORDER BY id`)
    return result.rows
  }

  it('审计识别 legacy 原文；password 行不进入报告', async () => {
    await insertIdentity({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      userId: USER_ADMIN,
      type: 'emailAddress',
      raw: 'A@X.com',
    })
    await insertIdentity({
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      userId: USER_APP,
      type: 'phoneNumber',
      raw: '+86 138 0013 8000',
    })
    await insertIdentity({
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      userId: USER_ADMIN,
      type: 'password',
      raw: 'opaque-registration-record',
    })

    const report = analyzeLoginIdentities(await readLoginIdentityRows(db), keys)

    expect(report.total).toBe(2)
    expect(report.changed).toBe(2)
    expect(report.invalid).toBe(0)
    expect(report.duplicates).toHaveLength(0)
    expect(report.changes.map((change) => change.canonicalHash).sort()).toEqual(
      [
        hashIdentityValue('a@x.com', keys.hashSalt),
        hashIdentityValue('13800138000', keys.hashSalt),
      ].sort(),
    )
  })

  it('apply 后 value / valueHash / maskedValue 都是 canonical；password 行不变', async () => {
    await insertIdentity({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      userId: USER_ADMIN,
      type: 'emailAddress',
      raw: 'A@X.com',
    })
    await insertIdentity({
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      userId: USER_APP,
      type: 'phoneNumber',
      raw: '+86 138 0013 8000',
    })
    await insertIdentity({
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      userId: USER_ADMIN,
      type: 'password',
      raw: 'opaque-registration-record',
    })

    const before = await identityRows()
    const passwordBefore = before.find((row) => row.id.startsWith('cccc'))!
    const preview = analyzeLoginIdentities(await readLoginIdentityRows(db), keys)
    const applied = await applyLoginIdentityMigration(db, keys, preview)
    expect(applied).toBe(2)

    const after = await identityRows()
    const email = after.find((row) => row.id.startsWith('aaaa'))!
    const phone = after.find((row) => row.id.startsWith('bbbb'))!
    const passwordAfter = after.find((row) => row.id.startsWith('cccc'))!

    expect(decryptIdentityValue(email.value, keys.encryptionKey)).toBe('a@x.com')
    expect(email.value_hash).toBe(hashIdentityValue('a@x.com', keys.hashSalt))
    expect(email.masked_value).toBe(maskLoginIdentifier('emailAddress', 'a@x.com'))

    expect(decryptIdentityValue(phone.value, keys.encryptionKey)).toBe('13800138000')
    expect(phone.value_hash).toBe(hashIdentityValue('13800138000', keys.hashSalt))
    expect(phone.masked_value).toBe(maskLoginIdentifier('phoneNumber', '13800138000'))

    expect(passwordAfter).toEqual(passwordBefore)

    const afterReport = analyzeLoginIdentities(await readLoginIdentityRows(db), keys)
    expect(afterReport.changed).toBe(0)
    expect(afterReport.unchanged).toBe(2)
  })

  it('同一 canonical 的重复 user：apply abort 且不写任何行', async () => {
    await insertIdentity({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      userId: USER_ADMIN,
      type: 'emailAddress',
      raw: 'A@X.com',
    })
    await insertIdentity({
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      userId: USER_APP,
      type: 'emailAddress',
      raw: 'a@x.com',
    })

    const before = await identityRows()
    const preview = analyzeLoginIdentities(await readLoginIdentityRows(db), keys)

    expect(preview.duplicates).toHaveLength(1)
    expect(preview.duplicates[0]?.crossRealm).toBe(true)

    await expect(applyLoginIdentityMigration(db, keys, preview)).rejects.toThrowError(
      /重复登录身份/,
    )
    expect(await identityRows()).toEqual(before)
  })

  it('无法解密的行：audit 标 invalid，apply abort 且不写', async () => {
    await db.query(
      `INSERT INTO sys_user_identity (id, user_id, type, purpose, value, value_hash, masked_value)
       VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', $1, 'emailAddress', 'login',
               'not-a-cipher', 'deadbeef', 'legacy-mask')`,
      [USER_ADMIN],
    )

    const before = await identityRows()
    const preview = analyzeLoginIdentities(await readLoginIdentityRows(db), keys)

    expect(preview.invalid).toBe(1)

    await expect(applyLoginIdentityMigration(db, keys, preview)).rejects.toThrowError(/无法解密/)
    expect(await identityRows()).toEqual(before)
  })
})

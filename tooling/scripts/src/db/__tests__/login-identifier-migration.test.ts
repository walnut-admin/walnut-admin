/**
 * `db:audit:login-identifiers` / `db:migrate:login-identifiers` 的纯函数与事务编排用例。
 *
 * 真库只在 `login-identifier-migration.pg.int.test.ts`（显式 opt-in、独立临时库）里连；
 * 这里用内存假 client 钉住：legacy 原文识别、canonical hash 口径、重复组 abort 不写、
 * password 行不变、写失败回滚、日志不含明文。
 */
import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { encryptIdentityValue, hashIdentityValue } from '../admin-credential.ts'
import {
  analyzeLoginIdentities,
  applyLoginIdentityMigration,
  assertMigrationSafe,
  formatLoginIdentityAuditReport,
  maskLoginIdentifier,
  normalizeLoginIdentifier,
  parseLoginIdentifierAuditArgs,
  parseLoginIdentifierMigrateArgs,
  readLoginIdentityRows,
} from '../login-identifier-migration.ts'

const ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64')
const KEYS = { encryptionKey: ENCRYPTION_KEY, hashSalt: 'spec-login-identifier-salt' }

const USER_ADMIN = '11111111-1111-4111-8111-111111111111'
const USER_APP = '22222222-2222-4222-8222-222222222222'
const USER_THIRD = '33333333-3333-4333-8333-333333333333'

interface RawDbRow {
  id: string
  user_id: string
  type: string
  value: string
  value_hash: string
  masked_value: string
  realm: string | null
}

function legacyRow(overrides: Partial<RawDbRow> & { raw: string }): RawDbRow {
  const type = overrides.type ?? 'emailAddress'
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    user_id: USER_ADMIN,
    type,
    value: encryptIdentityValue(overrides.raw, ENCRYPTION_KEY),
    value_hash: hashIdentityValue(overrides.raw, KEYS.hashSalt),
    masked_value: 'legacy-mask',
    realm: 'admin',
    ...overrides,
  }
}

function canonicalRow(overrides: Partial<RawDbRow> & { raw: string }): RawDbRow {
  const type = overrides.type ?? 'emailAddress'
  const channel = type === 'phoneNumber' ? 'sms' : 'email'
  const normalized = normalizeLoginIdentifier(channel, overrides.raw)
  if (!normalized.ok) throw new Error(`bad fixture: ${overrides.raw}`)
  return {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    user_id: USER_ADMIN,
    type,
    value: encryptIdentityValue(normalized.value, ENCRYPTION_KEY),
    value_hash: hashIdentityValue(normalized.value, KEYS.hashSalt),
    masked_value: maskLoginIdentifier(type as 'phoneNumber' | 'emailAddress', normalized.value),
    realm: 'admin',
    ...overrides,
  }
}

function passwordRow(): RawDbRow {
  return {
    id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    user_id: USER_ADMIN,
    type: 'password',
    value: encryptIdentityValue('opaque-registration-record', ENCRYPTION_KEY),
    value_hash: hashIdentityValue('opaque-registration-record', KEYS.hashSalt),
    masked_value: '********',
    realm: 'admin',
  }
}

function toRawRows(rows: readonly RawDbRow[]) {
  return rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    realm: row.realm,
    type: row.type as 'phoneNumber' | 'emailAddress',
    value: row.value,
    valueHash: row.value_hash,
    maskedValue: row.masked_value,
  }))
}

function fakeClient(initial: readonly RawDbRow[], options: { failUpdateIds?: Set<string> } = {}) {
  const rows = initial.map((row) => ({ ...row }))
  const calls: string[] = []
  const updates: unknown[][] = []
  const state = { committed: false, rolledBack: false }

  return {
    rows,
    calls,
    updates,
    state,
    async query(sql: string, params?: unknown[]) {
      const trimmed = sql.trim()
      calls.push(trimmed)

      if (trimmed === 'BEGIN' || trimmed.startsWith('LOCK TABLE')) {
        return { rows: [], rowCount: 0 }
      }

      if (trimmed === 'COMMIT') {
        state.committed = true
        return { rows: [], rowCount: 0 }
      }

      if (trimmed === 'ROLLBACK') {
        state.rolledBack = true
        return { rows: [], rowCount: 0 }
      }

      if (trimmed.startsWith('SELECT')) {
        return { rows, rowCount: rows.length }
      }

      if (trimmed.startsWith('UPDATE')) {
        const [id = '', value = '', hash = '', mask = '', expectedHash = ''] = (params ??
          []) as string[]
        const row = rows.find((candidate) => candidate.id === id)

        if (
          row === undefined ||
          row.value_hash !== expectedHash ||
          options.failUpdateIds?.has(id) === true
        ) {
          return { rows: [], rowCount: 0 }
        }

        row.value = value
        row.value_hash = hash
        row.masked_value = mask
        updates.push(params ?? [])
        return { rows: [], rowCount: 1 }
      }

      return { rows: [], rowCount: 0 }
    },
  }
}

describe('normalizeLoginIdentifier / maskLoginIdentifier（tooling 镜像）', () => {
  it('email：trim + lower；sms：去分隔符 / +86 → 本地 11 位', () => {
    expect(normalizeLoginIdentifier('email', '  A@X.com ')).toEqual({ ok: true, value: 'a@x.com' })
    expect(normalizeLoginIdentifier('sms', '+86 138-0013-8000')).toEqual({
      ok: true,
      value: '13800138000',
    })
    expect(normalizeLoginIdentifier('sms', '(+86) 138 0013 8000')).toEqual({
      ok: true,
      value: '13800138000',
    })
  })

  it('非法输入返回 ok:false，不返回空串 / 原串', () => {
    expect(normalizeLoginIdentifier('email', 'not-an-email')).toEqual({
      ok: false,
      code: 'INVALID_IDENTIFIER',
    })
    expect(normalizeLoginIdentifier('sms', 'abc')).toEqual({
      ok: false,
      code: 'INVALID_IDENTIFIER',
    })
  })

  it('mask 与 server maskIdentityValue 的 phone / email 分支一致', () => {
    expect(maskLoginIdentifier('phoneNumber', '13800138000')).toBe('138****8000')
    expect(maskLoginIdentifier('phoneNumber', '+8613800138000')).toBe('+86138****8000')
    expect(maskLoginIdentifier('emailAddress', 'alice@example.com')).toBe('a***e@example.com')
    expect(maskLoginIdentifier('emailAddress', 'a@x.com')).toBe('*@x.com')
  })
})

describe('analyzeLoginIdentities：legacy 原文 / 已 canonical / password 行', () => {
  it('legacy 原文 A@X.com 与 +86 138… 都被识别为待改，canonical hash 与纯函数一致', () => {
    const rows = [
      legacyRow({
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        raw: 'A@X.com',
      }),
      legacyRow({
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        type: 'phoneNumber',
        raw: '+86 138-0013-8000',
      }),
      passwordRow(),
    ]

    const report = analyzeLoginIdentities(toRawRows(rows), KEYS)

    expect(report.total).toBe(2)
    expect(report.changed).toBe(2)
    expect(report.unchanged).toBe(0)
    expect(report.invalid).toBe(0)
    expect(report.byType.emailAddress.changed).toBe(1)
    expect(report.byType.phoneNumber.changed).toBe(1)

    const emailChange = report.changes.find((change) => change.type === 'emailAddress')!
    expect(emailChange.canonicalHash).toBe(hashIdentityValue('a@x.com', KEYS.hashSalt))
    expect(emailChange.nextMaskedValue).toBe('*@x.com')

    const phoneChange = report.changes.find((change) => change.type === 'phoneNumber')!
    expect(phoneChange.canonicalHash).toBe(hashIdentityValue('13800138000', KEYS.hashSalt))
    expect(phoneChange.nextMaskedValue).toBe('138****8000')
  })

  it('已 canonical 的行计入无变化；只有 maskedValue 不对也会进待改', () => {
    const rows = [
      canonicalRow({ raw: 'a@x.com' }),
      canonicalRow({ raw: 'alice@example.com', masked_value: 'wrong-mask' }),
    ]

    const report = analyzeLoginIdentities(toRawRows(rows), KEYS)

    expect(report.changed).toBe(1)
    expect(report.unchanged).toBe(1)
    expect(report.changes[0]?.nextMaskedValue).toBe('a***e@example.com')
  })

  it('解密失败 / 规范化失败都进 invalid，且不会被当成可迁移行', () => {
    const rows = [
      legacyRow({ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', raw: 'x', value: 'not-a-cipher' }),
      legacyRow({
        id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        raw: 'not-an-email',
      }),
    ]

    const report = analyzeLoginIdentities(toRawRows(rows), KEYS)

    expect(report.invalid).toBe(2)
    expect(report.changed).toBe(0)
    expect(report.invalidEntries.map((entry) => entry.reason)).toEqual([
      'decrypt-failed',
      'normalize-rejected',
    ])
  })

  it('同一 canonical hash 挂多个 user / 跨 realm → 重复组', () => {
    const rows = [
      legacyRow({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', raw: 'A@X.com' }),
      legacyRow({
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        user_id: USER_APP,
        realm: 'app',
        raw: 'a@x.com',
      }),
      legacyRow({
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        type: 'phoneNumber',
        raw: '13800138000',
      }),
    ]

    const report = analyzeLoginIdentities(toRawRows(rows), KEYS)

    expect(report.duplicates).toHaveLength(1)
    expect(report.duplicates[0]).toMatchObject({ type: 'emailAddress', crossRealm: true })
    expect(report.duplicates[0]?.entries.map((entry) => entry.userId)).toEqual([
      USER_ADMIN,
      USER_APP,
    ])
    expect(() => assertMigrationSafe(report)).toThrowError(/重复登录身份/)

    const reportText = formatLoginIdentityAuditReport(report).join('\n')
    expect(reportText).toContain(USER_ADMIN)
    expect(reportText).toContain(USER_APP)
    expect(reportText).not.toContain('A@X.com')
    expect(reportText).not.toContain('a@x.com')
  })

  it('报告只含 userId / realm / hash 摘要，不含明文或 maskedValue', () => {
    const rows = [
      legacyRow({ raw: 'A@X.com' }),
      legacyRow({
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        type: 'phoneNumber',
        raw: '+86 138 0013 8000',
      }),
    ]

    const reportText = formatLoginIdentityAuditReport(
      analyzeLoginIdentities(toRawRows(rows), KEYS),
    ).join('\n')

    expect(reportText).toContain(USER_ADMIN)
    expect(reportText).toContain('待改')
    expect(reportText).not.toContain('A@X.com')
    expect(reportText).not.toContain('a@x.com')
    expect(reportText).not.toContain('+86')
    expect(reportText).not.toContain('13800138000')
    expect(reportText).not.toContain('legacy-mask')
  })
})

describe('applyLoginIdentityMigration：canonical 落库与 abort 语义', () => {
  it('重写 value / valueHash / maskedValue；password 行不变；重跑审计全绿', async () => {
    const password = passwordRow()
    const client = fakeClient([
      legacyRow({ raw: 'A@X.com' }),
      legacyRow({
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        type: 'phoneNumber',
        raw: '+86 138-0013-8000',
      }),
      password,
    ])
    const preview = analyzeLoginIdentities(toRawRows(client.rows), KEYS)

    const applied = await applyLoginIdentityMigration(client, KEYS, preview)
    expect(applied).toBe(2)
    expect(client.state.committed).toBe(true)

    const email = client.rows.find((row) => row.type === 'emailAddress')!
    const phone = client.rows.find((row) => row.type === 'phoneNumber')!
    expect(email.value_hash).toBe(hashIdentityValue('a@x.com', KEYS.hashSalt))
    expect(email.masked_value).toBe('*@x.com')
    expect(phone.value_hash).toBe(hashIdentityValue('13800138000', KEYS.hashSalt))
    expect(phone.masked_value).toBe('138****8000')

    const passwordAfter = client.rows.find((row) => row.type === 'password')!
    expect(passwordAfter.value).toBe(password.value)
    expect(passwordAfter.value_hash).toBe(password.value_hash)
    expect(passwordAfter.masked_value).toBe(password.masked_value)

    const after = analyzeLoginIdentities(toRawRows(client.rows), KEYS)
    expect(after.changed).toBe(0)
    expect(after.unchanged).toBe(2)
    expect(after.duplicates).toHaveLength(0)
  })

  it('重复组：进事务前 abort，一个 UPDATE 都不发', async () => {
    const client = fakeClient([
      legacyRow({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', raw: 'A@X.com' }),
      legacyRow({
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        user_id: USER_APP,
        realm: 'app',
        raw: 'a@x.com',
      }),
    ])
    const preview = analyzeLoginIdentities(toRawRows(client.rows), KEYS)

    await expect(applyLoginIdentityMigration(client, KEYS, preview)).rejects.toThrowError(
      /重复登录身份/,
    )
    expect(client.updates).toHaveLength(0)
    expect(client.calls).not.toContain('BEGIN')
    expect(client.state.committed).toBe(false)
  })

  it('无法处理行：进事务前 abort，一个 UPDATE 都不发', async () => {
    const client = fakeClient([
      legacyRow({ value: 'not-a-cipher', raw: 'A@X.com' }),
      legacyRow({
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        raw: 'a@x.com',
      }),
    ])
    const preview = analyzeLoginIdentities(toRawRows(client.rows), KEYS)

    await expect(applyLoginIdentityMigration(client, KEYS, preview)).rejects.toThrowError(
      /无法解密/,
    )
    expect(client.updates).toHaveLength(0)
    expect(client.state.committed).toBe(false)
  })

  it('审计后数据变化（同一行换了原文）→ 回滚，不写', async () => {
    const client = fakeClient([legacyRow({ raw: 'A@X.com' })])
    const preview = analyzeLoginIdentities(toRawRows(client.rows), KEYS)

    client.rows[0]!.value = encryptIdentityValue('changed@x.com', ENCRYPTION_KEY)

    await expect(applyLoginIdentityMigration(client, KEYS, preview)).rejects.toThrowError(
      /数据发生变化/,
    )
    expect(client.updates).toHaveLength(0)
    expect(client.state.rolledBack).toBe(true)
    expect(client.state.committed).toBe(false)
  })

  it('写失败（rowCount != 1）→ 回滚，不 COMMIT', async () => {
    const failId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    const client = fakeClient([legacyRow({ id: failId, raw: 'A@X.com' })], {
      failUpdateIds: new Set([failId]),
    })
    const preview = analyzeLoginIdentities(toRawRows(client.rows), KEYS)

    await expect(applyLoginIdentityMigration(client, KEYS, preview)).rejects.toThrowError(
      /更新失败/,
    )
    expect(client.state.rolledBack).toBe(true)
    expect(client.state.committed).toBe(false)
  })

  it('唯一索引冲突 23505 → 包成 ViolationError 并回滚', async () => {
    const client = fakeClient([legacyRow({ raw: 'A@X.com' })])
    const preview = analyzeLoginIdentities(toRawRows(client.rows), KEYS)
    const originalQuery = client.query.bind(client)
    client.query = async (sql: string, params?: unknown[]) => {
      if (sql.trim().startsWith('UPDATE')) {
        throw Object.assign(new Error('duplicate key value'), { code: '23505' })
      }
      return originalQuery(sql, params)
    }

    await expect(applyLoginIdentityMigration(client, KEYS, preview)).rejects.toThrowError(/23505/)
    expect(client.state.rolledBack).toBe(true)
    expect(client.state.committed).toBe(false)
  })
})

describe('参数面：显式 --pg-db / dry-run / --yes', () => {
  it('audit 必须显式 --pg-db，且拒绝 --apply / --yes', () => {
    expect(parseLoginIdentifierAuditArgs(['--pg-db', 'target'])).toEqual({
      pgDbName: 'target',
      envFile: '',
    })
    expect(() => parseLoginIdentifierAuditArgs([])).toThrowError(/--pg-db/)
    expect(() => parseLoginIdentifierAuditArgs(['--pg-db', 'target', '--apply'])).toThrowError(
      /只读命令/,
    )
    expect(() =>
      parseLoginIdentifierAuditArgs(['--pg-db', 'target', '--apply', '--yes']),
    ).toThrowError(/只读命令/)
  })

  it('migrate 默认 dry-run；--apply --yes 才写；--yes 单独用被拒', () => {
    expect(parseLoginIdentifierMigrateArgs(['--pg-db', 'target'])).toEqual({
      pgDbName: 'target',
      envFile: '',
      apply: false,
      yes: false,
    })
    expect(
      parseLoginIdentifierMigrateArgs([
        '--pg-db',
        'target',
        '--env-file',
        'apps/server/env-local/.env.production',
        '--apply',
        '--yes',
      ]),
    ).toEqual({
      pgDbName: 'target',
      envFile: 'apps/server/env-local/.env.production',
      apply: true,
      yes: true,
    })
    expect(() => parseLoginIdentifierMigrateArgs(['--pg-db', 'target', '--yes'])).toThrowError(
      /--apply/,
    )
  })

  it('未知参数 / 缺参数值都明确报错', () => {
    expect(() => parseLoginIdentifierMigrateArgs(['--pg-db'])).toThrowError(/缺参数值/)
    expect(() => parseLoginIdentifierMigrateArgs(['--pg-db', 'target', '--dry-run'])).toThrowError(
      /未知参数/,
    )
  })
})

describe('readLoginIdentityRows', () => {
  it('把物理列映射成审计行（SQL 只取 login 手机号 / 邮箱）', async () => {
    const client = fakeClient([legacyRow({ raw: 'A@X.com' }), passwordRow()])
    const rows = await readLoginIdentityRows(client)

    expect(rows[0]).toMatchObject({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      userId: USER_ADMIN,
      realm: 'admin',
      type: 'emailAddress',
    })
    expect(client.calls[0]).toContain("purpose = 'login'")
    expect(client.calls[0]).toContain("'phoneNumber', 'emailAddress'")
  })
})

describe('重复组第三用户不影响分组（防御性用例）', () => {
  it('不同 canonical hash 不在同一组', () => {
    const report = analyzeLoginIdentities(
      toRawRows([
        legacyRow({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', raw: 'A@X.com' }),
        legacyRow({
          id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          user_id: USER_THIRD,
          raw: 'other@x.com',
        }),
      ]),
      KEYS,
    )

    expect(report.duplicates).toHaveLength(0)
  })
})

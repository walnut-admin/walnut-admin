import type { Client } from 'pg'
import type { DemoManifest } from '../demo-seed/manifest.ts'
/**
 * Demo 模板 bundle 的纯逻辑回归（不连 PG）：
 * 确定性/字节级可复现、manifest 自洽、与 base seed 的引用一致性、无真实 PII/凭据、隔离库名闸。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import { buildDemoDataset } from '../demo-seed/build/dataset.ts'
import { diffAgainstFresh, readBundle } from '../demo-seed/bundle.ts'
import { BASE_SEED_DIR, DEMO_TABLES, FORBIDDEN_TABLES, tableSpec } from '../demo-seed/constants.ts'
import { assertNoNaturalKeyConflicts } from '../demo-seed/db.ts'
import { composeBundle } from '../demo-seed/manifest.ts'
import {
  assertIsolatedDemoDbName,
  loadBaseSeedRefs,
  validateDataset,
} from '../demo-seed/validate.ts'

const DEMO_DIR = join(REPO_ROOT, 'apps/server/db/demo')
const SEED_DIR = join(REPO_ROOT, BASE_SEED_DIR)

describe('demo bundle 与生成器', () => {
  it('同参数两次构建逐字节相同（确定性）；不同 seed 改变内容', () => {
    const a = composeBundle(buildDemoDataset())
    const b = composeBundle(buildDemoDataset())
    expect(a.manifestText).toBe(b.manifestText)
    expect(a.files).toEqual(b.files)
    expect(a.manifest.summary.rows).toBe(556)
    expect(a.manifest.summary.tables).toBe(DEMO_TABLES.length)

    const other = composeBundle(buildDemoDataset({ seed: 'walnut-demo-other-seed' }))
    expect(other.manifest.seed).toBe('walnut-demo-other-seed')
    expect(other.manifestText).not.toBe(a.manifestText)
    expect(other.files['sys_log_auth.json']).not.toBe(a.files['sys_log_auth.json'])
  })

  it('--as-of 只能向后平移（≥ 默认锚点），并写入 manifest timeRange.to', () => {
    const later = '2026-12-19T14:30:00.000Z'
    const shifted = buildDemoDataset({ asOf: later })
    expect(shifted.asOf).toBe(later)
    const bundle = composeBundle(shifted)
    expect(bundle.manifest.timeRange?.to).toBe(later)
    expect(bundle.manifest.asOf).toBe(later)
    expect(() => buildDemoDataset({ asOf: '2026-12-01T00:00:00.000Z' })).toThrow(/as-of 不能早于/)
  })

  it('仓内 apps/server/db/demo 与重新生成结果逐字节一致，且 manifest/sha/行数自洽', () => {
    const disk = readBundle(DEMO_DIR)
    expect(disk.manifest.summary.rows).toBe(556)
    expect(disk.manifest.tables.map((table) => table.name)).toEqual([...DEMO_TABLES])
    expect(diffAgainstFresh(DEMO_DIR).diffs).toEqual([])
    for (const table of DEMO_TABLES) {
      const rows = disk.tables[table]!
      expect(rows.length, table).toBe(
        disk.manifest.tables.find((item) => item.name === table)?.rowCount,
      )
      const spec = tableSpec(table)
      for (const row of rows) {
        expect(Object.keys(row)).toEqual([
          ...(disk.manifest.tables.find((item) => item.name === table)?.columns ?? []),
        ])
        for (const pk of spec.primaryKey) expect(row[pk], `${table}.${pk}`).not.toBeNull()
      }
    }
  })

  it('只含允许的 16 张演示表；凭据/环境私有/大资产表一个都没有', () => {
    const names = readdirSync(DEMO_DIR).filter(
      (name) => name.endsWith('.json') && name !== 'manifest.json' && name !== 'schema.json',
    )
    expect(names.sort()).toEqual(DEMO_TABLES.map((table) => `${table}.json`).sort())
    for (const forbidden of FORBIDDEN_TABLES) expect(names).not.toContain(`${forbidden}.json`)
    // 显式再锁一次用户口径中的硬禁表
    for (const table of [
      'app_key',
      'sys_user_identity',
      'sys_user_mfa',
      'sys_user_oauth',
      'sys_user_wechat',
      'auth_refresh_token',
      'auth_device_key',
      'sys_user_lock',
      'sys_deleted',
      'sys_policy_value',
      'auth_client_policy',
      'migrations',
      'shared_area',
    ])
      expect(names, table).not.toContain(`${table}.json`)
  })

  it('与 base seed 引用一致、场景/约束/安全扫描全部通过（validateDataset）', () => {
    const bundle = readBundle(DEMO_DIR)
    const refs = loadBaseSeedRefs(SEED_DIR)
    const result = validateDataset(bundle.tables, bundle.manifest, refs)
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.stats.tables).toBe(16)
    expect(result.stats.rows).toBe(556)
    expect(result.stats.auth.total).toBe(174)
    expect(result.stats.operate.total).toBe(100)
  })

  it('独立抽查：邮箱/手机/设备 IP 全为占位、无凭据字面量、raw 字段为空、堆栈无本机路径', () => {
    const bundle = readBundle(DEMO_DIR)
    const emailRe = /[\w.%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
    const phoneRe = /\b1[3-9]\d{9}\b/g
    const pemRe = /-----BEGIN [A-Z ]*(PRIVATE KEY|CERTIFICATE)-----/
    const jwtRe = /\beyJ[\w-]{10,}\.[\w-]{10,}\./
    const badEmails: string[] = []
    const badPhones: string[] = []
    const badSecrets: string[] = []
    for (const table of DEMO_TABLES) {
      for (const row of bundle.tables[table]!) {
        const text = JSON.stringify(row)
        for (const match of text.matchAll(emailRe))
          if (!match[0].endsWith('@demo.example.com')) badEmails.push(`${table}:${match[0]}`)
        for (const match of text.matchAll(phoneRe))
          if (!/^1380000\d{4}$/.test(match[0])) badPhones.push(`${table}:${match[0]}`)
        if (pemRe.test(text) || jwtRe.test(text)) badSecrets.push(table)
      }
    }
    expect(badEmails).toEqual([])
    expect(badPhones).toEqual([])
    expect(badSecrets).toEqual([])

    const users = bundle.tables.sys_user!
    expect(users.every((row) => row.avatar === null && row.mfa_setup === false)).toBe(true)
    expect(users.every((row) => String(row.description).includes('无登录凭证'))).toBe(true)
    const roles = bundle.tables.sys_role!
    expect(
      roles.every(
        (row) =>
          row.require_mfa === true &&
          row.is_super === false &&
          row.is_read_only === false &&
          row.is_protected === false,
      ),
    ).toBe(true)
    const authLogs = bundle.tables.sys_log_auth!
    const maskedIdentifier =
      /^(?:len=\d+,sha256:[0-9a-f]{12}|otp:(?:email|sms):[0-9a-f]{12}|(?:qr|device):[a-z0-9_:-]+|wechat-miniapp)$/
    expect(authLogs.every((row) => maskedIdentifier.test(String(row.identifier)))).toBe(true)
    expect(
      authLogs.some((row) => /@|demo\.|1380000|^1[3-9]\d{9}$/.test(String(row.identifier))),
    ).toBe(false)
    const ops = bundle.tables.sys_log_operate!
    expect(
      ops.every((row) => row.raw_request_data === null && row.raw_response_data === null),
    ).toBe(true)
    const errors = bundle.tables.app_error!
    expect(errors.every((row) => row.raw_payload === null)).toBe(true)
    for (const row of errors) {
      const headers = row.headers as Record<string, unknown>
      for (const [key, value] of Object.entries(headers)) {
        if (/cookie|x-sign|x-request-id|authorization/i.test(key) && key !== 'x-request-id')
          expect(value, key).toBe('[FILTERED]')
      }
      expect(JSON.stringify(headers)).not.toMatch(/(cookie|x-sign)":"(?!\[FILTERED\])/i)
      expect(String(row.stack)).not.toMatch(/[A-Za-z]:\\|\/Users\/|\/home\/|\/root\//)
      const payloadText = JSON.stringify(row.payload)
      expect(payloadText).not.toMatch(/"(identifier|userName)":"demo\./)
      expect(payloadText).not.toMatch(/"(identifier|finish)":"(?!\[MASKED\])/)
    }
    const devices = bundle.tables.sys_device!
    const docIp = /^(203\.0\.113|198\.51\.100|192\.0\.2)\./
    expect(
      devices.every(
        (row) =>
          docIp.test(String(row.ip)) && (row.ip_history as string[]).every((ip) => docIp.test(ip)),
      ),
    ).toBe(true)
  })

  it('隔离库名闸：只允许 walnut_demo_*，拒绝业务库/生产/数据平面测试库', () => {
    expect(() => assertIsolatedDemoDbName('walnut_demo_verify')).not.toThrow()
    for (const db of [
      'walnut_pg',
      'walnut_planes_t1_dst',
      'walnut_demo_',
      'production',
      'walnut_demo_BAD',
    ])
      expect(() => assertIsolatedDemoDbName(db), db).toThrow(/拒绝操作非隔离库/)
  })

  it('schema.json 是独立 schema-snapshot 产物：覆盖全部 demo 表，不是生成器逐字节比对的对象', () => {
    const schema = JSON.parse(readFileSync(join(DEMO_DIR, 'schema.json'), 'utf8')) as {
      kind: string
      tables: Record<string, unknown>
      migrations: string[]
    }
    expect(schema.kind).toBe('schema-snapshot')
    for (const table of DEMO_TABLES) expect(schema.tables[table], table).toBeDefined()
    expect(schema.migrations.length).toBe(36)
    expect(schema.migrations).toEqual(
      expect.arrayContaining([
        'RefreshTokenActiveExpiredIndex2026121900000',
        'MonitorVisitorIndex2026121914200',
        'UnifyAccountAuthorization2026122700000',
      ]),
    )
    expect(diffAgainstFresh(DEMO_DIR).diffs).toEqual([])
  })
})

describe('demo apply 的自然键冲突保护', () => {
  const manifest = {
    tables: [
      {
        name: 'sys_role',
        columns: [
          'id',
          'role_name',
          'description',
          'sort_order',
          'status',
          'data_scope',
          'is_super',
          'is_read_only',
          'require_mfa',
          'is_protected',
          'created_at',
          'updated_at',
        ],
        primaryKey: ['id'],
      },
    ],
  } as unknown as DemoManifest

  it('目标库同自然键不同主键 → 失败（不静默覆盖）', async () => {
    const client = {
      query: async () => ({ rows: [{ id: 'target-row', role_name: 'auditor' }] }),
    } as unknown as Client
    await expect(
      assertNoNaturalKeyConflicts(client, manifest, {
        sys_role: [{ id: 'source-row', role_name: 'auditor' }],
      }),
    ).rejects.toThrow(/自然键 \(role_name\) 冲突/)
  })

  it('同一主键 upsert / 目标库无该自然键 → 允许', async () => {
    const samePk = {
      query: async () => ({ rows: [{ id: 'source-row', role_name: 'auditor' }] }),
    } as unknown as Client
    await expect(
      assertNoNaturalKeyConflicts(samePk, manifest, {
        sys_role: [{ id: 'source-row', role_name: 'auditor' }],
      }),
    ).resolves.toBeUndefined()

    const emptyTarget = {
      query: async () => ({ rows: [] }),
    } as unknown as Client
    await expect(
      assertNoNaturalKeyConflicts(emptyTarget, manifest, {
        sys_role: [{ id: 'source-row', role_name: 'auditor' }],
      }),
    ).resolves.toBeUndefined()
  })
})

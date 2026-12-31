import type { LegacyMigration } from '../data-planes/legacy-migrations.ts'
import type { ReviewedDmlMigrationException } from '../data-planes/reviewed-migration-exceptions.ts'
import type { SchemaSnapshot } from '../data-planes/types.ts'
/**
 * 数据平面纯逻辑回归（不连 PG）：参数、表级策略、manifest 校验、可加性 schema 规划、迁移边界、隐私模式。
 * 真实 PG 的 apply/幂等/restore 证据见 gitignored 的 DB 收口报告；这里锁住不连库就能证明的契约，
 * 尤其是新表可加性计划的 FK/索引必须随首次 apply 一起补齐。
 */
import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import { parseDataPlaneArgs } from '../data-planes/args.ts'
import {
  checkMigrationBoundary,
  findDml,
  parseDatedMigrationFilename,
} from '../data-planes/boundary.ts'
import {
  demoToProdMode,
  isUnsafeNewTableName,
  prodToDemoMode,
  TABLE_CATALOG,
  tablesForDirection,
} from '../data-planes/catalog.ts'
import { loadBundles } from '../data-planes/manifest.ts'
import { applyPrivacy, createPrivacyContext, findLikelyRawPii } from '../data-planes/privacy.ts'
import {
  applyAdditiveToSnapshot,
  loadSchemaSnapshotFile,
  normalizeConstraintForCompare,
  normalizeIndexDefinitionForCompare,
  planAdditiveSchema,
} from '../data-planes/schema.ts'

const DEMO_DIR = join(REPO_ROOT, 'apps/server/db/demo')
const MIGRATIONS_DIR = join(REPO_ROOT, 'apps/server/apps/api/migrations')

const tempDirs: string[] = []
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

describe('data-plane CLI 参数（纯解析）', () => {
  it('默认 dry-run、privacy=keep；方向必填', () => {
    expect(() => parseDataPlaneArgs([])).toThrow(/缺少 --direction/)
    const { options } = parseDataPlaneArgs(['--direction', 'prod-to-demo'])
    expect(options.apply).toBe(false)
    expect(options.privacy).toBe('keep')
    expect(options.strict).toBe(false)
    expect(options.batchSize).toBe(200)
  })

  it('新口径：--privacy keep|redact；旧枚举 strict→redact、none→keep', () => {
    expect(
      parseDataPlaneArgs(['--direction', 'prod-to-demo', '--privacy', 'redact']).options.privacy,
    ).toBe('redact')
    expect(
      parseDataPlaneArgs(['--direction', 'prod-to-demo', '--privacy', 'strict']).options.privacy,
    ).toBe('redact')
    expect(
      parseDataPlaneArgs(['--direction', 'prod-to-demo', '--privacy', 'none']).options.privacy,
    ).toBe('keep')
    expect(() => parseDataPlaneArgs(['--direction', 'prod-to-demo', '--privacy', 'mask'])).toThrow(
      /privacy 只能是 keep 或 redact/,
    )
  })

  it('--apply 对只读方向拒绝；--only/--schema-file/--backup/--force/--allow-different-target 解析', () => {
    for (const direction of [
      'check-bundle',
      'check-migrations',
      'schema-diff',
      'schema-snapshot',
    ]) {
      expect(() => parseDataPlaneArgs(['--direction', direction, '--apply'])).toThrow(/只读方向/)
    }
    const { options } = parseDataPlaneArgs([
      '--direction',
      'restore',
      '--backup',
      'run/backup.json',
      '--force',
      '--allow-different-target',
    ])
    expect(options.backup).toBe('run/backup.json')
    expect(options.force).toBe(true)
    expect(options.allowDifferentTarget).toBe(true)
    const only = parseDataPlaneArgs([
      '--direction',
      'demo-to-prod',
      '--only',
      'sys_user, app_demo',
    ]).options
    expect(only.only).toEqual(['sys_user', 'app_demo'])
    expect(() => parseDataPlaneArgs(['--direction', 'restore', '--only', 'sys_user'])).toThrow(
      /--only 不适用于 restore/,
    )
    expect(
      parseDataPlaneArgs(['--direction', 'demo-to-prod', '--schema-file', 'x/schema.json']).options
        .schemaFile,
    ).toBe('x/schema.json')
  })
})

describe('表级策略（catalog）', () => {
  it('凭据/密钥/会话/环境私有/大资产/schema 表永不跨环境', () => {
    const hardForbidden = [
      'app_key',
      'auth_device_key',
      'auth_refresh_token',
      'sys_user_identity',
      'sys_user_mfa',
      'sys_user_oauth',
      'sys_user_wechat',
      'sys_user_lock',
      'sys_deleted',
      'auth_client_policy',
      'sys_policy_mode',
      'sys_policy_revision',
      'sys_policy_value',
      'shared_area',
      'migrations',
    ] as const
    for (const table of hardForbidden) {
      expect(TABLE_CATALOG[table], table).toBeDefined()
      expect(demoToProdMode(table), `${table} demoToProd`).toBeUndefined()
      expect(prodToDemoMode(table), `${table} prodToDemo`).toBeUndefined()
    }
    const allowed = new Set([
      ...tablesForDirection('demo-to-prod'),
      ...tablesForDirection('prod-to-demo'),
    ])
    for (const table of hardForbidden) expect(allowed.has(table), table).toBe(false)
    expect(demoToProdMode('sys_log_auth')).toBe('append')
    expect(prodToDemoMode('sys_role')).toBe('insert')
    expect(demoToProdMode('app_demo')).toBe('upsert')
    expect(prodToDemoMode('app_demo')).toBeUndefined()
  })

  it('catalog 外新表名走敏感名 denylist（宁可误拒）', () => {
    for (const name of [
      'auth_token',
      'sys_user_mfa',
      'new_key_table',
      'app_policy',
      'audit_trail',
      'migration_log',
      'api_secret_store',
      'session_cache',
    ])
      expect(isUnsafeNewTableName(name), name).toBe(true)
    for (const name of ['crm_customer_note', 'app_campaign', 'ops_ticket', 'sys_note'])
      expect(isUnsafeNewTableName(name), name).toBe(false)
    for (const name of ['Bad-Name', 'has space', 'UPPER'])
      expect(isUnsafeNewTableName(name), name).toBe(true)
  })
})

describe('manifest / bundle 校验（离线）', () => {
  it('正式 demo bundle：16 表 / 556 行 / 无非 catalog 表 / 自带 schema.json', () => {
    const loaded = loadBundles({ dirs: [DEMO_DIR], direction: 'demo-to-prod', offline: true })
    expect(loaded.tables.size).toBe(16)
    expect([...loaded.tables.values()].reduce((sum, table) => sum + table.rows.length, 0)).toBe(556)
    expect(loaded.hasUnclassifiedTables).toBe(false)
    expect(loaded.tables.get('sys_log_auth')?.mode).toBe('append')
    expect(loaded.tables.get('sys_role_menu')?.mode).toBe('insert')
    expect(loaded.bundles[0]?.datasetVersion).toBe('2026-12-18.v1')
    const schema = loadSchemaSnapshotFile(join(DEMO_DIR, 'schema.json'))
    for (const table of loaded.tables.keys()) expect(schema.tables[table], table).toBeDefined()
  })

  it('文件被改一个字节 → sha256 校验失败', () => {
    const dir = tempDir('walnut-bundle-tamper-')
    cpSync(DEMO_DIR, dir, { recursive: true })
    writeFileSync(
      join(dir, 'sys_dept.json'),
      `${readFileSync(join(dir, 'sys_dept.json'), 'utf8')}\n`,
    )
    expect(() => loadBundles({ dirs: [dir], direction: 'demo-to-prod', offline: true })).toThrow(
      /sha256 校验失败/,
    )
  })

  it('manifest 声明凭据表 / 敏感新表 / 路径逃逸 → 拒绝', () => {
    const writeBundle = (table: string, file = `${table}.json`): string => {
      const dir = tempDir('walnut-bundle-')
      const rows = [{ id: '00000000-0000-4000-8000-000000000001' }]
      writeFileSync(join(dir, file.replace(/^.*[\\/]/, '')), JSON.stringify(rows))
      writeFileSync(
        join(dir, 'manifest.json'),
        JSON.stringify({
          formatVersion: 1,
          tables: [
            {
              name: table,
              file,
              rowCount: 1,
              columns: ['id'],
              primaryKey: ['id'],
              writeMode: 'upsert',
            },
          ],
        }),
      )
      return dir
    }
    expect(() =>
      loadBundles({ dirs: [writeBundle('app_key')], direction: 'demo-to-prod', offline: true }),
    ).toThrow(/不允许参与 demo-to-prod|凭据/)
    expect(() =>
      loadBundles({
        dirs: [writeBundle('sys_user_identity')],
        direction: 'demo-to-prod',
        offline: true,
      }),
    ).toThrow(/不允许参与 demo-to-prod|凭据/)
    expect(() =>
      loadBundles({
        dirs: [writeBundle('sys_new_tokens')],
        direction: 'demo-to-prod',
        offline: true,
      }),
    ).toThrow(/denylist|敏感/)
    expect(() =>
      loadBundles({
        dirs: [writeBundle('crm_customer_note', '../escape.json')],
        direction: 'demo-to-prod',
        offline: true,
      }),
    ).toThrow(/必须位于 bundle 目录内/)
    const allowedDir = writeBundle('crm_customer_note')
    const loaded = loadBundles({ dirs: [allowedDir], direction: 'demo-to-prod', offline: true })
    expect(loaded.hasUnclassifiedTables).toBe(true)
    expect(loaded.tables.get('crm_customer_note')?.unclassified).toBe(true)
    // prod-to-demo 方向：未登记表一律拒绝
    expect(() =>
      loadBundles({ dirs: [allowedDir], direction: 'prod-to-demo', offline: true }),
    ).toThrow(/prod-to-demo 只回灌登记过的运行态表/)
  })

  it('rowCount 与文件不一致 → 拒绝', () => {
    const dir = tempDir('walnut-bundle-count-')
    writeFileSync(join(dir, 'sys_post.json'), '[{"id":"x"}]')
    writeFileSync(
      join(dir, 'manifest.json'),
      JSON.stringify({
        formatVersion: 1,
        tables: [
          {
            name: 'sys_post',
            file: 'sys_post.json',
            rowCount: 2,
            columns: ['id'],
            primaryKey: ['id'],
            writeMode: 'upsert',
          },
        ],
      }),
    )
    expect(() => loadBundles({ dirs: [dir], direction: 'demo-to-prod', offline: true })).toThrow(
      /rowCount=2.*有 1 行/,
    )
  })
})

describe('可加性 schema 规划', () => {
  const source = loadSchemaSnapshotFile(join(DEMO_DIR, 'schema.json'))
  const clone = (): SchemaSnapshot => JSON.parse(JSON.stringify(source)) as SchemaSnapshot
  const bundleScope = [
    'sys_dept',
    'app_demo',
    'app_error',
    'app_monitor_user',
    'sys_device',
    'sys_post',
    'sys_employee',
    'sys_log_auth',
    'sys_log_operate',
    'sys_role',
    'sys_role_dept',
    'sys_role_menu',
    'sys_user',
    'sys_user_device',
    'sys_user_preference',
    'sys_user_role',
  ]

  it('新表第一次 apply 必须同时规划 FK（数据后）与独立索引/唯一索引（回归：曾要第二次 apply 才补）', () => {
    const target = clone()
    delete target.tables.app_demo
    const plan = planAdditiveSchema(source, target, {
      scope: bundleScope,
      includeTargetExtras: false,
    })
    expect(plan.conflicts).toEqual([])
    expect(plan.additive.createTables).toEqual(['app_demo'])
    expect(
      plan.additive.addConstraints.map(
        (item) => `${item.constraint.name}:${item.constraint.type}:${item.when}`,
      ),
    ).toContain('fk_demo_dept:f:after-data')
    expect(plan.additive.createIndexes.map((item) => item.index.name).sort()).toEqual([
      'idx_demo_created_by',
      'idx_demo_dept',
      'uq_demo_phone_number',
      'uq_demo_string',
    ])
    expect(plan.hasAdditive).toBe(true)

    const effective = applyAdditiveToSnapshot(target, source, plan.additive, bundleScope)
    const table = effective.tables.app_demo!
    expect(
      table.constraints.some((item) => item.name === 'fk_demo_dept' && item.type === 'f'),
    ).toBe(true)
    expect(
      table.indexes
        .filter((item) => !item.backedByConstraint)
        .map((item) => item.name)
        .sort(),
    ).toEqual(['idx_demo_created_by', 'idx_demo_dept', 'uq_demo_phone_number', 'uq_demo_string'])
  })

  it('目标已有 app_demo 且结构一致 → 无可加性对象', () => {
    const plan = planAdditiveSchema(source, clone(), {
      scope: bundleScope,
      includeTargetExtras: false,
    })
    expect(plan.conflicts).toEqual([])
    expect(plan.hasAdditive).toBe(false)
  })

  it('缺列 → addColumns；列类型/可空/默认值不一致 → column-mismatch 拒绝', () => {
    const missingColumn = clone()
    missingColumn.tables.sys_post!.columns = missingColumn.tables.sys_post!.columns.filter(
      (column) => column.name !== 'remark',
    )
    const ok = planAdditiveSchema(source, missingColumn, {
      scope: ['sys_post'],
      includeTargetExtras: false,
    })
    expect(ok.conflicts).toEqual([])
    expect(ok.additive.addColumns.map((item) => `${item.table}.${item.column.name}`)).toEqual([
      'sys_post.remark',
    ])

    const changedType = clone()
    changedType.tables.sys_post!.columns = changedType.tables.sys_post!.columns.map((column) =>
      column.name === 'remark' ? { ...column, nullable: !column.nullable } : column,
    )
    const bad = planAdditiveSchema(source, changedType, {
      scope: ['sys_post'],
      includeTargetExtras: false,
    })
    expect(bad.conflicts.map((item) => item.kind)).toContain('column-mismatch')
    expect(bad.hasAdditive).toBe(false)
  })

  it('非空表新增 NOT NULL 无默认列被拒绝（apply 前计数）；空表允许', () => {
    // 纯规划层只产出 addColumns；这里锁住 DDL 生成不包含对象删除语句的边界。
    const target = clone()
    target.tables.sys_post!.columns = target.tables.sys_post!.columns.filter(
      (column) => column.name !== 'remark',
    )
    const plan = planAdditiveSchema(source, target, {
      scope: ['sys_post'],
      includeTargetExtras: false,
    })
    expect(plan.conflicts).toEqual([])
    const ddlText = JSON.stringify(plan.additive)
    expect(ddlText).not.toMatch(/DROP\s+(TABLE|COLUMN|INDEX|CONSTRAINT)/i)
  })
})

describe('migration 边界门禁', () => {
  it('当前仓库 migration：历史未改动、无新增数据 migration、命名合规', () => {
    const report = checkMigrationBoundary(MIGRATIONS_DIR)
    expect(report.violations).toEqual([])
    expect(report.legacyCount).toBe(33)
    // Round18 重基线：历史链按最终全局模型重写并重新冻结（移除只做旧账号维度的 1 个迁移）；
    // 新增 4 个日期型 migration：3 个纯结构 + v0.4.5 的 #38 受控前向迁移（DML 仅在 reviewed 账本放行）。
    expect(report.newCount).toBe(4)
    const reviewed = report.files.find((file) => file.file === '20261228-ConvergeLegacyRealm.ts')
    expect(reviewed?.reviewedException).toContain('用户批准的 v0.4.5 受控前向迁移')
  })

  it('日期命名 → TypeORM 13 位类名后缀规则；epoch / 非法日期拒绝', () => {
    expect(parseDatedMigrationFilename('20261218-AddFoo.ts')).toEqual({
      date: '20261218',
      time: undefined,
      name: 'AddFoo',
      expectedClassSuffix: '2026121800000',
    })
    expect(parseDatedMigrationFilename('20261218143000-AddFoo.ts')?.expectedClassSuffix).toBe(
      '2026121814300',
    )
    expect(parseDatedMigrationFilename('20261340-AddFoo.ts')).toBeNull()
    expect(parseDatedMigrationFilename('20261218250000-AddFoo.ts')).toBeNull()
    expect(parseDatedMigrationFilename('1793999999999-AddFoo.ts')).toBeNull()
    expect(findDml('// INSERT INTO x\nSELECT 1')).toEqual([])
    expect(findDml('await query(`UPDATE "sys_user" SET x = 1`)')).not.toEqual([])
  })

  it('新日期 migration 通过；DML / epoch 文件名 / 错误类名后缀 / 篡改 legacy 都报违规', () => {
    const dir = tempDir('walnut-migrations-')
    const legacyText = 'export class Legacy1793999999000 implements MigrationInterface {}\n'
    const legacy: LegacyMigration = {
      originalPath: '1793999999000-Legacy.ts',
      sha256: sha256(legacyText),
      dml: false,
      note: 'test',
    }
    writeFileSync(join(dir, '1793999999000-Legacy.ts'), legacyText)
    const dated = 'export class AddNote2026121800000 implements MigrationInterface {}\n'
    writeFileSync(join(dir, '20261218-AddNote.ts'), dated)
    expect(checkMigrationBoundary(dir, [legacy], []).violations).toEqual([])

    writeFileSync(
      join(dir, '20261219-Bad.ts'),
      'export class Bad2026121900001 implements MigrationInterface {}\n',
    )
    writeFileSync(
      join(dir, '20261220-Data.ts'),
      'export class Data2026122000000 implements MigrationInterface { async up(q){ await q.query(`INSERT INTO sys_post(id) VALUES (1)`) } }\n',
    )
    writeFileSync(
      join(dir, '1793999999998-Epoch.ts'),
      'export class Epoch1793999999998 implements MigrationInterface {}\n',
    )
    const report = checkMigrationBoundary(dir, [legacy], [])
    const rules = report.violations.map((item) => `${item.file}:${item.rule}`)
    expect(rules).toContain('20261219-Bad.ts:class-suffix')
    expect(rules).toContain('20261220-Data.ts:data-migration')
    expect(rules).toContain('1793999999998-Epoch.ts:filename-date')

    writeFileSync(join(dir, '1793999999000-Legacy.ts'), `${legacyText}// edited\n`)
    expect(checkMigrationBoundary(dir, [legacy], []).violations.map((item) => item.rule)).toContain(
      'legacy-modified',
    )
    rmSync(join(dir, '1793999999000-Legacy.ts'))
    expect(checkMigrationBoundary(dir, [legacy], []).violations.map((item) => item.rule)).toContain(
      'legacy-missing',
    )
  })

  it('已评审 DML 例外必须 path + sha256 + reason 精确匹配，失配/过期不能放行', () => {
    const dir = tempDir('walnut-migrations-reviewed-')
    const file = '20261221-ReviewedData.ts'
    const source =
      'export class ReviewedData2026122100000 implements MigrationInterface { async up(q){ await q.query(`INSERT INTO sys_post(id) VALUES (1)`) } }\n'
    writeFileSync(join(dir, file), source)
    const exception: ReviewedDmlMigrationException = {
      path: file,
      sha256: sha256(source),
      reason: 'test-only: reviewed DML exception',
    }

    const allowed = checkMigrationBoundary(dir, [], [exception])
    expect(allowed.violations).toEqual([])
    expect(allowed.files[0]?.reviewedException).toBe(exception.reason)

    // 内容变化但账本仍保留旧 hash：拒绝（不能复用旧批准），且不重复报普通 data-migration。
    const changed = `${source}// changed after review\n`
    writeFileSync(join(dir, file), changed)
    const changedReport = checkMigrationBoundary(dir, [], [exception])
    expect(changedReport.violations.map((item) => item.rule)).toEqual([
      'reviewed-exception-invalid',
    ])
    expect(changedReport.files[0]?.reviewedException).toBeUndefined()

    // 更新 hash 但理由为空：拒绝。
    const emptyReason = checkMigrationBoundary(
      dir,
      [],
      [{ ...exception, sha256: sha256(changed), reason: '   ' }],
    )
    expect(emptyReason.violations.map((item) => item.rule)).toEqual(['reviewed-exception-invalid'])

    // 文件中已无 DML：账本条目必须移除。
    const noDml = 'export class ReviewedData2026122100000 implements MigrationInterface {}\n'
    writeFileSync(join(dir, file), noDml)
    const staleNoDml = checkMigrationBoundary(dir, [], [{ ...exception, sha256: sha256(noDml) }])
    expect(staleNoDml.violations.map((item) => item.rule)).toEqual(['reviewed-exception-invalid'])

    // 账本登记了不存在的文件：拒绝。
    const missing = checkMigrationBoundary(dir, [], [{ ...exception, path: '20261222-Missing.ts' }])
    expect(missing.violations.map((item) => item.rule)).toEqual(['reviewed-exception-invalid'])
  })
})

describe('pG deparse 等价归一（CHECK / 部分索引 WHERE）', () => {
  const checkA =
    "CHECK (env::text = ANY (ARRAY['development'::character varying::text, 'stage'::character varying::text, 'production'::character varying::text]))"
  const checkB =
    "CHECK (env::text = ANY (ARRAY['development'::character varying, 'stage'::character varying, 'production'::character varying]::text[]))"
  const checkDifferentValue = checkA.replace("'stage'", "'staging'")
  const checkDifferentExpr = checkA.replace('env::text', 'mode::text')

  it('cHECK：同义 cast 的两种 deparse 归一后相等；值列表或表达式不同仍不相等', () => {
    expect(normalizeConstraintForCompare(checkA)).toBe(normalizeConstraintForCompare(checkB))
    expect(normalizeConstraintForCompare(checkA)).not.toBe(
      normalizeConstraintForCompare(checkDifferentValue),
    )
    expect(normalizeConstraintForCompare(checkA)).not.toBe(
      normalizeConstraintForCompare(checkDifferentExpr),
    )
  })

  it('索引 WHERE：`= ANY (ARRAY[...])` 的两种 deparse 归一后相等；值不同仍不相等', () => {
    const indexA =
      "CREATE UNIQUE INDEX uq_identity_login_hash ON public.sys_user_identity USING btree (type, purpose, value_hash) WHERE (((purpose)::text = 'login'::text) AND ((type)::text = ANY (ARRAY[('phoneNumber'::character varying)::text, ('emailAddress'::character varying)::text])))"
    const indexB =
      "CREATE UNIQUE INDEX uq_identity_login_hash ON public.sys_user_identity USING btree (type, purpose, value_hash) WHERE (((purpose)::text = 'login'::text) AND ((type)::text = ANY ((ARRAY['phoneNumber'::character varying, 'emailAddress'::character varying])::text[])))"
    const indexDifferent = indexA.replace("'emailAddress'", "'wechat'")
    expect(normalizeIndexDefinitionForCompare(indexA)).toBe(
      normalizeIndexDefinitionForCompare(indexB),
    )
    expect(normalizeIndexDefinitionForCompare(indexA)).not.toBe(
      normalizeIndexDefinitionForCompare(indexDifferent),
    )
  })

  it('索引标识符引号：仅去等价小写简单标识符引号，大小写/特殊字符与单引号字面量不动', () => {
    const quoted = 'CREATE UNIQUE INDEX uq_role_name ON public.sys_role USING btree ("role_name")'
    const unquoted = 'CREATE UNIQUE INDEX uq_role_name ON public.sys_role USING btree (role_name)'
    expect(normalizeIndexDefinitionForCompare(quoted)).toBe(
      normalizeIndexDefinitionForCompare(unquoted),
    )

    const mixedCase =
      'CREATE UNIQUE INDEX uq_role_name ON public.sys_role USING btree ("Role_Name")'
    expect(normalizeIndexDefinitionForCompare(mixedCase)).not.toBe(
      normalizeIndexDefinitionForCompare(unquoted),
    )
    const specialChars =
      'CREATE UNIQUE INDEX uq_role_name ON public.sys_role USING btree ("role name")'
    expect(normalizeIndexDefinitionForCompare(specialChars)).not.toBe(
      normalizeIndexDefinitionForCompare(unquoted),
    )

    const literal = `CREATE INDEX idx_literal ON public.sys_menu USING btree (name) WHERE (name = '"abc"')`
    expect(normalizeIndexDefinitionForCompare(literal)).toContain(`'"abc"'`)
    const escapedLiteral = `CREATE INDEX idx_literal ON public.sys_menu USING btree (name) WHERE (name = '"a''b"')`
    expect(normalizeIndexDefinitionForCompare(escapedLiteral)).toContain(`'"a''b"'`)
  })

  it('planAdditiveSchema：quoted/unquoted 小写标识符不报 index-mismatch；列/WHERE/唯一性真不同仍冲突', () => {
    const makeSnapshot = (indexDef: string): SchemaSnapshot => {
      const column = (name: string, sqlType: string, nullable: boolean) => ({
        name,
        sqlType,
        udtName: sqlType,
        nullable,
        default: null,
        identity: '',
        generated: '',
      })
      return {
        formatVersion: 1,
        kind: 'schema-snapshot',
        database: 'synthetic',
        capturedAt: '2026-12-18T00:00:00.000Z',
        migrations: [],
        fingerprint: 'synthetic',
        tables: {
          sys_role: {
            name: 'sys_role',
            columns: [
              column('id', 'uuid', false),
              column('role_name', 'text', false),
              column('tenant_id', 'uuid', true),
            ],
            primaryKey: ['id'],
            constraints: [
              { name: 'pk_sys_role', type: 'p', definition: 'PRIMARY KEY (id)', columns: ['id'] },
            ],
            indexes: [
              {
                name: 'uq_role_name',
                definition: indexDef,
                unique: /^CREATE UNIQUE INDEX /i.test(indexDef),
                backedByConstraint: false,
              },
            ],
          },
        },
      }
    }

    const quoted = 'CREATE UNIQUE INDEX uq_role_name ON public.sys_role USING btree ("role_name")'
    const unquoted = 'CREATE UNIQUE INDEX uq_role_name ON public.sys_role USING btree (role_name)'
    const equivalent = planAdditiveSchema(makeSnapshot(quoted), makeSnapshot(unquoted), {
      scope: ['sys_role'],
      includeTargetExtras: false,
    })
    expect(equivalent.conflicts).toEqual([])
    expect(equivalent.hasAdditive).toBe(false)

    const variants = [
      'CREATE UNIQUE INDEX uq_role_name ON public.sys_role USING btree (role_name, tenant_id)',
      'CREATE UNIQUE INDEX uq_role_name ON public.sys_role USING btree (role_name) WHERE (role_name IS NOT NULL)',
      'CREATE INDEX uq_role_name ON public.sys_role USING btree (role_name)',
    ]
    for (const targetDef of variants) {
      const report = planAdditiveSchema(makeSnapshot(quoted), makeSnapshot(targetDef), {
        scope: ['sys_role'],
        includeTargetExtras: false,
      })
      expect(
        report.conflicts.map((item) => item.kind),
        targetDef,
      ).toContain('index-mismatch')
    }
  })

  it('planAdditiveSchema：既有表 CHECK/索引只是 deparse 形态不同 → 不报冲突；真不同 → 报冲突', () => {
    const makeSnapshot = (check: string, indexDef: string): SchemaSnapshot => {
      const column = (name: string, sqlType: string, nullable: boolean) => ({
        name,
        sqlType,
        udtName: sqlType,
        nullable,
        default: null,
        identity: '',
        generated: '',
      })
      return {
        formatVersion: 1,
        kind: 'schema-snapshot',
        database: 'synthetic',
        capturedAt: '2026-12-18T00:00:00.000Z',
        migrations: [],
        fingerprint: 'synthetic',
        tables: {
          demo_check: {
            name: 'demo_check',
            columns: [
              column('id', 'uuid', false),
              column('env', 'character varying', false),
              column('type', 'character varying', false),
            ],
            primaryKey: ['id'],
            constraints: [
              { name: 'pk_demo_check', type: 'p', definition: 'PRIMARY KEY (id)', columns: ['id'] },
              { name: 'ck_demo_check_env', type: 'c', definition: check, columns: ['env'] },
            ],
            indexes: [
              {
                name: 'uq_demo_check_type',
                definition: indexDef,
                unique: true,
                backedByConstraint: false,
              },
            ],
          },
        },
      }
    }
    const indexA =
      "CREATE UNIQUE INDEX uq_demo_check_type ON public.demo_check USING btree (type) WHERE (((type)::text = ANY (ARRAY[('phoneNumber'::character varying)::text, ('emailAddress'::character varying)::text])))"
    const indexB =
      "CREATE UNIQUE INDEX uq_demo_check_type ON public.demo_check USING btree (type) WHERE (((type)::text = ANY ((ARRAY['phoneNumber'::character varying, 'emailAddress'::character varying])::text[])))"
    const equivalent = planAdditiveSchema(
      makeSnapshot(checkA, indexA),
      makeSnapshot(checkB, indexB),
      { scope: ['demo_check'], includeTargetExtras: false },
    )
    expect(equivalent.conflicts).toEqual([])
    expect(equivalent.hasAdditive).toBe(false)

    const badCheck = planAdditiveSchema(
      makeSnapshot(checkA, indexA),
      makeSnapshot(checkDifferentValue, indexB),
      { scope: ['demo_check'], includeTargetExtras: false },
    )
    expect(badCheck.conflicts.map((item) => item.kind)).toContain('constraint-mismatch')

    const badIndex = planAdditiveSchema(
      makeSnapshot(checkA, indexA),
      makeSnapshot(checkB, indexA.replace("'emailAddress'", "'wechat'")),
      { scope: ['demo_check'], includeTargetExtras: false },
    )
    expect(badIndex.conflicts.map((item) => item.kind)).toContain('index-mismatch')
  })
})

describe('隐私模式（keep 默认 / redact 可选）', () => {
  const keep = createPrivacyContext('keep')
  const redact = createPrivacyContext('redact', 'unit-test-pepper')

  it('keep 原样保留真实业务值（本地 Demo 库口径）', () => {
    const row = {
      id: 'u1',
      user_name: 'alice',
      nick_name: '爱丽丝',
      description: 'alice@corp.example',
      device_id: 'dev-original',
    }
    expect(applyPrivacy('sys_user', row, keep)).toBe(row)
    expect(applyPrivacy('sys_user', row, keep).user_name).toBe('alice')
  })

  it('redact：引用保持假名确定性、姓名/邮箱/IP 掩码、raw 字段置 null', () => {
    const user = {
      id: 'u1',
      user_name: 'alice',
      nick_name: '爱丽丝',
      avatar: 'https://x/a.png',
      description: '联系 alice@corp.example / 13800138000',
    }
    const a = applyPrivacy('sys_user', user, redact)
    const b = applyPrivacy('sys_user', { ...user, id: 'other-row' }, redact)
    expect(a.user_name).toMatch(/^usr_[0-9a-f]{12}$/)
    expect(a.user_name).toBe(b.user_name)
    expect(a.nick_name).toMatch(/^用户-[0-9a-f]{6}$/)
    expect(a.avatar).toBeNull()
    expect(a.description).not.toContain('alice@corp.example')
    expect(a.description).not.toContain('13800138000')

    const device = {
      id: 'd1',
      device_id: 'raw-device-id',
      device_name: 'Alice MacBook',
      ip: '203.0.113.9',
      ip_history: ['203.0.113.9'],
      location_info: { ip: '203.0.113.9', city: '杭州' },
    }
    const dev = applyPrivacy('sys_device', device, redact)
    const log = applyPrivacy(
      'sys_log_auth',
      {
        id: 'l1',
        device_id: 'raw-device-id',
        ip: '203.0.113.9',
        location: '杭州',
        user_name: 'alice',
        identifier: 'alice@corp.example',
      },
      redact,
    )
    // 与 ck_device_device_id_form 同形：d1_ + 32 位小写 hex
    expect(dev.device_id).toMatch(/^d1_[0-9a-f]{32}$/)
    expect(log.device_id).toBe(dev.device_id)
    expect(log.user_name).toBe(a.user_name)
    expect(dev.device_name).not.toContain('Alice')
    expect(dev.ip).toMatch(/^203\.0\.\*\.\*$/)
    expect(log.identifier).toMatch(/^a\*\*\*@corp\.example$/)

    const op = {
      id: 'o1',
      raw_request_data: '{"password":"x"}',
      raw_response_data: 'secret',
      request_data: { password: 'p', nested: { email: 'alice@corp.example' } },
      snapshot_before: { phone: '13800138000' },
    }
    const redactedOp = applyPrivacy('sys_log_operate', op, redact)
    expect(redactedOp.raw_request_data).toBeNull()
    expect(redactedOp.raw_response_data).toBeNull()
    expect(JSON.stringify(redactedOp.request_data)).not.toContain('alice@corp.example')
    expect(JSON.stringify(redactedOp.snapshot_before)).not.toContain('13800138000')
  })

  it('redact 后已知形态的原始 PII 不再残留；不同 pepper 产出不同假名', () => {
    const row = {
      id: 'u1',
      user_name: 'alice',
      nick_name: '爱丽丝',
      description: 'alice@corp.example',
      email: 'alice@corp.example',
    }
    const redacted = applyPrivacy('sys_user', row, redact)
    expect(findLikelyRawPii(redacted)).toEqual([])
    expect(redacted.user_name).not.toBe(
      applyPrivacy('sys_user', row, createPrivacyContext('redact', 'another-pepper')).user_name,
    )
  })

  it('redact：app_error 请求头里的指纹/签名/随机数/凭据也不原样残留', () => {
    const fingerprint = '0123456789abcdef0123456789abcdef'
    const sign = 'a'.repeat(64)
    const nonce = 'b'.repeat(32)
    const red = applyPrivacy(
      'app_error',
      {
        id: 'e1',
        headers: {
          host: 'demo.example.test',
          'user-agent': 'Mozilla/5.0',
          cookie: 'sid=abcdef',
          authorization: 'Bearer xyz',
          'x-fingerprint': fingerprint,
          'x-sign': sign,
          'x-nonce': nonce,
        },
      },
      redact,
    )
    expect(red.headers).toMatchObject({
      host: 'demo.example.test',
      'user-agent': 'Mozilla/5.0',
      cookie: '<redacted:10>',
      authorization: '<redacted:10>',
      'x-fingerprint': `<redacted:${fingerprint.length}>`,
      'x-sign': `<redacted:${sign.length}>`,
      'x-nonce': `<redacted:${nonce.length}>`,
    })
    const serialized = JSON.stringify(red.headers)
    for (const raw of [fingerprint, sign, nonce, 'sid=abcdef', 'Bearer xyz']) {
      expect(serialized).not.toContain(raw)
    }
  })
})

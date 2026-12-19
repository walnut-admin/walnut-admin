import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { WalnutAdminConstMigratedAppSettingKeys } from '@walnut-server/const/app/policy-setting'
import { describe, expect, it } from 'vitest'
import {
  normalizeFamilyValue,
  POLICY_FAMILY_BY_KEY,
  validatePolicyValue,
} from '../policy-center.registry'

/**
 * 179363 回填迁移（冻结）× registry 16 键 drift 守卫（F-06）。
 * 不修改迁移；解析并求值其 `FAMILY_SPECS`，逐键比对名单 / 默认值 / failClosed / 数组约束。
 * 已知冻结偏差（ipBlackList failClosed、白名单 minItems）见下方常量与测试内注释。
 */
const MIGRATION_FILE = '1793630000000-PolicyCenterBackfill.ts'
const migrationPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../../../apps/api/migrations',
  MIGRATION_FILE,
)

interface IMigrationFamilySpec {
  kind: 'object' | 'array' | 'number'
  defaults?: Record<string, unknown>
  failClosedDefaults?: Record<string, unknown>
  required?: readonly string[]
  minItems?: number
  maxItems?: number
}

interface IMigrationExports {
  FAMILY_SPECS: Record<string, IMigrationFamilySpec>
  MIGRATED_KEYS: readonly string[]
  failClosedValueOf: (spec: IMigrationFamilySpec) => unknown
  normalizeFamilyValue: (
    spec: IMigrationFamilySpec,
    raw: unknown,
  ) => { ok: true; value: unknown } | { ok: false; reason: string }
}

function loadMigrationExports(): IMigrationExports {
  const source = readFileSync(migrationPath, 'utf8')
  // 迁移是类型剥离后可由 Node 直接加载的纯 ESM 脚本（仅 `import type`）；这里只做求值取常量，
  // 不执行 `up/down`，也不改文件。去掉 ESM `export` 后交给独立 vm 上下文。
  const stripped = stripTypeScriptTypes(source, {
    mode: 'strip',
  }).replace(/\bexport\s+class\b/g, 'class')
  const evaluated = runInNewContext(
    `${stripped}\n;({ FAMILY_SPECS, MIGRATED_KEYS, failClosedValueOf, normalizeFamilyValue })`,
    {},
    { filename: migrationPath },
  ) as IMigrationExports
  return evaluated
}

const migration = loadMigrationExports()
const MIGRATED_KEYS = [...migration.MIGRATED_KEYS]

// 冻结迁移的已知历史偏差；不在名单内的漂移会直接红。
// ipBlackList：迁移 failClosed=[]，F-02 后 registry=['*']（deny-all 哨兵）。
// 白名单：迁移 minItems=1（拒绝 []），F-06 registry minItems=0（[] = 全部拒绝，合法）。
const KNOWN_FAIL_CLOSED_DEVIATIONS = new Set(['app.global.ipBlackList'])
const KNOWN_MIN_ITEMS_DEVIATIONS = new Set([
  'app.global.osWhiteList',
  'app.global.browserWhiteList',
])

describe('179363 回填迁移 × Policy Center registry（16 键 drift / 等价守卫）', () => {
  it('迁移 MIGRATED_KEYS / FAMILY_SPECS / registry 已迁移键名单三方一致（16 键）', () => {
    expect(MIGRATED_KEYS).toHaveLength(16)
    expect(new Set(MIGRATED_KEYS)).toEqual(new Set(WalnutAdminConstMigratedAppSettingKeys))
    expect(new Set(Object.keys(migration.FAMILY_SPECS))).toEqual(
      new Set(WalnutAdminConstMigratedAppSettingKeys),
    )
    for (const key of MIGRATED_KEYS) {
      expect(POLICY_FAMILY_BY_KEY.has(key), `${key} 缺 registry 描述符`).toBe(true)
    }
  })

  it('16 键默认值：对象族 spec.defaults 逐键等于 registry defaultValue；迁移归一默认值不改变语义', () => {
    for (const key of MIGRATED_KEYS) {
      const spec = migration.FAMILY_SPECS[key]!
      const family = POLICY_FAMILY_BY_KEY.get(key)!
      const registryDefault = family.descriptor.defaultValue

      if (spec.kind === 'object') {
        expect(spec.defaults, `${key}.defaults`).toEqual(registryDefault)
      } else if (spec.kind === 'number') {
        // 数字族迁移不保存默认值，只以 0 作为 failClosedValue；registry 默认同样是 0。
        expect(registryDefault, `${key}.defaultValue`).toBe(0)
      }

      const normalized = migration.normalizeFamilyValue(spec, registryDefault)
      expect(normalized.ok, `${key} registry default 未通过冻结迁移的归一`).toBe(true)
      if (normalized.ok) {
        expect(normalized.value, `${key} 迁移归一 registry 默认值后漂移`).toEqual(registryDefault)
      }
    }
  })

  it('16 键 failClosedValue：逐键等价；两处冻结历史偏差显式登记，其余漂移直接红', () => {
    for (const key of MIGRATED_KEYS) {
      const spec = migration.FAMILY_SPECS[key]!
      const family = POLICY_FAMILY_BY_KEY.get(key)!
      const migrationFailClosed = migration.failClosedValueOf(spec)
      const registryFailClosed = family.failClosedValue

      if (KNOWN_FAIL_CLOSED_DEVIATIONS.has(key)) {
        expect(key).toBe('app.global.ipBlackList')
        // 冻结迁移：数组 failClosed=[]；F-02 registry：['*']（deny-all 哨兵）。
        expect(migrationFailClosed).toEqual([])
        expect(registryFailClosed).toEqual(['*'])
        // 两侧值本身仍都能被各自 schema 接受（迁移侧 ['*'] 也合法）。
        expect(migration.normalizeFamilyValue(spec, registryFailClosed).ok).toBe(true)
        expect(normalizeFamilyValue(family, registryFailClosed).ok).toBe(true)
        continue
      }

      expect(migrationFailClosed, `${key}.failClosedValue`).toEqual(registryFailClosed)

      const migratedNormalized = migration.normalizeFamilyValue(spec, registryFailClosed)
      if (KNOWN_MIN_ITEMS_DEVIATIONS.has(key)) {
        // 迁移冻结 minItems=1 → 拒绝 []；registry F-06 minItems=0 接受 []（= 全部拒绝）。
        expect(migratedNormalized.ok, `${key} 迁移侧应仍拒绝空数组`).toBe(false)
        expect(normalizeFamilyValue(family, registryFailClosed).ok).toBe(true)
        expect(validatePolicyValue(family, registryFailClosed)).toEqual([])
        continue
      }

      expect(migratedNormalized.ok, `${key} registry failClosed 未通过冻结迁移的归一`).toBe(true)
      if (migratedNormalized.ok) {
        expect(migratedNormalized.value, `${key} 迁移归一 registry failClosed 后漂移`).toEqual(
          registryFailClosed,
        )
      }
    }
  })

  it('数组族 min/max 与 registry 对齐（白名单 minItems 为已登记历史偏差）', () => {
    for (const key of MIGRATED_KEYS) {
      const family = POLICY_FAMILY_BY_KEY.get(key)!
      if (family.valueSchema.kind !== 'array') continue

      const spec = migration.FAMILY_SPECS[key]!
      expect(spec.kind, `${key}.kind`).toBe('array')
      expect(spec.maxItems, `${key}.maxItems`).toBe(family.valueSchema.maxItems)
      if (KNOWN_MIN_ITEMS_DEVIATIONS.has(key)) {
        expect(spec.minItems, `${key} 迁移冻结 minItems`).toBe(1)
        expect(family.valueSchema.minItems, `${key} registry F-06 minItems`).toBe(0)
      } else {
        expect(spec.minItems, `${key}.minItems`).toBe(family.valueSchema.minItems)
      }
    }
  })
})

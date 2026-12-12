import type { IWalnutAdminClientPolicy } from '@walnut/contract'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { createDefaultClientPolicy, isWalnutAdminClientType } from '@walnut/contract'
import { describe, expect, it } from 'vitest'

/**
 * 端策略种子 parity：`// -- row:` 注释是 seed 的可机读真源。
 *
 * - 179350 把四端配置列全写 NULL（继承），只保留 status=true；
 * - 179352（M0a）为 admin-mobile 追加一行，同样是全 NULL + status=true。
 *
 * 种子行非空会让 env / contract 默认永不生效（W-26）。admin-mobile 的默认值**不在迁移里
 * 复制**：`createDefaultClientPolicy` 是唯一真源；本 spec 同时读旧行与新行，任何一侧漂移即红。
 * SQL 与注释不一致由集成测试在真实库兜底。
 */

const MIGRATIONS_DIR = join(process.cwd(), 'apps/api/migrations')
const SEED_MIGRATION_PREFIXES = ['1793500000000-', '1793520000000-'] as const

type SeedPolicyRow = Omit<IWalnutAdminClientPolicy, 'realm'>

const CONFIG_FIELDS = [
  'allowConcurrent',
  'shareToken',
  'maxSessions',
  'onNewLogin',
  'replaceScope',
  'absoluteTtlSeconds',
  'requireDevice',
  'requireSign',
  'requireCap',
  'requireMfa',
] as const

function readSeedRows(): SeedPolicyRow[] {
  const rows: SeedPolicyRow[] = []
  const pattern = /^\s*(?:\/\/\s*)?-- row:(.*)$/

  for (const prefix of SEED_MIGRATION_PREFIXES) {
    const file = readdirSync(MIGRATIONS_DIR).find((name) => name.startsWith(prefix))
    if (file === undefined) {
      throw new Error(`缺少 ${prefix}* 迁移：端策略种子的可机读真源不存在（parity 无从校验）`)
    }

    const text = readFileSync(join(MIGRATIONS_DIR, file), 'utf8')
    for (const line of text.split(/\r?\n/)) {
      const match = pattern.exec(line)
      if (match === null) continue
      rows.push(JSON.parse(match[1] ?? '') as SeedPolicyRow)
    }
  }

  return rows
}

describe('auth_client_policy 种子（179350 + 179352）↔ contract 默认策略', () => {
  it('五端各一行，且 clientType 都是合法枚举', () => {
    const rows = readSeedRows()

    expect(rows.map((row) => row.clientType).sort()).toEqual(
      ['admin-desktop', 'admin-mobile', 'admin-web', 'miniapp', 'mobile-app'].sort(),
    )
    for (const row of rows) {
      expect(isWalnutAdminClientType(row.clientType), row.clientType).toBe(true)
    }
  })

  it('配置列全部为 NULL（继承 env / 默认），status=true', () => {
    for (const row of readSeedRows()) {
      for (const field of CONFIG_FIELDS) {
        expect(row[field], `${row.clientType}.${field} 必须是 NULL（继承）`).toBeNull()
      }
      expect(row.status, `${row.clientType}.status`).toBe(true)
    }
  })

  it('contract 默认覆盖五端；仅 admin-web 要求 CAP', () => {
    for (const clientType of [
      'admin-web',
      'admin-desktop',
      'admin-mobile',
      'miniapp',
      'mobile-app',
    ] as const) {
      const defaults = createDefaultClientPolicy(clientType)
      expect(defaults.clientType).toBe(clientType)
      expect(defaults.requireCap).toBe(clientType === 'admin-web')
      expect(defaults.absoluteTtlSeconds).toBeNull()
      expect(defaults.status).toBe(true)
    }
  })

  it('admin-desktop 是已配置档位：contract 默认 require_cap=false', () => {
    expect(createDefaultClientPolicy('admin-desktop').requireCap).toBe(false)
  })

  it('admin-mobile 默认与 seed 行同源：全 NULL 行 → 默认值即生效值', () => {
    const seedRow = readSeedRows().find((row) => row.clientType === 'admin-mobile')
    expect(seedRow, '缺少 admin-mobile 的 // -- row: 种子行').toBeDefined()

    // 默认值只在 contract 里定义一份；迁移行全 NULL（生效值 = 下面这份默认）
    expect(createDefaultClientPolicy('admin-mobile')).toEqual({
      realm: 'admin',
      clientType: 'admin-mobile',
      allowConcurrent: true,
      shareToken: false,
      maxSessions: 3,
      onNewLogin: 'replace',
      replaceScope: 'same_client',
      absoluteTtlSeconds: null,
      requireDevice: true,
      requireSign: true,
      requireCap: false,
      requireMfa: false,
      status: true,
    })
    expect(seedRow).toMatchObject({ clientType: 'admin-mobile', status: true })
  })
})

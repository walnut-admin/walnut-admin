import type { IWalnutAdminClientPolicy, IWalnutAdminRealm } from '@walnut/contract'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import {
  ClientType,
  createDefaultClientPolicy,
  getRealmByClientType,
  isWalnutAdminClientType,
  isWalnutAdminRealm,
  Realm,
} from '@walnut/contract'
import { describe, expect, it } from 'vitest'

/**
 * 端策略种子 parity：`// -- row:` 注释是 seed 的可机读真源（K7b 起含 realm）。
 * 179350 / 179352 的历史行按 legacy 映射回填；179355 为 admin native 追加
 * status=false 占位行并建立 `(realm, client_type)` 唯一键。
 * 默认值只在 contract 定义一份（`createDefaultClientPolicy(realm, clientType)`），
 * 本 spec 同时读旧行与新行，任何一侧漂移即红。
 */

const MIGRATIONS_DIR = join(process.cwd(), 'apps/api/migrations')
const LEGACY_SEED_PREFIXES = ['1793500000000-', '1793520000000-'] as const
const REALM_SEED_PREFIX = '1793550000000-'

type SeedPolicyRow = Omit<IWalnutAdminClientPolicy, 'realm'> & { realm?: IWalnutAdminRealm }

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

  for (const prefix of [...LEGACY_SEED_PREFIXES, REALM_SEED_PREFIX]) {
    const file = readdirSync(MIGRATIONS_DIR).find((name) => name.startsWith(prefix))
    if (file === undefined) {
      throw new Error(`缺少 ${prefix}* 迁移：端策略种子的可机读真源不存在（parity 无从校验）`)
    }

    const text = readFileSync(join(MIGRATIONS_DIR, file), 'utf8')
    for (const line of text.split(/\r?\n/)) {
      const match = pattern.exec(line)
      if (match === null) continue
      const row = JSON.parse(match[1] ?? '') as SeedPolicyRow
      // 历史行没有 realm：按迁移 179355 的 legacy 回填映射还原最终库内形态
      rows.push({
        ...row,
        realm: row.realm ?? getRealmByClientType(row.clientType),
      })
    }
  }

  return rows
}

function seedKey(row: SeedPolicyRow): string {
  return `${row.realm}:${row.clientType}`
}

describe('auth_client_policy 种子（179350 + 179352 + 179355）↔ contract 默认策略', () => {
  it('七行矩阵：每个 clientType 保留 legacy 行，admin native 各追加 status=false 占位', () => {
    const rows = readSeedRows()

    expect(rows.map(seedKey).sort()).toEqual(
      [
        'admin:admin-web',
        'admin:admin-desktop',
        'admin:admin-mobile',
        'admin:miniapp',
        'admin:mobile-app',
        'app:miniapp',
        'app:mobile-app',
      ].sort(),
    )

    for (const row of rows) {
      expect(isWalnutAdminClientType(row.clientType), row.clientType).toBe(true)
      expect(isWalnutAdminRealm(row.realm), `${row.clientType}.realm`).toBe(true)
    }
  })

  it('配置列全部为 NULL（继承 env / 默认）；只有 K7c 前的 admin native 占位行 status=false', () => {
    for (const row of readSeedRows()) {
      for (const field of CONFIG_FIELDS) {
        expect(row[field], `${row.realm}:${row.clientType}.${field} 必须是 NULL（继承）`).toBeNull()
      }

      const adminNativePlaceholder =
        row.realm === Realm.ADMIN &&
        (row.clientType === ClientType.MINIAPP || row.clientType === ClientType.MOBILE_APP)
      expect(row.status, `${row.realm}:${row.clientType}.status`).toBe(!adminNativePlaceholder)
    }
  })

  it('contract 默认按 realm 区分：admin native 有 MFA floor，app 保持基线', () => {
    for (const clientType of [
      ClientType.ADMIN_WEB,
      ClientType.ADMIN_DESKTOP,
      ClientType.ADMIN_MOBILE,
    ] as const) {
      const defaults = createDefaultClientPolicy(Realm.ADMIN, clientType)
      expect(defaults.realm).toBe(Realm.ADMIN)
      expect(defaults.clientType).toBe(clientType)
      expect(defaults.requireDevice).toBe(true)
      expect(defaults.requireSign).toBe(true)
      expect(defaults.absoluteTtlSeconds).toBeNull()
      expect(defaults.status).toBe(true)
    }

    for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP] as const) {
      const admin = createDefaultClientPolicy(Realm.ADMIN, clientType)
      expect(admin).toMatchObject({
        realm: Realm.ADMIN,
        requireMfa: true,
        requireDevice: true,
        requireSign: true,
        requireCap: false,
      })

      const app = createDefaultClientPolicy(Realm.APP, clientType)
      expect(app).toMatchObject({
        realm: Realm.APP,
        requireMfa: false,
        requireDevice: true,
        requireSign: true,
        requireCap: false,
      })
    }
  })

  it('admin-web / admin-desktop 保持既有档位（K7b 对二者零变化）', () => {
    expect(createDefaultClientPolicy(Realm.ADMIN, ClientType.ADMIN_WEB)).toMatchObject({
      requireCap: true,
      requireMfa: false,
      maxSessions: 5,
    })
    expect(createDefaultClientPolicy(Realm.ADMIN, ClientType.ADMIN_DESKTOP)).toMatchObject({
      requireCap: false,
      requireMfa: false,
      maxSessions: 5,
    })
  })

  it('admin-mobile 默认与 179352 行同源：maxSessions=3 / replace', () => {
    expect(createDefaultClientPolicy(Realm.ADMIN, ClientType.ADMIN_MOBILE)).toEqual({
      realm: Realm.ADMIN,
      clientType: ClientType.ADMIN_MOBILE,
      allowConcurrent: true,
      shareToken: false,
      maxSessions: 3,
      onNewLogin: 'replace',
      replaceScope: 'same_client',
      absoluteTtlSeconds: null,
      requireDevice: true,
      requireSign: true,
      requireCap: false,
      requireMfa: true,
      status: true,
    })
  })
})

describe('auth_client_policy 迁移 / entity drift（K7b）', () => {
  function readMigration(): string {
    const file = readdirSync(MIGRATIONS_DIR).find((name) => name.startsWith(REALM_SEED_PREFIX))
    if (file === undefined) throw new Error(`缺少 ${REALM_SEED_PREFIX}* 迁移`)
    return readFileSync(join(MIGRATIONS_DIR, file), 'utf8')
  }

  it('backfill 映射与 contract legacy 映射同源（admin-mobile 归 admin）', () => {
    const sql = readMigration()

    // 只做一次性回填的 CASE；不要求格式，但必须覆盖三类 admin 端 + 两类 app 端
    expect(sql).toMatch(/admin-web[\s\S]*admin-desktop[\s\S]*admin-mobile[\s\S]*'admin'/)
    expect(sql).toMatch(/miniapp[\s\S]*mobile-app[\s\S]*'app'/)
  })

  it('entity 唯一键是 (realm, client_type)，旧 client_type 单列唯一键已删除', () => {
    const entity = readFileSync(
      join(process.cwd(), 'libs/auth/src/modules/client/entity/client-policy.entity.ts'),
      'utf8',
    )

    expect(entity).toContain("@Index('uq_client_policy_realm_client_type', ['realm', 'clientType']")
    expect(entity).not.toContain("'uq_client_policy_client_type'")

    const sql = readMigration()
    expect(sql).toContain('DROP INDEX IF EXISTS uq_client_policy_client_type')
    expect(sql).toContain('uq_client_policy_realm_client_type')
  })
})

import type {
  IWalnutAdminClientPolicy,
  IWalnutAdminLoginChannel,
  IWalnutAdminRealm,
} from '@walnut/contract'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import {
  ClientType,
  createDefaultClientPolicy,
  getRealmByClientType,
  isWalnutAdminClientType,
  isWalnutAdminRealm,
  LoginChannel,
  Realm,
} from '@walnut/contract'
import { describe, expect, it } from 'vitest'

/**
 * 端策略种子 parity：`// -- row:` 是 seed 可机读真源；最终形态 = 179350/179352 历史行
 * + 179349（微信批次）对 app×miniapp 的 replace 生效行 + 179355 realm 化
 * + 179356（K7c）删除 admin-mobile、启用 admin native
 * + 179357 新增 app×Web 占位行 + 179358 启用 app×Web 双端
 * + 179359 归一 desktop / mobile-app 的 require_cap=NULL（标准 CAP 默认）
 * + 179360 归一 miniapp 两行 require_cap=NULL（WXWebAssembly 适配的 cap-wx 默认）。
 * 默认值只在 contract 定义一份；本 spec 在内存里应用全链，任何一侧漂移即红。
 */

const MIGRATIONS_DIR = join(process.cwd(), 'apps/api/migrations')
const LEGACY_SEED_PREFIXES = ['1793500000000-', '1793520000000-'] as const
const WECHAT_MINIAPP_PREFIX = '1793490000000-'
const REALM_SEED_PREFIX = '1793550000000-'
const K7C_SEED_PREFIX = '1793560000000-'
const CHANNELS_SEED_PREFIX = '1793570000000-'
const ENABLE_APP_WEB_PREFIX = '1793580000000-'
const STANDARD_CAP_PREFIX = '1793590000000-'
const MINIAPP_WASM_CAP_PREFIX = '1793600000000-'

/** K7c 删除的种子键：admin-mobile 载体不再存在（历史迁移仍有它的行，最终状态没有） */
const K7C_DELETED_KEYS = new Set(['admin:admin-mobile'])

type SeedPolicyRow = Omit<
  IWalnutAdminClientPolicy,
  'realm' | 'allowedLoginChannels' | 'requireMfaSetup'
> & {
  realm?: IWalnutAdminRealm
  allowedLoginChannels?: readonly IWalnutAdminLoginChannel[] | null
  requireMfaSetup?: boolean | null
}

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
  'allowedLoginChannels',
  'requireMfaSetup',
] as const

function readMigrationText(prefix: string): string {
  const file = readdirSync(MIGRATIONS_DIR).find((name) => name.startsWith(prefix))
  if (file === undefined) {
    throw new Error(`缺少 ${prefix}* 迁移：端策略种子的可机读真源不存在（parity 无从校验）`)
  }
  return readFileSync(join(MIGRATIONS_DIR, file), 'utf8')
}

function readRowsFromMigration(prefix: string): SeedPolicyRow[] {
  const pattern = /^\s*(?:\/\/\s*)?-- row:(.*)$/
  const rows: SeedPolicyRow[] = []
  for (const line of readMigrationText(prefix).split(/\r?\n/)) {
    const match = pattern.exec(line)
    if (match === null) continue
    const row = JSON.parse(match[1] ?? '') as SeedPolicyRow
    // 历史行没有 realm / 新列：按迁移 179355 回填映射与 NULL 缺省归一最终库内形态
    rows.push({
      ...row,
      realm: row.realm ?? getRealmByClientType(row.clientType),
      allowedLoginChannels: row.allowedLoginChannels ?? null,
      requireMfaSetup: row.requireMfaSetup ?? null,
    })
  }

  return rows
}

/**
 * 179349 用 UPDATE 把当时唯一的 miniapp 行配成 on_new_login='replace'（D-MP-6）。
 * 该迁移在 realm 列出现前执行，179355 的 legacy 回填把它归入 app；179350 又把
 * replace_scope 归一为 NULL，但 'replace' 不是默认值，最终保留 —— 纳入 parity。
 * 迁移在最终 schema 重放时必须只作用于 `realm='app'`（不能改 admin:miniapp）。
 */
function applyWechatMiniappEffect(byKey: Map<string, SeedPolicyRow>): void {
  const sql = readMigrationText(WECHAT_MINIAPP_PREFIX)
  const targetsMiniapp =
    /miniappPolicyUpdateSql\('replace'\)/.test(sql) &&
    /realm = 'app' AND client_type = 'miniapp'/.test(sql)
  if (!targetsMiniapp) {
    throw new Error(
      "179349 的 app×miniapp 策略 UPDATE（on_new_login='replace'）不存在：parity 无法还原最终形态",
    )
  }

  const key = 'app:miniapp'
  const row = byKey.get(key)
  if (row === undefined) throw new Error(`${key} 种子行不存在：179349 的生效行无从落位`)
  byKey.set(key, { ...row, onNewLogin: 'replace' })
}

function readSeedRows(): SeedPolicyRow[] {
  const byKey = new Map<string, SeedPolicyRow>()

  for (const prefix of [...LEGACY_SEED_PREFIXES, REALM_SEED_PREFIX]) {
    for (const row of readRowsFromMigration(prefix)) {
      byKey.set(`${row.realm}:${row.clientType}`, row)
    }
  }

  for (const key of K7C_DELETED_KEYS) {
    byKey.delete(key)
  }

  // K7c 只写最终启用行（status=true，其余字段仍 NULL）；同键覆盖 179355 的占位行
  for (const row of readRowsFromMigration(K7C_SEED_PREFIX)) {
    byKey.set(`${row.realm}:${row.clientType}`, row)
  }

  // 追加 (app, admin-web / admin-desktop) 占位行（全 NULL + status=false）
  for (const row of readRowsFromMigration(CHANNELS_SEED_PREFIX)) {
    byKey.set(`${row.realm}:${row.clientType}`, row)
  }

  // 启用 app×Web 两行（status=true，配置列仍 NULL）
  for (const row of readRowsFromMigration(ENABLE_APP_WEB_PREFIX)) {
    byKey.set(`${row.realm}:${row.clientType}`, row)
  }

  // ADR 0044：desktop / mobile-app 四行 require_cap 归一为 NULL（其余配置仍 NULL）
  for (const row of readRowsFromMigration(STANDARD_CAP_PREFIX)) {
    byKey.set(`${row.realm}:${row.clientType}`, row)
  }

  // 179360：miniapp 两行 require_cap 归一为 NULL（cap-wx 默认 true；其余配置仍 NULL）
  for (const row of readRowsFromMigration(MINIAPP_WASM_CAP_PREFIX)) {
    byKey.set(`${row.realm}:${row.clientType}`, row)
  }

  // 179349 的生效行在 179350 归一之后仍保留（on_new_login='replace'）；纳入最终矩阵
  applyWechatMiniappEffect(byKey)

  return [...byKey.values()]
}

function seedKey(row: SeedPolicyRow): string {
  return `${row.realm}:${row.clientType}`
}

describe('auth_client_policy 种子（179349 + 179350 + 179352 + 179355 + 179356 + 179357 + 179358 + 179359 + 179360）↔ contract 默认策略', () => {
  it('八行矩阵：四端 × 双域；admin-mobile 随 K7c 删除；app×Web 随 P1 启用', () => {
    const rows = readSeedRows()

    expect(rows.map(seedKey).sort()).toEqual(
      [
        'admin:admin-web',
        'admin:admin-desktop',
        'admin:miniapp',
        'admin:mobile-app',
        'app:admin-web',
        'app:admin-desktop',
        'app:miniapp',
        'app:mobile-app',
      ].sort(),
    )

    for (const row of rows) {
      expect(isWalnutAdminClientType(row.clientType), row.clientType).toBe(true)
      expect(isWalnutAdminRealm(row.realm), `${row.clientType}.realm`).toBe(true)
    }
  })

  it('启用后：除 179349 的 app×miniapp replace 外配置列全 NULL；八行全部 status=true', () => {
    for (const row of readSeedRows()) {
      for (const field of CONFIG_FIELDS) {
        const explicitWechatMiniapp =
          row.realm === Realm.APP && row.clientType === ClientType.MINIAPP && field === 'onNewLogin'
        expect(row[field], `${row.realm}:${row.clientType}.${field}`).toBe(
          explicitWechatMiniapp ? 'replace' : null,
        )
      }

      expect(row.status, `${row.realm}:${row.clientType}.status`).toBe(true)
    }
  })

  it('179349 生效行：app×miniapp onNewLogin=replace；replaceScope 已被 179350 归一为 NULL', () => {
    const rows = readSeedRows()
    const appMiniapp = rows.find(
      (row) => row.realm === Realm.APP && row.clientType === ClientType.MINIAPP,
    )
    expect(appMiniapp).toMatchObject({ onNewLogin: 'replace', replaceScope: null })

    // admin×miniapp 是 K7c 新启用行（179355 占位 + 179356 启用），不受 179349 影响
    const adminMiniapp = rows.find(
      (row) => row.realm === Realm.ADMIN && row.clientType === ClientType.MINIAPP,
    )
    expect(adminMiniapp).toMatchObject({ onNewLogin: null, replaceScope: null })
  })

  it('contract 默认按 realm 区分：admin native 有 MFA floor，标准 CAP 随 capSolver 能力', () => {
    for (const clientType of [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP] as const) {
      const defaults = createDefaultClientPolicy(Realm.ADMIN, clientType)
      expect(defaults.realm).toBe(Realm.ADMIN)
      expect(defaults.clientType).toBe(clientType)
      expect(defaults.requireDevice).toBe(true)
      expect(defaults.requireSign).toBe(true)
      expect(defaults.requireCap).toBe(true)
      expect(defaults.absoluteTtlSeconds).toBeNull()
      expect(defaults.status).toBe(true)
    }

    // miniapp 经 WXWebAssembly 适配 cap.js（cap-wx）：admin / app 默认都要求标准 CAP
    for (const realm of [Realm.ADMIN, Realm.APP] as const) {
      const miniapp = createDefaultClientPolicy(realm, ClientType.MINIAPP)
      expect(miniapp).toMatchObject({
        realm,
        requireDevice: true,
        requireSign: true,
        requireCap: true,
        requireMfa: realm === Realm.ADMIN,
      })
    }

    // mobile-app 接入标准 cap.js：admin / app 默认都要求 CAP（admin 额外有 MFA floor）
    for (const realm of [Realm.ADMIN, Realm.APP] as const) {
      const mobileApp = createDefaultClientPolicy(realm, ClientType.MOBILE_APP)
      expect(mobileApp).toMatchObject({
        realm,
        requireDevice: true,
        requireSign: true,
        requireCap: true,
        requireMfa: realm === Realm.ADMIN,
      })
    }
  })

  it('admin-web / admin-desktop 都走标准 cap.js：requireCap=true', () => {
    for (const clientType of [ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP] as const) {
      expect(createDefaultClientPolicy(Realm.ADMIN, clientType)).toMatchObject({
        requireCap: true,
        requireMfa: false,
        maxSessions: 5,
      })
    }
  })

  it('admin native 默认与启用的种子行同源（maxSessions=5 / replace；miniapp / mobile-app 默认 CAP）', () => {
    for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP] as const) {
      expect(createDefaultClientPolicy(Realm.ADMIN, clientType)).toEqual({
        realm: Realm.ADMIN,
        clientType,
        allowConcurrent: true,
        shareToken: false,
        maxSessions: 5,
        // 默认同端新设备登录替换旧会话（NULL 行继承该默认；app×miniapp 行显式 replace 同值）
        onNewLogin: 'replace',
        replaceScope: 'same_client',
        absoluteTtlSeconds: null,
        allowedLoginChannels: [LoginChannel.OTP, LoginChannel.OPAQUE, LoginChannel.QR],
        requireDevice: true,
        requireSign: true,
        requireCap: true,
        requireMfa: true,
        requireMfaSetup: true,
        status: true,
      })
    }
  })
})

describe('auth_client_policy 迁移 / entity drift（K7b/K7c）', () => {
  it('179355 backfill 映射仍覆盖历史 admin-mobile（迁移历史不可变）', () => {
    const sql = readMigrationText(REALM_SEED_PREFIX)

    // 只做一次性回填的 CASE；不要求格式，但必须覆盖三类历史 admin 端 + 两类 app 端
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

    const sql = readMigrationText(REALM_SEED_PREFIX)
    expect(sql).toContain('DROP INDEX IF EXISTS uq_client_policy_client_type')
    expect(sql).toContain('uq_client_policy_realm_client_type')
  })

  it('k7c 迁移：删除 admin-mobile 策略行 / RT 行，启用 admin native，收窄两处 CHECK', () => {
    const sql = readMigrationText(K7C_SEED_PREFIX)

    expect(sql).toMatch(/DELETE FROM auth_client_policy[\s\S]*admin-mobile/)
    expect(sql).toMatch(/DELETE FROM auth_refresh_token[\s\S]*admin-mobile/)
    expect(sql).toMatch(
      /SET status = true[\s\S]*'miniapp', 'mobile-app'|'miniapp'[\s\S]*'mobile-app'/,
    )
    expect(sql).toContain(
      "const CLIENT_TYPE_CHECK_FOUR = `client_type IN ('admin-web', 'admin-desktop', 'miniapp', 'mobile-app')`",
    )
    for (const constraint of ['ck_rt_client_type', 'ck_client_policy_client_type']) {
      expect(sql).toContain(`ADD CONSTRAINT ${constraint} CHECK (\${CLIENT_TYPE_CHECK_FOUR})`)
    }
    // 审计历史不可变：sys_log_auth 的 CHECK 保留 admin-mobile 历史值，代码不再写
    expect(sql).not.toContain('ck_log_auth_client_type')
  })

  it('179358 迁移：仅翻 app×Web 两行 status=true，DOWN 带显式配置护栏并退回 status=false', () => {
    const sql = readMigrationText(ENABLE_APP_WEB_PREFIX)

    expect(sql).toMatch(/SET status = true/)
    expect(sql).toMatch(/realm = 'app'[\s\S]*admin-web[\s\S]*admin-desktop/)
    expect(sql).toMatch(/STATUS|status = false/)
    // DOWN 不允许静默丢配置：显式配置列任一非 NULL 即失败
    expect(sql).toMatch(/RAISE EXCEPTION '179358 down:[\s\S]*显式配置/)
  })

  it('179359 迁移：desktop / mobile-app 四行 require_cap=NULL（标准 CAP），保留其它配置；DOWN 还原 NULL 并护栏显式配置', () => {
    const sql = readMigrationText(STANDARD_CAP_PREFIX)

    expect(sql).toMatch(/require_cap = NULL/)
    expect(sql).toMatch(/\(realm = 'admin' AND client_type = 'admin-desktop'\)/)
    expect(sql).toMatch(/\(realm = 'app' AND client_type = 'admin-desktop'\)/)
    expect(sql).toMatch(/\(realm = 'admin' AND client_type = 'mobile-app'\)/)
    expect(sql).toMatch(/\(realm = 'app' AND client_type = 'mobile-app'\)/)
    expect(sql).not.toMatch(/require_cap = NULL[\s\S]*admin-web/)
    expect(sql).not.toMatch(/require_cap = NULL[\s\S]*miniapp/)
    expect(sql).toMatch(/require_cap IS NOT NULL/)
    expect(sql).not.toMatch(/SET require_cap = false/)
    expect(sql).toMatch(/RAISE EXCEPTION '179359 down:[\s\S]*显式/)
  })

  it('179360 迁移：miniapp 两行 require_cap=NULL（cap-wx 默认）+ status=true，保留其它配置；DOWN 还原 NULL 并护栏显式配置', () => {
    const sql = readMigrationText(MINIAPP_WASM_CAP_PREFIX)

    expect(sql).toMatch(/require_cap = NULL/)
    expect(sql).toMatch(/\(realm = 'admin' AND client_type = 'miniapp'\)/)
    expect(sql).toMatch(/\(realm = 'app' AND client_type = 'miniapp'\)/)
    expect(sql).toMatch(/status = true/)
    expect(sql).toMatch(/require_cap IS NOT NULL/)
    expect(sql).not.toMatch(/SET require_cap = false/)
    expect(sql).toMatch(/RAISE EXCEPTION '179360 down:[\s\S]*显式/)
  })
})

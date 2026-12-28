import type { IWalnutAdminClientType, IWalnutAdminLoginChannel } from '@walnut/contract'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import {
  ClientType,
  ClientTypeList,
  createDefaultClientPolicy,
  DefaultAbsoluteTtlSeconds,
  isWalnutAdminClientType,
  LoginChannel,
} from '@walnut/contract'
import { describe, expect, it } from 'vitest'

/**
 * 端策略种子 parity：`// -- row:` 是最终四端策略矩阵的可机读真源。
 *
 * 全局模型下 `auth_client_policy` 以 `client_type` 单维唯一（4 行，无账号维度）：
 * 种子行最终配置列全 NULL（继承 contract 默认），仅 miniapp 的 `on_new_login='replace'`
 * 作为历史显式值保留（与 contract 默认同值）。默认值只在 contract 定义一份；
 * 本 spec 校验迁移链各阶段的 `-- row:` 真源不漂移 + entity 单维唯一键 + contract 默认。
 */

const MIGRATIONS_DIR = join(process.cwd(), 'apps/api/migrations')
const FINAL_MATRIX_PREFIXES = [
  '1793560000000-',
  '1793570000000-',
  '1793580000000-',
  '1793590000000-',
  '1793600000000-',
] as const
const K7C_SEED_PREFIX = '1793560000000-'
const ENABLE_WEB_PREFIX = '1793580000000-'
const STANDARD_CAP_PREFIX = '1793590000000-'
const MINIAPP_CAP_PREFIX = '1793600000000-'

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

interface SeedPolicyRow {
  clientType: IWalnutAdminClientType
  allowConcurrent: boolean | null
  shareToken: boolean | null
  maxSessions: number | null
  onNewLogin: string | null
  replaceScope: string | null
  absoluteTtlSeconds: number | null
  requireDevice: boolean | null
  requireSign: boolean | null
  requireCap: boolean | null
  requireMfa: boolean | null
  allowedLoginChannels: readonly IWalnutAdminLoginChannel[] | null
  requireMfaSetup: boolean | null
  status: boolean
}

function readMigrationName(prefix: string): string {
  const file = readdirSync(MIGRATIONS_DIR).find((name) => name.startsWith(prefix))
  if (file === undefined) {
    throw new Error(`缺少 ${prefix}* 迁移：端策略种子的可机读真源不存在（parity 无从校验）`)
  }
  return file
}

function readMigrationText(prefix: string): string {
  return readFileSync(join(MIGRATIONS_DIR, readMigrationName(prefix)), 'utf8')
}

function readRowsFromMigration(prefix: string): SeedPolicyRow[] {
  const pattern = /^\s*(?:\/\/\s*)?-- row:(.*)$/
  const rows: SeedPolicyRow[] = []
  for (const line of readMigrationText(prefix).split(/\r?\n/)) {
    const match = pattern.exec(line)
    if (match === null) continue
    const row = JSON.parse(match[1] ?? '') as Partial<SeedPolicyRow>
    rows.push({
      ...(row as SeedPolicyRow),
      allowedLoginChannels: row.allowedLoginChannels ?? null,
      requireMfaSetup: row.requireMfaSetup ?? null,
    })
  }

  return rows
}

const EXPECTED_CLIENT_TYPES: readonly IWalnutAdminClientType[] = [
  ClientType.ADMIN_WEB,
  ClientType.ADMIN_DESKTOP,
  ClientType.MINIAPP,
  ClientType.MOBILE_APP,
]

const EXPECTED_DEFAULT_CHANNELS: Record<
  IWalnutAdminClientType,
  readonly IWalnutAdminLoginChannel[]
> = {
  [ClientType.ADMIN_WEB]: [
    LoginChannel.OTP,
    LoginChannel.OPAQUE,
    LoginChannel.OAUTH,
    LoginChannel.QR,
  ],
  [ClientType.ADMIN_DESKTOP]: [
    LoginChannel.OTP,
    LoginChannel.OPAQUE,
    LoginChannel.OAUTH,
    LoginChannel.QR,
  ],
  [ClientType.MINIAPP]: [
    LoginChannel.OTP,
    LoginChannel.OPAQUE,
    LoginChannel.WECHAT,
    LoginChannel.QR,
  ],
  [ClientType.MOBILE_APP]: [LoginChannel.OTP, LoginChannel.OPAQUE, LoginChannel.QR],
}

function sortedRows(rows: readonly SeedPolicyRow[]): SeedPolicyRow[] {
  return [...rows].sort((a, b) => a.clientType.localeCompare(b.clientType))
}

describe('auth_client_policy 最终四端矩阵 ↔ migration parity 真源', () => {
  it('最终矩阵恰为四端单维：admin-web / admin-desktop / miniapp / mobile-app，无重复', () => {
    const rows = readRowsFromMigration(MINIAPP_CAP_PREFIX)

    expect(rows.map((row) => row.clientType).sort()).toEqual([...EXPECTED_CLIENT_TYPES].sort())
    expect(new Set(rows.map((row) => row.clientType)).size).toBe(4)
    for (const row of rows) {
      expect(isWalnutAdminClientType(row.clientType), row.clientType).toBe(true)
      expect(ClientTypeList).toContain(row.clientType)
    }
  })

  it('179356–179360 的 -- row: 真源与最终矩阵逐字段一致（迁移链不产生分叉）', () => {
    const finalRows = sortedRows(readRowsFromMigration(MINIAPP_CAP_PREFIX))
    for (const prefix of FINAL_MATRIX_PREFIXES) {
      const rows = sortedRows(readRowsFromMigration(prefix))
      expect(rows, `${prefix} 的 -- row: 矩阵应与最终四端矩阵一致`).toEqual(finalRows)
    }
  })

  it('最终行：除 miniapp onNewLogin=replace 外配置列全 NULL；四行全部 status=true', () => {
    for (const row of readRowsFromMigration(MINIAPP_CAP_PREFIX)) {
      for (const field of CONFIG_FIELDS) {
        const explicitWechatMiniapp =
          row.clientType === ClientType.MINIAPP && field === 'onNewLogin'
        expect(row[field], `${row.clientType}.${field}`).toBe(
          explicitWechatMiniapp ? 'replace' : null,
        )
      }
      expect(row.status, `${row.clientType}.status`).toBe(true)
    }
  })
})

describe('contract 默认策略（按 clientType 单维）', () => {
  it('四端默认值：device+sign+cap 默认要求，MFA 只由角色属性 / 端策略开启', () => {
    for (const clientType of EXPECTED_CLIENT_TYPES) {
      expect(createDefaultClientPolicy(clientType)).toEqual({
        clientType,
        allowConcurrent: true,
        shareToken: false,
        maxSessions: 5,
        onNewLogin: 'replace',
        replaceScope: 'same_client',
        absoluteTtlSeconds: null,
        allowedLoginChannels: EXPECTED_DEFAULT_CHANNELS[clientType],
        requireDevice: true,
        requireSign: true,
        requireCap: true,
        requireMfa: false,
        requireMfaSetup: false,
        status: true,
      })
    }
  })

  it('默认绝对会话上限：admin-web / admin-desktop 7 天，miniapp / mobile-app 30 天', () => {
    expect(DefaultAbsoluteTtlSeconds).toEqual({
      [ClientType.ADMIN_WEB]: 7 * 24 * 60 * 60,
      [ClientType.ADMIN_DESKTOP]: 7 * 24 * 60 * 60,
      [ClientType.MINIAPP]: 30 * 24 * 60 * 60,
      [ClientType.MOBILE_APP]: 30 * 24 * 60 * 60,
    })
  })

  it('通道默认按载体能力决定：OAuth 仅 Web/Desktop，WeChat 仅小程序，OTP/OPAQUE/QR 四端', () => {
    for (const clientType of EXPECTED_CLIENT_TYPES) {
      const defaults = createDefaultClientPolicy(clientType)
      expect(defaults.allowedLoginChannels).toContain(LoginChannel.OTP)
      expect(defaults.allowedLoginChannels).toContain(LoginChannel.OPAQUE)
      expect(defaults.allowedLoginChannels).toContain(LoginChannel.QR)
      expect(defaults.allowedLoginChannels.includes(LoginChannel.OAUTH)).toBe(
        clientType === ClientType.ADMIN_WEB || clientType === ClientType.ADMIN_DESKTOP,
      )
      expect(defaults.allowedLoginChannels.includes(LoginChannel.WECHAT)).toBe(
        clientType === ClientType.MINIAPP,
      )
    }
  })
})

describe('auth_client_policy entity drift：单维唯一键与列形状', () => {
  const entity = readFileSync(
    join(process.cwd(), 'libs/auth/src/modules/client/entity/client-policy.entity.ts'),
    'utf8',
  )

  it('唯一键是单列 client_type（uq_client_policy_client_type），且只有这一个 @Index', () => {
    expect(entity).toContain(
      "@Index('uq_client_policy_client_type', ['clientType'], { unique: true })",
    )
    expect(entity.match(/@Index\(/g)?.length, 'entity 只应有单维唯一键这一个 @Index').toBe(1)
  })

  it('列集合精确收口（多出账号维度列会在这里红）', () => {
    const columns = [
      ...entity.matchAll(
        /@(?:PrimaryColumn|Column|CreateDateColumn|UpdateDateColumn)\(\{[\s\S]*?name:\s*'([^']+)'/g,
      ),
    ]
      .map((match) => match[1])
      .sort()

    expect(columns).toEqual(
      [
        'id',
        'client_type',
        'allow_concurrent',
        'share_token',
        'max_sessions',
        'on_new_login',
        'replace_scope',
        'absolute_ttl_seconds',
        'require_device',
        'require_sign',
        'require_cap',
        'require_mfa',
        'allowed_login_channels',
        'require_mfa_setup',
        'status',
        'version',
        'created_at',
        'updated_at',
      ].sort(),
    )
  })
})

describe('auth_client_policy 迁移 drift（179356 / 179358 / 179359 / 179360）', () => {
  it('179356：删除 admin-mobile 行与 RT，四端 CHECK 收窄，启用四端矩阵', () => {
    const sql = readMigrationText(K7C_SEED_PREFIX)

    expect(sql).toMatch(/DELETE FROM auth_client_policy[\s\S]*admin-mobile/)
    expect(sql).toMatch(/DELETE FROM auth_refresh_token[\s\S]*admin-mobile/)
    expect(sql).toContain(
      "const CLIENT_TYPE_CHECK_FOUR = `client_type IN ('admin-web', 'admin-desktop', 'miniapp', 'mobile-app')`",
    )
    for (const constraint of ['ck_rt_client_type', 'ck_client_policy_client_type']) {
      expect(sql).toContain(`ADD CONSTRAINT ${constraint} CHECK (\${CLIENT_TYPE_CHECK_FOUR})`)
    }
    // 审计历史不可变：sys_log_auth 的 CHECK 保留 admin-mobile 历史值，代码不再写
    expect(sql).not.toContain('ck_log_auth_client_type')
  })

  it('179358：启用四端 status=true；DOWN 带显式配置护栏并退回 status=false', () => {
    const sql = readMigrationText(ENABLE_WEB_PREFIX)

    expect(sql).toMatch(/SET status = true/)
    expect(sql).toMatch(/client_type IN \('admin-web', 'admin-desktop'\)/)
    expect(sql).toMatch(/RAISE EXCEPTION '179358 down:[\s\S]*显式配置/)
    expect(sql).toMatch(/status = false/)
  })

  it('179359：admin-desktop / mobile-app require_cap=NULL（标准 CAP），DOWN 护栏显式配置', () => {
    const sql = readMigrationText(STANDARD_CAP_PREFIX)

    expect(sql).toContain("(client_type IN ('admin-desktop', 'mobile-app'))")
    expect(sql).toMatch(/require_cap = NULL/)
    expect(sql).toMatch(/require_cap IS NOT NULL/)
    expect(sql).not.toMatch(/SET require_cap = false/)
    expect(sql).toMatch(/RAISE EXCEPTION '179359 down:[\s\S]*显式/)
  })

  it('179360：miniapp require_cap=NULL（cap-wx 默认）+ status=true，DOWN 护栏显式配置', () => {
    const sql = readMigrationText(MINIAPP_CAP_PREFIX)

    expect(sql).toContain("(client_type = 'miniapp')")
    expect(sql).toMatch(/require_cap = NULL/)
    expect(sql).toMatch(/status = true/)
    expect(sql).toMatch(/require_cap IS NOT NULL/)
    expect(sql).not.toMatch(/SET require_cap = false/)
    expect(sql).toMatch(/RAISE EXCEPTION '179360 down:[\s\S]*显式/)
  })
})

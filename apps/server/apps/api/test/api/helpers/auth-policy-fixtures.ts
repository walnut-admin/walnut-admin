import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type { DataSource } from 'typeorm'

/**
 * 认证策略/设置 API spec 共用夹具（原样收编三个 R2-C spec 里重复的
 * `BASELINE_POLICY_ROWS` / `emailSetting` / `opaqueSetting`）。
 *
 * 关键修正：
 * - email 设置补全当前契约键（含 `adminSignup`），避免场景设置缺键回落默认值；
 * - 策略基线不再 `DELETE FROM auth_client_policy` 后硬编码 6 行 NULL 行，而是
 *   **快照本轮库里 migration 播种的真实基线行**，reset 时逐行对比、只恢复被改动的行
 *   （必要时补回被删的基线行 / 删除测试新增的行），避免破坏其他 spec 依赖的种子状态。
 */

export const EMAIL_SETTING_KEY = 'app.auth.email'
export const OPAQUE_SETTING_KEY = 'app.auth.opaque'
export const PASSWORD_SETTING_KEY = 'app.auth.password'

/** 邮箱验证码设置（与 `defaultEmailConfig` / seed 行同键；测试按需 patch） */
export function emailSetting(patch: Record<string, unknown> = {}): string {
  return JSON.stringify({
    authEnable: 1,
    sendEnable: 1,
    verifyFigure: 6,
    verifyTtl: 300,
    sendLimit: 50,
    sendTtl: 600,
    newUserSignup: 1,
    adminSignup: 0,
    dailyLimit: 0,
    ...patch,
  })
}

/** OPAQUE 设置（注册/忘记/改密全开） */
export function opaqueSetting(patch: Record<string, unknown> = {}): string {
  return JSON.stringify({ authEnable: 1, register: 1, forget: 1, change: 1, ...patch })
}

/** app realm 账号密码登录设置 */
export function passwordSetting(patch: Record<string, unknown> = {}): string {
  return JSON.stringify({ authEnable: 1, ...patch })
}

export interface ClientPolicyBaselineRow {
  id: string
  realm: IWalnutAdminRealm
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
  allowedLoginChannels: string[] | null
  requireMfaSetup: boolean | null
  status: boolean
  version: number
}

export interface AuthPolicyFixtureOptions {
  pg: Pick<DataSource, 'query'>
  /** 策略行被重置/改写后失效进程内策略缓存（与生产管理面写路径同口径） */
  invalidate?: (realm?: IWalnutAdminRealm, clientType?: IWalnutAdminClientType) => void
}

export interface AuthPolicyFixture {
  /** 本轮隔离库 migration 播种的基线快照（测试后可据此恢复） */
  baseline: ClientPolicyBaselineRow[]
  /** 把所有被改动过的策略行恢复为基线（未改动的行跳过） */
  reset: () => Promise<void>
  /** 直接改指定策略行（列名 → 值），version + 1 并失效缓存 */
  setColumns: (
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
    columns: Record<string, boolean | number | string | null | string[]>,
  ) => Promise<void>
}

function policyKeyOf(realm: string, clientType: string): string {
  return `${realm}:${clientType}`
}

function samePolicyRow(a: ClientPolicyBaselineRow, b: ClientPolicyBaselineRow): boolean {
  return (
    a.allowConcurrent === b.allowConcurrent &&
    a.shareToken === b.shareToken &&
    a.maxSessions === b.maxSessions &&
    a.onNewLogin === b.onNewLogin &&
    a.replaceScope === b.replaceScope &&
    a.absoluteTtlSeconds === b.absoluteTtlSeconds &&
    a.requireDevice === b.requireDevice &&
    a.requireSign === b.requireSign &&
    a.requireCap === b.requireCap &&
    a.requireMfa === b.requireMfa &&
    JSON.stringify(a.allowedLoginChannels) === JSON.stringify(b.allowedLoginChannels) &&
    a.requireMfaSetup === b.requireMfaSetup &&
    a.status === b.status
  )
}

async function capturePolicyRows(
  pg: Pick<DataSource, 'query'>,
): Promise<ClientPolicyBaselineRow[]> {
  return pg.query<ClientPolicyBaselineRow[]>(
    `SELECT id,
            realm,
            client_type AS "clientType",
            allow_concurrent AS "allowConcurrent",
            share_token AS "shareToken",
            max_sessions AS "maxSessions",
            on_new_login AS "onNewLogin",
            replace_scope AS "replaceScope",
            absolute_ttl_seconds AS "absoluteTtlSeconds",
            require_device AS "requireDevice",
            require_sign AS "requireSign",
            require_cap AS "requireCap",
            require_mfa AS "requireMfa",
            allowed_login_channels AS "allowedLoginChannels",
            require_mfa_setup AS "requireMfaSetup",
            status,
            version
       FROM auth_client_policy
      ORDER BY realm, client_type`,
  )
}

export async function createAuthPolicyFixture(
  options: AuthPolicyFixtureOptions,
): Promise<AuthPolicyFixture> {
  const { pg, invalidate } = options
  const baseline = await capturePolicyRows(pg)
  if (baseline.length === 0) {
    throw new Error(
      '[auth-policy-fixtures] auth_client_policy 基线为空：集成库 migration 未播种策略行',
    )
  }
  const baselineByKey = new Map(
    baseline.map((row) => [policyKeyOf(row.realm, row.clientType), row] as const),
  )

  async function reset(): Promise<void> {
    const current = await capturePolicyRows(pg)
    const currentByKey = new Map(
      current.map((row) => [policyKeyOf(row.realm, row.clientType), row] as const),
    )
    let changed = false

    for (const base of baseline) {
      const key = policyKeyOf(base.realm, base.clientType)
      const cur = currentByKey.get(key)
      if (cur !== undefined && samePolicyRow(cur, base)) {
        continue
      }
      changed = true
      if (cur === undefined) {
        await pg.query(
          `INSERT INTO auth_client_policy
             (id, realm, client_type, allow_concurrent, share_token, max_sessions,
              on_new_login, replace_scope, absolute_ttl_seconds, require_device,
              require_sign, require_cap, require_mfa, allowed_login_channels,
              require_mfa_setup, status, version)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
          [
            base.id,
            base.realm,
            base.clientType,
            base.allowConcurrent,
            base.shareToken,
            base.maxSessions,
            base.onNewLogin,
            base.replaceScope,
            base.absoluteTtlSeconds,
            base.requireDevice,
            base.requireSign,
            base.requireCap,
            base.requireMfa,
            base.allowedLoginChannels,
            base.requireMfaSetup,
            base.status,
            base.version,
          ],
        )
      } else {
        await pg.query(
          `UPDATE auth_client_policy
              SET allow_concurrent = $3,
                  share_token = $4,
                  max_sessions = $5,
                  on_new_login = $6,
                  replace_scope = $7,
                  absolute_ttl_seconds = $8,
                  require_device = $9,
                  require_sign = $10,
                  require_cap = $11,
                  require_mfa = $12,
                  allowed_login_channels = $13,
                  require_mfa_setup = $14,
                  status = $15,
                  version = $16,
                  updated_at = now()
            WHERE realm = $1 AND client_type = $2`,
          [
            base.realm,
            base.clientType,
            base.allowConcurrent,
            base.shareToken,
            base.maxSessions,
            base.onNewLogin,
            base.replaceScope,
            base.absoluteTtlSeconds,
            base.requireDevice,
            base.requireSign,
            base.requireCap,
            base.requireMfa,
            base.allowedLoginChannels,
            base.requireMfaSetup,
            base.status,
            base.version,
          ],
        )
      }
    }

    // 测试自建的行（不在基线快照里）按 (realm, client_type) 精确删除，不做全表 DELETE
    for (const [key, row] of currentByKey) {
      if (!baselineByKey.has(key)) {
        changed = true
        await pg.query('DELETE FROM auth_client_policy WHERE realm = $1 AND client_type = $2', [
          row.realm,
          row.clientType,
        ])
      }
    }

    if (changed) {
      invalidate?.()
    }
  }

  async function setColumns(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
    columns: Record<string, boolean | number | string | null | string[]>,
  ): Promise<void> {
    const entries = Object.entries(columns)
    if (entries.length === 0) return
    const setSql = entries.map(([column], index) => `${column} = $${index + 3}`).join(', ')
    await pg.query(
      `UPDATE auth_client_policy
          SET ${setSql}, version = version + 1, updated_at = now()
        WHERE realm = $1 AND client_type = $2`,
      [
        realm,
        clientType,
        ...entries.map(([, value]) => (Array.isArray(value) ? JSON.stringify(value) : value)),
      ],
    )
    invalidate?.(realm, clientType)
  }

  return { baseline, reset, setColumns }
}

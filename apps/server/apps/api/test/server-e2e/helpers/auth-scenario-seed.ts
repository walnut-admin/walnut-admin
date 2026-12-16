import type { IWalnutAdminClientType, IWalnutAdminRealm, RoleModeType } from '@walnut/contract'
import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import type { ServerE2eHttpResponse } from './client'
import type { ServerE2EIdentity } from './const'
import type { ServerE2eNativeClientType, ServerE2eNativeSession } from './native-client'
import { Buffer } from 'node:buffer'
import { createCipheriv, randomBytes } from 'node:crypto'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import {
  AppPermissions,
  Realm,
  Role,
  RoleMode,
  SystemPermissions,
  WalnutAdminConstAppResponseCode,
} from '@walnut/contract'
import { AES_GCM_WIRE } from '@walnut/contract/crypto-wire'
import { generateSecret } from 'otplib'
import { clearOtpAbuseKeys, loginAppUserWithOtp, readVerifyCode } from './app-users'
import { ServerE2eApiClient } from './client'
import { readServerEnvFile, requireEnvValue } from './env'
import { nativeCodeOf, ServerE2eNativeClient } from './native-client'
import { resolveServerRoot } from './server-process'
import { changePasswordAsAdmin } from './users'

/**
 * 测试进程 fetch 统一 `Connection: close`：server keep-alive 5s，而 OPAQUE/CAP PoW 客户端
 * 计算可能超 5s，复用被服务端关闭的空闲 socket 会偶发 ECONNRESET（非业务失败）。
 * 调用方显式安装/卸载（beforeAll install → afterAll restore），不在模块 import 时改全局 fetch。
 */
export function installScenarioFetchClose(): () => void {
  const originalFetch = globalThis.fetch
  const patchedFetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const headers = new Headers(init?.headers)
    headers.set('connection', 'close')
    return originalFetch(input, { ...init, headers })
  }
  globalThis.fetch = patchedFetch
  let restored = false
  return () => {
    if (restored) return
    restored = true
    if (globalThis.fetch === patchedFetch) {
      globalThis.fetch = originalFetch
    }
  }
}

/**
 * 真实认证/权限场景的账号 × 角色 × 策略矩阵种子（真实 HTTP + PG/Redis，可独立重跑）。
 * 覆盖自定义角色/菜单/权限元素、data_scope（ALL/DEPT/SELF/CUSTOM）、密码/OTP 账号、
 * 策略 API 包装与设置基线；不依赖 seed 角色菜单对账形状，不碰 dev 库 / FLUSHDB。
 * 独立使用：`seedAuthScenario({ identity, pg, redis })` → `matrix.cleanup()`。
 */

export const SCENARIO_PREFIX = 'se2e-scn'
const SCENARIO_EMAIL_SETTING_KEY = 'app.auth.email'
const SCENARIO_FUNCTIONAL_ROLE_KEY = 'app.functional.role'
const SCENARIO_EMAIL_SETTING_NAME = '邮箱验证码 (scenario)'
/** 场景用到的两个设置键已迁移 Policy Center（权威值在 sys_policy_value） */
const SCENARIO_POLICY_SETTING_KEYS = new Set([
  SCENARIO_EMAIL_SETTING_KEY,
  SCENARIO_FUNCTIONAL_ROLE_KEY,
])

/** 自定义权限点（全部来自 contract，不自造未登记权限串） */
export const SCENARIO_PERMISSIONS = {
  policyRead: SystemPermissions.AUTH.POLICY.READ,
  policyList: SystemPermissions.AUTH.POLICY.LIST,
  policyUpdate: SystemPermissions.AUTH.POLICY.UPDATE,
  userList: SystemPermissions.USER.LIST,
  userRead: SystemPermissions.USER.READ,
  userCreate: SystemPermissions.USER.CREATE,
  userUpdateProfile: SystemPermissions.USER.UPDATE_PROFILE,
  roleCreate: SystemPermissions.ROLE.CREATE,
  appSettingList: AppPermissions.SETTING.LIST,
  appSettingRead: AppPermissions.SETTING.READ,
} as const

export const SCENARIO_MENU_NAMES = {
  catalog: 'Se2eScenarioCatalog',
  visible: 'Se2eScenarioVisible',
  hidden: 'Se2eScenarioHidden',
  disabled: 'Se2eScenarioDisabled',
} as const

const SCENARIO_IDS = {
  depts: {
    root: '7e2e0000-0000-4000-8000-000000000401',
    a: '7e2e0000-0000-4000-8000-000000000402',
    b: '7e2e0000-0000-4000-8000-000000000403',
    a1: '7e2e0000-0000-4000-8000-000000000404',
  },
  roles: {
    delegated: '7e2e0000-0000-4000-8000-000000000201',
    business: '7e2e0000-0000-4000-8000-000000000202',
    zeroPermission: '7e2e0000-0000-4000-8000-000000000203',
    disabled: '7e2e0000-0000-4000-8000-000000000204',
    scopeDept: '7e2e0000-0000-4000-8000-000000000205',
    scopeSelf: '7e2e0000-0000-4000-8000-000000000206',
    scopeCustom: '7e2e0000-0000-4000-8000-000000000207',
  },
  menus: {
    catalog: '7e2e0000-0000-4000-8000-000000000301',
    visible: '7e2e0000-0000-4000-8000-000000000302',
    hidden: '7e2e0000-0000-4000-8000-000000000303',
    disabled: '7e2e0000-0000-4000-8000-000000000304',
    elementPolicyRead: '7e2e0000-0000-4000-8000-000000000311',
    elementUserList: '7e2e0000-0000-4000-8000-000000000312',
    elementUserRead: '7e2e0000-0000-4000-8000-000000000313',
    elementUserUpdateProfile: '7e2e0000-0000-4000-8000-000000000314',
    elementAppSettingList: '7e2e0000-0000-4000-8000-000000000315',
    elementAppSettingRead: '7e2e0000-0000-4000-8000-000000000316',
    elementRoleCreate: '7e2e0000-0000-4000-8000-000000000317',
  },
  users: {
    root: '7e2e0000-0000-4000-8000-000000000101',
    developer: '7e2e0000-0000-4000-8000-000000000102',
    admin: '7e2e0000-0000-4000-8000-000000000103',
    delegated: '7e2e0000-0000-4000-8000-000000000104',
    visitorOnly: '7e2e0000-0000-4000-8000-000000000105',
    visitorBusiness: '7e2e0000-0000-4000-8000-000000000106',
    multiCombine: '7e2e0000-0000-4000-8000-000000000107',
    multiSwitch: '7e2e0000-0000-4000-8000-000000000108',
    zeroPermission: '7e2e0000-0000-4000-8000-000000000109',
    noRole: '7e2e0000-0000-4000-8000-000000000110',
    disabled: '7e2e0000-0000-4000-8000-000000000111',
    disabledRoleOnly: '7e2e0000-0000-4000-8000-000000000112',
    disabledRoleUser: '7e2e0000-0000-4000-8000-000000000113',
    scopeDept: '7e2e0000-0000-4000-8000-000000000114',
    scopeSelf: '7e2e0000-0000-4000-8000-000000000115',
    scopeCustom: '7e2e0000-0000-4000-8000-000000000116',
    policyUser: '7e2e0000-0000-4000-8000-000000000117',
    targetA: '7e2e0000-0000-4000-8000-000000000121',
    targetA1: '7e2e0000-0000-4000-8000-000000000122',
    targetB: '7e2e0000-0000-4000-8000-000000000123',
    targetNone: '7e2e0000-0000-4000-8000-000000000124',
  },
} as const

export type ScenarioAccountKey =
  | 'root'
  | 'developer'
  | 'admin'
  | 'delegated'
  | 'visitorOnly'
  | 'visitorBusiness'
  | 'multiCombine'
  | 'multiSwitch'
  | 'zeroPermission'
  | 'noRole'
  | 'disabled'
  | 'disabledRoleUser'
  | 'scopeSwitch'
  | 'policyUser'

export interface ScenarioAccount {
  key: ScenarioAccountKey
  userId: string
  userName: string
  password: string
  /** 仅 OTP-only 账号（如 policyUser）携带；密码账号为 undefined */
  email?: string
  realm: IWalnutAdminRealm
  roleIds: string[]
  roleNames: string[]
  roleMode: RoleModeType
  currentRoleId: string | null
  mfaSetup: boolean
  status: boolean
  deptId: string | null
}

export interface ScenarioOtpAccount {
  userId: string
  userName: string
  email: string
  realm: IWalnutAdminRealm
  roleIds: string[]
  roleNames: string[]
  mfaSetup: boolean
}

export interface ScenarioPolicyBaselineRow {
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
  status: boolean
}

export interface ScenarioPolicyView extends ScenarioPolicyBaselineRow {
  version: number
  updatedAt: string | null
  sources: Record<string, string>
}

export interface ScenarioSettingBaselineRow {
  id: string
  settingKey: string
  settingName: string
  settingType: 'auth' | 'global' | 'functional'
  settingValue: string
  remark: string | null
}

export interface ScenarioBaseline {
  policies: Record<string, ScenarioPolicyBaselineRow>
  settings: Record<string, ScenarioSettingBaselineRow | null>
}

export interface AuthScenarioMatrix {
  accounts: Record<ScenarioAccountKey, ScenarioAccount>
  appUser: ScenarioOtpAccount
  adminNative: ScenarioOtpAccount & { totpSecret: string }
  roles: {
    root: string
    developer: string
    admin: string
    visitor: string
    delegated: string
    business: string
    zeroPermission: string
    disabled: string
    scopeDept: string
    scopeSelf: string
    scopeCustom: string
  }
  menus: typeof SCENARIO_IDS.menus
  depts: typeof SCENARIO_IDS.depts
  targets: {
    targetA: { userId: string; userName: string; deptId: string }
    targetA1: { userId: string; userName: string; deptId: string }
    targetB: { userId: string; userName: string; deptId: string }
    targetNone: { userId: string; userName: string; deptId: null }
  }
  baseline: ScenarioBaseline
  rootClient: ServerE2eApiClient
  rootDeviceId: string
  nextForwardedFor: () => string
  trustDevice: (userId: string, deviceId: string) => Promise<void>
  readPolicy: (
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
  ) => Promise<ScenarioPolicyView>
  patchPolicy: (
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
    patch: Record<string, unknown>,
    options?: { reason?: string; expectedVersion?: number },
  ) => Promise<ServerE2eHttpResponse>
  setPolicyStatus: (
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
    status: boolean,
    options?: { reason?: string; expectedVersion?: number },
  ) => Promise<ServerE2eHttpResponse>
  resetPolicy: (realm: IWalnutAdminRealm, clientType: IWalnutAdminClientType) => Promise<void>
  restorePolicies: () => Promise<void>
  setFunctionalRoleScope: (
    scope: 'scope' | 'global',
    globalValue?: 'combinable' | 'switchable',
  ) => Promise<void>
  restoreSettings: () => Promise<void>
  cleanup: () => Promise<void>
}

export interface SeedAuthScenarioOptions {
  identity: ServerE2EIdentity
  pg: Client
  redis: RedisClientType
}

export interface NativeOtpLoginResult {
  client: ServerE2eNativeClient
  session: ServerE2eNativeSession
  payload: Record<string, unknown>
  identifier: string
}

interface SeedAdminSnapshot {
  id: string
  roleMode: string
  currentRoleId: string | null
  mfaSetup: boolean
  roleIds: string[]
}

function decodeAt(accessToken: string): Record<string, unknown> {
  return ServerE2eApiClient.decodeAccessToken(accessToken)
}

function codeOf(response: { status: number; body: unknown }): number {
  const body = response.body as { code?: unknown } | null
  return typeof body?.code === 'number' ? body.code : response.status
}

function dataOf<T>(response: ServerE2eHttpResponse, label: string): T {
  if (response.status !== 200 || codeOf(response) !== 20000) {
    throw new Error(
      `[auth-scenario][seed] ${label} 失败：HTTP ${response.status} code=${codeOf(response)}`,
    )
  }
  const body = response.body as { data?: T } | null
  if (body === null || body.data === undefined) {
    throw new Error(`[auth-scenario][seed] ${label} 响应缺少 data`)
  }
  return body.data
}

function userIdsOf(ids: readonly string[]): string[] {
  return [...ids]
}

function buildPolicyKey(realm: string, clientType: string): string {
  return `${realm}:${clientType}`
}

async function bumpAuthzVersion(
  redis: RedisClientType,
  identity: ServerE2EIdentity,
  userId: string,
): Promise<void> {
  const key = `${identity.cachePrefix}_${WalnutAdminConstAppCacheKeys.AUTH_USER_VERSION}:${userId}`
  await redis.incr(key)
}

async function trustDeviceRow(pg: Client, userId: string, deviceId: string): Promise<void> {
  const result = await pg.query(
    `UPDATE sys_user_device
        SET trusted = true,
            trusted_expired_at = now() + interval '7 days',
            last_active_at = COALESCE(last_active_at, now()),
            updated_at = now()
      WHERE user_id = $1 AND device_id = $2`,
    [userId, deviceId],
  )
  if ((result.rowCount ?? 0) !== 1) {
    throw new Error(
      `[auth-scenario][seed] 信任设备失败：sys_user_device 无 (userId=${userId}, deviceId=${deviceId}) 行`,
    )
  }
}

function encryptMfaSecret(secret: string): string {
  const envFile = readServerEnvFile(resolveServerRoot())
  const key = Buffer.from(requireEnvValue(envFile.values, 'MFA_ENCRYPTION_KEY'), 'base64')
  const iv = randomBytes(AES_GCM_WIRE.IV_LENGTH)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  const authTag = cipher.getAuthTag()

  return Buffer.concat([iv, ciphertext, authTag]).toString('base64')
}

/**
 * 原生载体真实 OTP 登录（miniapp / mobile-app 共用）：send → 本轮 Redis 读码 →
 * verify → setSession。admin / app 两个账号域共用同一条端点；身份是否允许该载体
 * 由服务端入口策略决定。
 */
export async function loginNativeWithOtp(options: {
  identity: ServerE2EIdentity
  redis: RedisClientType
  identifier: string
  clientType: ServerE2eNativeClientType
  forwardedFor?: string
}): Promise<NativeOtpLoginResult> {
  const { identity, redis, identifier, clientType } = options
  await clearOtpAbuseKeys(redis, identity)

  const client = await ServerE2eNativeClient.create(identity.baseUrl, {
    apiPrefix: identity.apiPrefix,
    apiVersion: identity.apiVersion,
    clientType,
    ...(options.forwardedFor === undefined ? {} : { forwardedFor: options.forwardedFor }),
  })

  const send = await client.anon('POST', '/auth/otp/send', {
    type: 'email',
    identifier,
  })
  if (nativeCodeOf(send) !== 20000) {
    throw new Error(
      `[auth-scenario] OTP send 失败：code=${nativeCodeOf(send)}（client=${clientType}）`,
    )
  }

  const verifyCode = await readVerifyCode(
    redis,
    identity,
    `AUTH:VERIFY_CODE:visitor:login:${identifier}`,
  )
  const verify = await client.anon('POST', '/auth/otp/verify', {
    type: 'email',
    identifier,
    verifyCode,
  })
  const body = verify.body as {
    code: number
    data?: { accessToken?: string; refreshToken?: string; sessionKey?: string }
  }
  if (
    body.code !== WalnutAdminConstAppResponseCode.SUCCESS ||
    typeof body.data?.accessToken !== 'string' ||
    typeof body.data?.refreshToken !== 'string' ||
    typeof body.data?.sessionKey !== 'string'
  ) {
    throw new Error(
      `[auth-scenario] OTP verify 失败：code=${String(body.code)}（client=${clientType}）`,
    )
  }

  const session: ServerE2eNativeSession = {
    accessToken: body.data.accessToken,
    refreshToken: body.data.refreshToken,
    sessionKey: body.data.sessionKey,
  }
  client.setSession(session)
  return { client, session, payload: decodeAt(session.accessToken), identifier }
}

function buildPolicyBaselineMap(
  rows: Array<{
    realm: string
    clientType: string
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
    status: boolean
  }>,
): Record<string, ScenarioPolicyBaselineRow> {
  return Object.fromEntries(
    rows.map((row) => [
      buildPolicyKey(row.realm, row.clientType),
      {
        realm: row.realm as IWalnutAdminRealm,
        clientType: row.clientType as IWalnutAdminClientType,
        allowConcurrent: row.allowConcurrent,
        shareToken: row.shareToken,
        maxSessions: row.maxSessions,
        onNewLogin: row.onNewLogin,
        replaceScope: row.replaceScope,
        absoluteTtlSeconds: row.absoluteTtlSeconds,
        requireDevice: row.requireDevice,
        requireSign: row.requireSign,
        requireCap: row.requireCap,
        requireMfa: row.requireMfa,
        status: row.status,
      },
    ]),
  )
}

export async function seedAuthScenario(
  options: SeedAuthScenarioOptions,
): Promise<AuthScenarioMatrix> {
  const { identity, pg, redis } = options
  const suffix = identity.runId.slice(-8)
  const userNameOf = (key: string): string => `${SCENARIO_PREFIX}-${key}-${suffix}`
  let forwardedCounter = 0
  const nextForwardedFor = (): string => {
    forwardedCounter += 1
    return `127.0.9.${forwardedCounter}`
  }

  const createWebClient = async (): Promise<ServerE2eApiClient> =>
    ServerE2eApiClient.create(identity.baseUrl, {
      apiPrefix: identity.apiPrefix,
      apiVersion: identity.apiVersion,
      opaqueServerIdentifier: identity.opaqueServerIdentifier,
      forwardedFor: nextForwardedFor(),
    })

  // ── 0. 基线快照（策略 / 设置）────────────────────────────────────────────
  const policyBaselineRows = await pg.query<{
    realm: string
    clientType: string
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
    status: boolean
  }>(
    `SELECT realm,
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
            status
       FROM auth_client_policy`,
  )
  const baselineSettingsRows = await pg.query<{
    id: string
    settingKey: string
    settingName: string
    settingType: 'auth' | 'global' | 'functional'
    settingValue: string
    remark: string | null
  }>(
    `SELECT id,
            setting_key AS "settingKey",
            setting_name AS "settingName",
            setting_type AS "settingType",
            setting_value AS "settingValue",
            remark
       FROM app_setting
      WHERE setting_key = ANY($1::text[])`,
    [[SCENARIO_EMAIL_SETTING_KEY, SCENARIO_FUNCTIONAL_ROLE_KEY]],
  )
  // Policy Center 权威值基线优先于 app_setting legacy 行（迁移后真源在 sys_policy_value）
  const baselinePolicyRows = await pg.query<{
    policyKey: string
    value: unknown
  }>(
    `SELECT policy_key AS "policyKey", value
       FROM sys_policy_value
      WHERE policy_key = ANY($1::text[])`,
    [[SCENARIO_EMAIL_SETTING_KEY, SCENARIO_FUNCTIONAL_ROLE_KEY]],
  )
  const baselineSettings: Record<string, ScenarioSettingBaselineRow | null> = {
    [SCENARIO_EMAIL_SETTING_KEY]: null,
    [SCENARIO_FUNCTIONAL_ROLE_KEY]: null,
  }
  for (const row of baselineSettingsRows.rows) {
    baselineSettings[row.settingKey] = {
      id: row.id,
      settingKey: row.settingKey,
      settingName: row.settingName,
      settingType: row.settingType,
      settingValue: row.settingValue,
      remark: row.remark,
    }
  }
  for (const row of baselinePolicyRows.rows) {
    baselineSettings[row.policyKey] = {
      id: `policy:${row.policyKey}`,
      settingKey: row.policyKey,
      settingName: row.policyKey,
      settingType: row.policyKey === SCENARIO_EMAIL_SETTING_KEY ? 'auth' : 'functional',
      settingValue: JSON.stringify(row.value),
      remark: null,
    }
  }
  const baseline: ScenarioBaseline = {
    policies: buildPolicyBaselineMap(policyBaselineRows.rows),
    settings: baselineSettings,
  }

  // ── 1. seed admin 快照 + 临时提升为 root（作为建档口令引导通道）───────────
  const seedAdminRows = await pg.query<{
    id: string
    roleMode: string
    currentRoleId: string | null
    mfaSetup: boolean
  }>(
    `SELECT id, role_mode AS "roleMode", current_role_id AS "currentRoleId", mfa_setup AS "mfaSetup"
       FROM sys_user
      WHERE user_name = $1 AND realm = 'admin'
      LIMIT 1`,
    [identity.adminUserName],
  )
  const seedRow = seedAdminRows.rows[0]
  if (seedRow === undefined) {
    throw new Error(`[auth-scenario][seed] seed 里找不到 admin 用户 "${identity.adminUserName}"`)
  }
  const seedJunctions = await pg.query<{ roleId: string }>(
    'SELECT role_id AS "roleId" FROM sys_user_role WHERE user_id = $1 ORDER BY role_id',
    [seedRow.id],
  )
  const seedSnapshot: SeedAdminSnapshot = {
    id: seedRow.id,
    roleMode: seedRow.roleMode,
    currentRoleId: seedRow.currentRoleId,
    mfaSetup: seedRow.mfaSetup,
    roleIds: seedJunctions.rows.map((row) => row.roleId),
  }

  const seedRoleRows = await pg.query<{ id: string; roleName: string }>(
    `SELECT id, role_name AS "roleName"
       FROM sys_role
      WHERE realm = 'admin' AND role_name = ANY($1::text[])`,
    [[Role.ROOT, Role.DEVELOPER, Role.ADMIN, Role.VISITOR]],
  )
  const seedRoles = new Map(seedRoleRows.rows.map((row) => [row.roleName, row.id]))
  for (const name of [Role.ROOT, Role.DEVELOPER, Role.ADMIN, Role.VISITOR]) {
    if (!seedRoles.has(name)) {
      throw new Error(`[auth-scenario][seed] seed 里找不到 admin realm 角色 "${name}"`)
    }
  }
  const rootRoleId = seedRoles.get(Role.ROOT)!
  const developerRoleId = seedRoles.get(Role.DEVELOPER)!
  const adminRoleId = seedRoles.get(Role.ADMIN)!
  const visitorRoleId = seedRoles.get(Role.VISITOR)!

  const appUserRoleRows = await pg.query<{ id: string }>(
    `SELECT id FROM sys_role WHERE realm = 'app' AND role_name = 'app-user' LIMIT 1`,
  )
  const appUserRoleId = appUserRoleRows.rows[0]?.id
  if (appUserRoleId === undefined) {
    throw new Error('[auth-scenario][seed] seed 里找不到 app realm 角色 "app-user"')
  }

  let bootstrapDeviceId: string | null = null
  let seedAdminElevated = false
  let settingsMutated = false

  const restoreSeedAdminSnapshot = async (): Promise<void> => {
    await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [seedSnapshot.id])
    for (const roleId of seedSnapshot.roleIds) {
      await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
        seedSnapshot.id,
        roleId,
      ])
    }
    await pg.query(
      `UPDATE sys_user
          SET role_mode = $2, current_role_id = $3, mfa_setup = $4, updated_at = now()
        WHERE id = $1`,
      [seedSnapshot.id, seedSnapshot.roleMode, seedSnapshot.currentRoleId, seedSnapshot.mfaSetup],
    )
    await pg.query(
      `UPDATE auth_refresh_token
          SET revoked = true, revoke_reason = 'forceQuitOffline'
        WHERE user_id = $1 AND client_type = 'admin-web' AND revoked = false`,
      [seedSnapshot.id],
    )
    await bumpAuthzVersion(redis, identity, seedSnapshot.id)
    if (bootstrapDeviceId !== null) {
      await pg.query('DELETE FROM sys_log_auth WHERE user_id = $1 AND device_id = $2', [
        seedSnapshot.id,
        bootstrapDeviceId,
      ])
      await pg.query('DELETE FROM sys_device WHERE device_id = $1', [bootstrapDeviceId])
    }
  }

  /** 重置策略键到「无行」：连 revision / mode 一起清，避免下次 version=1 撞历史唯一键 */
  const resetPolicySettingRow = async (key: string): Promise<void> => {
    await pg.query('DELETE FROM sys_policy_revision WHERE policy_key = $1', [key])
    await pg.query('DELETE FROM sys_policy_mode WHERE policy_key = $1', [key])
    await pg.query('DELETE FROM sys_policy_value WHERE policy_key = $1', [key])
    await pg.query('DELETE FROM app_setting WHERE setting_key = $1', [key])
  }

  const restoreSettingsBaselineDirect = async (): Promise<void> => {
    for (const key of [SCENARIO_FUNCTIONAL_ROLE_KEY, SCENARIO_EMAIL_SETTING_KEY]) {
      // 迁移键：清掉 Policy Center 权威值 / 历史与 legacy 影子行；有基线则回填 sys_policy_value
      await resetPolicySettingRow(key)
      const baselineRow = baseline.settings[key]
      if (baselineRow !== null && baselineRow !== undefined) {
        await pg.query(
          `INSERT INTO sys_policy_value (policy_key, value, version)
           VALUES ($1, $2::jsonb, 1)`,
          [key, baselineRow.settingValue],
        )
      }
    }
    await redis.del(`${identity.cachePrefix}_${WalnutAdminConstAppCacheKeys.APP_SETTING}`)
  }

  const cleanupScenarioDbRows = async (): Promise<void> => {
    const fixedIds = userIdsOf(Object.values(SCENARIO_IDS.users))
    const scenarioUsers = await pg.query<{ id: string }>(
      `SELECT id FROM sys_user WHERE id = ANY($1::uuid[]) OR user_name LIKE $2`,
      [fixedIds, `${SCENARIO_PREFIX}-%`],
    )
    const scenarioUserIds = scenarioUsers.rows.map((row) => row.id)
    if (scenarioUserIds.length > 0) {
      const deviceRows = await pg.query<{ deviceId: string | null }>(
        `SELECT DISTINCT device_id AS "deviceId"
           FROM (
             SELECT device_id FROM sys_user_device WHERE user_id = ANY($1::uuid[])
             UNION
             SELECT device_id FROM auth_refresh_token WHERE user_id = ANY($1::uuid[])
             UNION
             SELECT device_id FROM sys_log_auth
              WHERE user_id = ANY($1::uuid[])
                 OR identifier LIKE $2
                 OR user_name LIKE $2
           ) device_ids
          WHERE device_id IS NOT NULL AND device_id <> ''`,
        [scenarioUserIds, `${SCENARIO_PREFIX}-%`],
      )
      const deviceIds = deviceRows.rows
        .map((row) => row.deviceId)
        .filter((deviceId): deviceId is string => typeof deviceId === 'string' && deviceId !== '')
      await pg.query(
        `DELETE FROM sys_log_auth
          WHERE user_id = ANY($1::uuid[])
             OR identifier LIKE $2
             OR user_name LIKE $2
             OR device_id = ANY($3::text[])`,
        [scenarioUserIds, `${SCENARIO_PREFIX}-%`, deviceIds],
      )
      if (deviceIds.length > 0) {
        await pg.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [deviceIds])
      }
    } else {
      await pg.query('DELETE FROM sys_log_auth WHERE identifier LIKE $1 OR user_name LIKE $1', [
        `${SCENARIO_PREFIX}-%`,
      ])
    }
    await pg.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[]) OR user_name LIKE $2', [
      fixedIds,
      `${SCENARIO_PREFIX}-%`,
    ])
    await pg.query('DELETE FROM sys_role WHERE id = ANY($1::uuid[]) OR role_name LIKE $2', [
      userIdsOf(Object.values(SCENARIO_IDS.roles)),
      `${SCENARIO_PREFIX}-%`,
    ])
    await pg.query(
      `DELETE FROM sys_menu
        WHERE id = ANY($1::uuid[]) AND pid IS NOT NULL`,
      [userIdsOf(Object.values(SCENARIO_IDS.menus))],
    )
    await pg.query('DELETE FROM sys_menu WHERE id = ANY($1::uuid[])', [
      userIdsOf(Object.values(SCENARIO_IDS.menus)),
    ])
    for (const deptId of [
      SCENARIO_IDS.depts.a1,
      SCENARIO_IDS.depts.a,
      SCENARIO_IDS.depts.b,
      SCENARIO_IDS.depts.root,
    ]) {
      await pg.query('DELETE FROM sys_dept WHERE id = $1', [deptId])
    }
  }

  try {
    // 幂等清理：同固定 ID / 同前缀旧数据先删（日志/设备 → 用户 → 角色 → 菜单 → 部门）
    await cleanupScenarioDbRows()

    // 临时提升 seed admin 为 root 并登录
    seedAdminElevated = true
    await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [seedSnapshot.id])
    await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      seedSnapshot.id,
      rootRoleId,
    ])
    await pg.query(
      `UPDATE sys_user
        SET role_mode = $2, current_role_id = $3, mfa_setup = true, updated_at = now()
      WHERE id = $1`,
      [seedSnapshot.id, RoleMode.COMBINE, rootRoleId],
    )
    await pg.query(
      `UPDATE auth_refresh_token
        SET revoked = true, revoke_reason = 'forceQuitOffline'
      WHERE user_id = $1 AND client_type = 'admin-web' AND revoked = false`,
      [seedSnapshot.id],
    )
    await bumpAuthzVersion(redis, identity, seedSnapshot.id)

    const bootstrapClient = await createWebClient()
    bootstrapDeviceId = bootstrapClient.serverDeviceId
    await bootstrapClient.loginWithOpaque({
      userName: identity.adminUserName,
      password: identity.adminPassword,
    })
    await trustDeviceRow(pg, seedSnapshot.id, bootstrapClient.serverDeviceId)
    await bootstrapClient.refresh()

    let activeRootClient = bootstrapClient
    const settingRowIds = new Map<string, string>()

    async function refreshSettingCache(): Promise<void> {
      const response = await activeRootClient.root('POST', '/app/setting/cache/refresh')
      dataOf<boolean>(response, 'setting/cache/refresh')
    }

    async function upsertSetting(
      key: string,
      settingName: string,
      settingType: 'auth' | 'global' | 'functional',
      settingValue: string,
      remark?: string | null,
    ): Promise<string> {
      settingsMutated = true
      if (SCENARIO_POLICY_SETTING_KEYS.has(key)) {
        // 迁移键：经 Policy Center API 写（schema/校验/CAS/revision/缓存投影/角色 epoch 失效）
        const value = JSON.parse(settingValue) as unknown
        const versionRows = await pg.query<{ version: number }>(
          'SELECT version FROM sys_policy_value WHERE policy_key = $1 LIMIT 1',
          [key],
        )
        const expectedVersion = versionRows.rows[0]?.version ?? 0
        const response = await activeRootClient.root(
          'PATCH',
          '/system/policy-center/app-settings',
          {
            key,
            value,
            expectedVersion,
            reason: `auth scenario seed: ${settingName}`,
          },
        )
        const data = dataOf<{ revision?: { id?: string } }>(response, `policy center update ${key}`)
        const id = typeof data.revision?.id === 'string' ? data.revision.id : `policy:${key}`
        settingRowIds.set(key, id)
        return id
      }

      const existing = await pg.query<{ id: string }>(
        'SELECT id FROM app_setting WHERE setting_key = $1',
        [key],
      )
      const existingId = existing.rows[0]?.id ?? settingRowIds.get(key)
      const payload = {
        settingKey: key,
        settingName,
        settingType,
        settingValue,
        ...(remark === undefined ? {} : { remark }),
      }
      if (existingId !== undefined) {
        const response = await activeRootClient.root(
          'PUT',
          `/app/setting/${encodeURIComponent(existingId)}`,
          payload,
        )
        dataOf<{ id: string }>(response, `setting update ${key}`)
        settingRowIds.set(key, existingId)
        return existingId
      }

      const response = await activeRootClient.root('POST', '/app/setting', payload)
      const created = dataOf<{ id: string }>(response, `setting create ${key}`)
      if (typeof created.id !== 'string' || created.id === '') {
        throw new Error(`[auth-scenario][seed] setting create ${key} 未返回 id`)
      }
      settingRowIds.set(key, created.id)
      return created.id
    }

    async function deleteSettingRow(key: string): Promise<void> {
      settingsMutated = true
      if (SCENARIO_POLICY_SETTING_KEYS.has(key)) {
        await resetPolicySettingRow(key)
      } else {
        await pg.query('DELETE FROM app_setting WHERE setting_key = $1', [key])
      }
      settingRowIds.delete(key)
      await refreshSettingCache()
    }

    async function readSettingRow(key: string): Promise<ScenarioSettingBaselineRow | undefined> {
      if (SCENARIO_POLICY_SETTING_KEYS.has(key)) {
        const policyRows = await pg.query<{ value: unknown }>(
          'SELECT value FROM sys_policy_value WHERE policy_key = $1 LIMIT 1',
          [key],
        )
        const policyRow = policyRows.rows[0]
        if (policyRow !== undefined) {
          return {
            id: `policy:${key}`,
            settingKey: key,
            settingName: key,
            settingType: key === SCENARIO_EMAIL_SETTING_KEY ? 'auth' : 'functional',
            settingValue: JSON.stringify(policyRow.value),
            remark: null,
          }
        }
      }
      const rows = await pg.query<ScenarioSettingBaselineRow>(
        `SELECT id,
              setting_key AS "settingKey",
              setting_name AS "settingName",
              setting_type AS "settingType",
              setting_value AS "settingValue",
              remark
         FROM app_setting
        WHERE setting_key = $1
        LIMIT 1`,
        [key],
      )
      return rows.rows[0]
    }

    function sameSettingRow(
      current: ScenarioSettingBaselineRow,
      targetRow: ScenarioSettingBaselineRow,
    ): boolean {
      return (
        current.settingKey === targetRow.settingKey &&
        current.settingName === targetRow.settingName &&
        current.settingType === targetRow.settingType &&
        current.settingValue === targetRow.settingValue &&
        (current.remark ?? null) === (targetRow.remark ?? null)
      )
    }

    async function restoreSettingTo(
      key: string,
      targetRow: ScenarioSettingBaselineRow | null,
    ): Promise<void> {
      if (SCENARIO_POLICY_SETTING_KEYS.has(key)) {
        const current = await readSettingRow(key)
        if (targetRow === null) {
          if (current !== undefined) {
            // 先经 API 回写默认语义（触发角色 epoch / 授权快照失效），再删行并刷新缓存
            if (key === SCENARIO_FUNCTIONAL_ROLE_KEY) {
              await upsertSetting(
                key,
                'functional role (scenario restore)',
                'functional',
                JSON.stringify({
                  scope: 'global',
                  globalValue: RoleMode.COMBINE,
                  localKey: 'roleMode',
                  defaultRole: visitorRoleId,
                }),
              )
            }
            await deleteSettingRow(key)
          }
          return
        }

        if (current !== undefined && current.settingValue === targetRow.settingValue) {
          return
        }
        // 基线存在：经 Policy Center API 写回（schema 会收敛 legacy 字段）
        await upsertSetting(
          targetRow.settingKey,
          targetRow.settingName,
          targetRow.settingType,
          targetRow.settingValue,
          targetRow.remark,
        )
        return
      }

      if (targetRow === null) {
        // 目标无该行：先经 API 回写默认语义（触发授权快照/世代失效），再删行并刷新缓存
        if (key === SCENARIO_FUNCTIONAL_ROLE_KEY && settingRowIds.has(key)) {
          await upsertSetting(
            key,
            'functional role (scenario restore)',
            'functional',
            JSON.stringify({
              scope: 'global',
              globalValue: RoleMode.COMBINE,
              localKey: 'roleMode',
              defaultRole: visitorRoleId,
            }),
          )
        }
        const exists = await pg.query<{ id: string }>(
          'SELECT id FROM app_setting WHERE setting_key = $1',
          [key],
        )
        if (exists.rows.length > 0) {
          await deleteSettingRow(key)
        } else if (settingRowIds.has(key)) {
          await refreshSettingCache()
        }
        return
      }

      const current = await readSettingRow(key)
      if (current === undefined) {
        // 目标行被删：按目标 id 精确补回，再走 API 写通道刷新缓存/授权快照
        await pg.query(
          `INSERT INTO app_setting
           (id, setting_key, setting_name, setting_type, setting_value, remark)
         VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            targetRow.id,
            targetRow.settingKey,
            targetRow.settingName,
            targetRow.settingType,
            targetRow.settingValue,
            targetRow.remark,
          ],
        )
        settingRowIds.set(key, targetRow.id)
        await upsertSetting(
          targetRow.settingKey,
          targetRow.settingName,
          targetRow.settingType,
          targetRow.settingValue,
          targetRow.remark,
        )
        return
      }
      if (sameSettingRow(current, targetRow)) {
        return
      }
      // 全字段回写（name/type/key/value/remark 对齐目标）
      await upsertSetting(
        targetRow.settingKey,
        targetRow.settingName,
        targetRow.settingType,
        targetRow.settingValue,
        targetRow.remark,
      )
      if (current.id !== targetRow.id) {
        // 目标行 id 漂移（正常场景不会发生）：同步回目标主键，app_setting.id 无外部 FK 引用
        await pg.query('UPDATE app_setting SET id = $2 WHERE setting_key = $1', [
          targetRow.settingKey,
          targetRow.id,
        ])
        settingRowIds.set(key, targetRow.id)
      }
    }

    async function setFunctionalRoleScope(
      scope: 'scope' | 'global',
      globalValue: 'combinable' | 'switchable' = RoleMode.COMBINE,
    ): Promise<void> {
      const value = JSON.stringify({
        scope,
        globalValue,
        localKey: 'roleMode',
        defaultRole: visitorRoleId,
      })
      await upsertSetting(
        SCENARIO_FUNCTIONAL_ROLE_KEY,
        'functional role (scenario)',
        'functional',
        value,
      )
    }

    // ── 2. 部门 / 自定义角色 / 菜单 矩阵 ───────────────────────────────────────
    await pg.query(
      `INSERT INTO sys_dept (id, parent_id, dept_code, dept_name, sort_order, status)
     VALUES ($1, NULL, $2, $3, 0, 'enabled')`,
      [SCENARIO_IDS.depts.root, `${SCENARIO_PREFIX}-dept-root`, 'Se2e Scenario Root'],
    )
    await pg.query(
      `INSERT INTO sys_dept (id, parent_id, dept_code, dept_name, sort_order, status)
     VALUES ($1, $2, $3, $4, 1, 'enabled')`,
      [SCENARIO_IDS.depts.a, SCENARIO_IDS.depts.root, `${SCENARIO_PREFIX}-dept-a`, 'Se2e Dept A'],
    )
    await pg.query(
      `INSERT INTO sys_dept (id, parent_id, dept_code, dept_name, sort_order, status)
     VALUES ($1, $2, $3, $4, 2, 'enabled')`,
      [SCENARIO_IDS.depts.b, SCENARIO_IDS.depts.root, `${SCENARIO_PREFIX}-dept-b`, 'Se2e Dept B'],
    )
    await pg.query(
      `INSERT INTO sys_dept (id, parent_id, dept_code, dept_name, sort_order, status)
     VALUES ($1, $2, $3, $4, 1, 'enabled')`,
      [SCENARIO_IDS.depts.a1, SCENARIO_IDS.depts.a, `${SCENARIO_PREFIX}-dept-a1`, 'Se2e Dept A1'],
    )

    const customRoles: Array<{
      id: string
      roleName: string
      description: string
      dataScope: number
      status?: boolean
    }> = [
      {
        id: SCENARIO_IDS.roles.delegated,
        roleName: `${SCENARIO_PREFIX}-delegated`,
        description: 'server-e2e 受限委派管理员（权限子集）',
        dataScope: 1,
      },
      {
        id: SCENARIO_IDS.roles.business,
        roleName: `${SCENARIO_PREFIX}-business`,
        description: 'server-e2e 业务角色（仅自助资料 + 设置只读）',
        dataScope: 5,
      },
      {
        id: SCENARIO_IDS.roles.zeroPermission,
        roleName: `${SCENARIO_PREFIX}-zero`,
        description: 'server-e2e 零权限角色',
        dataScope: 1,
      },
      {
        id: SCENARIO_IDS.roles.disabled,
        roleName: `${SCENARIO_PREFIX}-disabled-role`,
        description: 'server-e2e 停用角色（不得贡献权限）',
        dataScope: 1,
        status: false,
      },
      {
        id: SCENARIO_IDS.roles.scopeDept,
        roleName: `${SCENARIO_PREFIX}-scope-dept`,
        description: 'server-e2e 数据权限 DEPT',
        dataScope: 3,
      },
      {
        id: SCENARIO_IDS.roles.scopeSelf,
        roleName: `${SCENARIO_PREFIX}-scope-self`,
        description: 'server-e2e 数据权限 SELF',
        dataScope: 5,
      },
      {
        id: SCENARIO_IDS.roles.scopeCustom,
        roleName: `${SCENARIO_PREFIX}-scope-custom`,
        description: 'server-e2e 数据权限 CUSTOM(deptB)',
        dataScope: 2,
      },
    ]
    for (const role of customRoles) {
      await pg.query(
        `INSERT INTO sys_role (id, role_name, realm, description, sort_order, status, data_scope)
       VALUES ($1, $2, 'admin', $3, 0, $4, $5)`,
        [role.id, role.roleName, role.description, role.status ?? true, role.dataScope],
      )
    }

    const menuRows: Array<{
      id: string
      pid: string | null
      type: 'catalog' | 'menu' | 'element'
      name: string | null
      path: string | null
      component: string | null
      title: string | null
      permission: string | null
      isShow: boolean
      status: boolean
      cache: boolean
    }> = [
      {
        id: SCENARIO_IDS.menus.catalog,
        pid: null,
        type: 'catalog',
        name: SCENARIO_MENU_NAMES.catalog,
        path: 'se2e-scenario',
        component: null,
        title: 'Se2e scenario catalog',
        permission: null,
        isShow: true,
        status: true,
        cache: false,
      },
      {
        id: SCENARIO_IDS.menus.visible,
        pid: SCENARIO_IDS.menus.catalog,
        type: 'menu',
        name: SCENARIO_MENU_NAMES.visible,
        path: 'se2e-visible',
        component: 'demo/features/maskUrl',
        title: 'Se2e visible page',
        permission: null,
        isShow: true,
        status: true,
        cache: true,
      },
      {
        id: SCENARIO_IDS.menus.hidden,
        pid: SCENARIO_IDS.menus.catalog,
        type: 'menu',
        name: SCENARIO_MENU_NAMES.hidden,
        path: 'se2e-hidden',
        component: 'demo/features/maskUrl',
        title: 'Se2e hidden page',
        permission: null,
        isShow: false,
        status: true,
        cache: false,
      },
      {
        id: SCENARIO_IDS.menus.disabled,
        pid: SCENARIO_IDS.menus.catalog,
        type: 'menu',
        name: SCENARIO_MENU_NAMES.disabled,
        path: 'se2e-disabled',
        component: 'demo/features/maskUrl',
        title: 'Se2e disabled page',
        permission: null,
        isShow: true,
        status: false,
        cache: false,
      },
      ...(
        [
          ['elementPolicyRead', SCENARIO_PERMISSIONS.policyRead],
          ['elementUserList', SCENARIO_PERMISSIONS.userList],
          ['elementUserRead', SCENARIO_PERMISSIONS.userRead],
          ['elementUserUpdateProfile', SCENARIO_PERMISSIONS.userUpdateProfile],
          ['elementAppSettingList', SCENARIO_PERMISSIONS.appSettingList],
          ['elementAppSettingRead', SCENARIO_PERMISSIONS.appSettingRead],
          ['elementRoleCreate', SCENARIO_PERMISSIONS.roleCreate],
        ] as const
      ).map(([key, permission]) => ({
        id: SCENARIO_IDS.menus[key],
        pid: SCENARIO_IDS.menus.catalog,
        type: 'element' as const,
        name: null,
        path: null,
        component: null,
        title: null,
        permission,
        isShow: true,
        status: true,
        cache: false,
      })),
    ]
    for (const menu of menuRows) {
      await pg.query(
        `INSERT INTO sys_menu
         (id, pid, type, path, name, component, title, realm, sort_order, is_show, status, cache, permission)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'admin', 0, $8, $9, $10, $11)`,
        [
          menu.id,
          menu.pid,
          menu.type,
          menu.path,
          menu.name,
          menu.component,
          menu.title,
          menu.isShow,
          menu.status,
          menu.cache,
          menu.permission,
        ],
      )
    }

    const assignMenus = async (roleId: string, menuIds: string[]): Promise<void> => {
      for (const menuId of menuIds) {
        await pg.query(
          'INSERT INTO sys_role_menu (role_id, menu_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [roleId, menuId],
        )
      }
    }

    await assignMenus(SCENARIO_IDS.roles.delegated, [
      SCENARIO_IDS.menus.visible,
      SCENARIO_IDS.menus.hidden,
      SCENARIO_IDS.menus.disabled,
      SCENARIO_IDS.menus.elementPolicyRead,
      SCENARIO_IDS.menus.elementUserList,
      SCENARIO_IDS.menus.elementUserRead,
      SCENARIO_IDS.menus.elementAppSettingList,
    ])
    await assignMenus(SCENARIO_IDS.roles.business, [
      SCENARIO_IDS.menus.elementUserUpdateProfile,
      SCENARIO_IDS.menus.elementAppSettingList,
      SCENARIO_IDS.menus.elementAppSettingRead,
    ])
    await assignMenus(SCENARIO_IDS.roles.disabled, [SCENARIO_IDS.menus.elementRoleCreate])
    for (const roleId of [
      SCENARIO_IDS.roles.scopeDept,
      SCENARIO_IDS.roles.scopeSelf,
      SCENARIO_IDS.roles.scopeCustom,
    ]) {
      await assignMenus(roleId, [
        SCENARIO_IDS.menus.elementUserList,
        SCENARIO_IDS.menus.elementUserRead,
      ])
    }
    await pg.query(
      'INSERT INTO sys_role_dept (role_id, dept_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [SCENARIO_IDS.roles.scopeCustom, SCENARIO_IDS.depts.b],
    )

    // ── 3. 固定账号（先建人无角色 → 真实管理端改密 → 再挂角色）────────────────
    const passwords = {
      root: `Se2e-root-${randomBytes(8).toString('hex')}`,
      developer: `Se2e-dev-${randomBytes(8).toString('hex')}`,
      admin: `Se2e-admin-${randomBytes(8).toString('hex')}`,
      delegated: `Se2e-delegated-${randomBytes(8).toString('hex')}`,
      noRole: `Se2e-norole-${randomBytes(8).toString('hex')}`,
      disabled: `Se2e-disabled-${randomBytes(8).toString('hex')}`,
    } as const

    const accountSpecs: Array<{
      key: keyof typeof passwords
      userId: string
      roleIds: string[]
      roleNames: string[]
      roleMode: RoleModeType
      currentRoleId: string | null
      mfaSetup: boolean
      status: boolean
      deptId: string | null
    }> = [
      {
        key: 'root',
        userId: SCENARIO_IDS.users.root,
        roleIds: [rootRoleId],
        roleNames: [Role.ROOT],
        roleMode: RoleMode.COMBINE,
        currentRoleId: rootRoleId,
        mfaSetup: true,
        status: true,
        deptId: null,
      },
      {
        key: 'developer',
        userId: SCENARIO_IDS.users.developer,
        roleIds: [developerRoleId],
        roleNames: [Role.DEVELOPER],
        roleMode: RoleMode.COMBINE,
        currentRoleId: developerRoleId,
        mfaSetup: true,
        status: true,
        deptId: null,
      },
      {
        key: 'admin',
        userId: SCENARIO_IDS.users.admin,
        roleIds: [adminRoleId],
        roleNames: [Role.ADMIN],
        roleMode: RoleMode.COMBINE,
        currentRoleId: adminRoleId,
        mfaSetup: true,
        status: true,
        deptId: null,
      },
      {
        key: 'delegated',
        userId: SCENARIO_IDS.users.delegated,
        roleIds: [SCENARIO_IDS.roles.delegated],
        roleNames: [`${SCENARIO_PREFIX}-delegated`],
        roleMode: RoleMode.COMBINE,
        currentRoleId: SCENARIO_IDS.roles.delegated,
        mfaSetup: true,
        status: true,
        deptId: null,
      },
      {
        key: 'noRole',
        userId: SCENARIO_IDS.users.noRole,
        roleIds: [],
        roleNames: [],
        roleMode: RoleMode.SWITCH,
        currentRoleId: null,
        mfaSetup: false,
        status: true,
        deptId: null,
      },
      {
        key: 'disabled',
        userId: SCENARIO_IDS.users.disabled,
        roleIds: [visitorRoleId],
        roleNames: [Role.VISITOR],
        roleMode: RoleMode.SWITCH,
        currentRoleId: visitorRoleId,
        mfaSetup: false,
        status: false,
        deptId: null,
      },
    ]

    const userNameOfKey = (key: ScenarioAccountKey): string => userNameOf(key)
    for (const spec of accountSpecs) {
      await pg.query(
        `INSERT INTO sys_user
         (id, user_name, nick_name, status, role_mode, current_role_id, mfa_setup, realm, dept_id)
       VALUES ($1, $2, $3, true, 'switchable', NULL, $4, 'admin', $5)`,
        [spec.userId, userNameOfKey(spec.key), userNameOfKey(spec.key), spec.mfaSetup, spec.deptId],
      )
    }

    // 数据权限靶用户（无登录凭据/无角色；仅用于列表与详情数据范围断言）
    const targetDefs = [
      {
        key: 'targetA' as const,
        id: SCENARIO_IDS.users.targetA,
        deptId: SCENARIO_IDS.depts.a,
      },
      {
        key: 'targetA1' as const,
        id: SCENARIO_IDS.users.targetA1,
        deptId: SCENARIO_IDS.depts.a1,
      },
      {
        key: 'targetB' as const,
        id: SCENARIO_IDS.users.targetB,
        deptId: SCENARIO_IDS.depts.b,
      },
      {
        key: 'targetNone' as const,
        id: SCENARIO_IDS.users.targetNone,
        deptId: null,
      },
    ]
    for (const target of targetDefs) {
      const name = userNameOf(target.key)
      await pg.query(
        `INSERT INTO sys_user
         (id, user_name, nick_name, status, role_mode, current_role_id, mfa_setup, realm, dept_id)
       VALUES ($1, $2, $3, true, 'switchable', NULL, false, 'admin', $4)`,
        [target.id, name, name, target.deptId],
      )
    }

    // 真实管理端改密：目标此刻均无角色 → 不会命中受保护目标 step-up
    for (const spec of accountSpecs) {
      await changePasswordAsAdmin(activeRootClient, identity, {
        userId: spec.userId,
        userName: userNameOfKey(spec.key),
        password: passwords[spec.key],
      })
    }

    // 挂角色 / 行状态 / 授权版本
    for (const spec of accountSpecs) {
      await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [spec.userId])
      for (const roleId of spec.roleIds) {
        await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
          spec.userId,
          roleId,
        ])
      }
      await pg.query(
        `UPDATE sys_user
          SET role_mode = $2,
              current_role_id = $3,
              mfa_setup = $4,
              status = $5,
              dept_id = $6,
              updated_at = now()
        WHERE id = $1`,
        [spec.userId, spec.roleMode, spec.currentRoleId, spec.mfaSetup, spec.status, spec.deptId],
      )
      await bumpAuthzVersion(redis, identity, spec.userId)
    }

    // ── 4. 激活邮箱 OTP 设置，并用真实 OTP 链创建 app / admin-native 账号 ──────
    const emailSettingValue = JSON.stringify({
      authEnable: 1,
      sendEnable: 1,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 50,
      sendTtl: 600,
      newUserSignup: 1,
      adminSignup: 0,
      dailyLimit: 0,
    })
    await upsertSetting(
      SCENARIO_EMAIL_SETTING_KEY,
      SCENARIO_EMAIL_SETTING_NAME,
      'auth',
      emailSettingValue,
    )
    // 场景运行期邮箱设置快照：测试间重置时若原始基线无该行，恢复到这份启用配置
    const scenarioEmailSettingRow = await readSettingRow(SCENARIO_EMAIL_SETTING_KEY)
    if (scenarioEmailSettingRow === undefined) {
      throw new Error('[auth-scenario][seed] 场景邮箱设置写入后读取不到 app.auth.email 行')
    }

    const otpEmails: string[] = []

    /** 用真实 OTP 自动注册建 app 账号 → 提升到 admin realm + 指定角色（OTP-only 账号） */
    async function createOtpAdminAccount(input: {
      key: ScenarioAccountKey
      emailTag: string
      roleIds: string[]
      roleNames: string[]
      roleMode: RoleModeType
      currentRoleId: string | null
      mfaSetup: boolean
      deptId: string | null
    }): Promise<ScenarioAccount> {
      const email = `${SCENARIO_PREFIX}-${input.emailTag}-${suffix}@example.com`
      otpEmails.push(email)
      const bootstrap = await loginAppUserWithOtp({
        identity,
        redis,
        identifier: email,
        forwardedFor: nextForwardedFor(),
      })
      const userId = bootstrap.userId
      const userName = `${SCENARIO_PREFIX}-${input.key}-${suffix}`
      await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
      for (const roleId of input.roleIds) {
        await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
          userId,
          roleId,
        ])
      }
      await pg.query(
        `UPDATE sys_user
          SET user_name = $2, nick_name = $2, realm = 'admin', role_mode = $3,
              current_role_id = $4, mfa_setup = $5, status = true, dept_id = $6,
              updated_at = now()
        WHERE id = $1`,
        [userId, userName, input.roleMode, input.currentRoleId, input.mfaSetup, input.deptId],
      )
      await pg.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [userId])
      await bumpAuthzVersion(redis, identity, userId)
      return {
        key: input.key,
        userId,
        userName,
        password: '',
        email,
        realm: Realm.ADMIN,
        roleIds: input.roleIds,
        roleNames: input.roleNames,
        roleMode: input.roleMode,
        currentRoleId: input.currentRoleId,
        mfaSetup: input.mfaSetup,
        status: true,
        deptId: input.deptId,
      }
    }

    const appUserEmail = `${SCENARIO_PREFIX}-app-${suffix}@example.com`
    const appOtpAccount = await loginAppUserWithOtp({
      identity,
      redis,
      identifier: appUserEmail,
      forwardedFor: nextForwardedFor(),
    })
    const appUserId = appOtpAccount.userId
    const appUserName = `${SCENARIO_PREFIX}-appuser-${suffix}`
    await pg.query(
      `UPDATE sys_user
        SET user_name = $2, nick_name = $2, realm = 'app', role_mode = $3,
            current_role_id = $4, mfa_setup = false, status = true, updated_at = now()
      WHERE id = $1`,
      [appUserId, appUserName, RoleMode.SWITCH, appUserRoleId],
    )
    await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [appUserId])
    await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      appUserId,
      appUserRoleId,
    ])
    await bumpAuthzVersion(redis, identity, appUserId)

    const adminNativeEmail = `${SCENARIO_PREFIX}-adminnative-${suffix}@example.com`
    const adminNativeBootstrap = await loginAppUserWithOtp({
      identity,
      redis,
      identifier: adminNativeEmail,
      forwardedFor: nextForwardedFor(),
    })
    const adminNativeUserId = adminNativeBootstrap.userId
    const adminNativeUserName = `${SCENARIO_PREFIX}-adminnative-${suffix}`
    const totpSecret = generateSecret()
    await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [adminNativeUserId])
    await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      adminNativeUserId,
      adminRoleId,
    ])
    await pg.query(
      `UPDATE sys_user
        SET user_name = $2, nick_name = $2, realm = 'admin', role_mode = $3,
            current_role_id = $4, mfa_setup = true, status = true, updated_at = now()
      WHERE id = $1`,
      [adminNativeUserId, adminNativeUserName, RoleMode.COMBINE, adminRoleId],
    )
    await pg.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [adminNativeUserId])
    await pg.query(
      `INSERT INTO sys_user_mfa (user_id, type, device_id, name, totp_secret_ciphertext, status)
     VALUES ($1, 'totp', $2, $3, $4, true)`,
      [
        adminNativeUserId,
        adminNativeBootstrap.client.serverDeviceId,
        `${SCENARIO_PREFIX}-adminnative-mfa-${suffix}`,
        encryptMfaSecret(totpSecret),
      ],
    )
    await bumpAuthzVersion(redis, identity, adminNativeUserId)

    const otpAccounts = {
      visitorOnly: await createOtpAdminAccount({
        key: 'visitorOnly',
        emailTag: 'visitor',
        roleIds: [visitorRoleId],
        roleNames: [Role.VISITOR],
        roleMode: RoleMode.SWITCH,
        currentRoleId: visitorRoleId,
        mfaSetup: false,
        deptId: null,
      }),
      visitorBusiness: await createOtpAdminAccount({
        key: 'visitorBusiness',
        emailTag: 'vbiz',
        roleIds: [visitorRoleId, SCENARIO_IDS.roles.business],
        roleNames: [Role.VISITOR, `${SCENARIO_PREFIX}-business`],
        roleMode: RoleMode.COMBINE,
        currentRoleId: SCENARIO_IDS.roles.business,
        mfaSetup: true,
        deptId: null,
      }),
      multiCombine: await createOtpAdminAccount({
        key: 'multiCombine',
        emailTag: 'mcombine',
        roleIds: [SCENARIO_IDS.roles.delegated, SCENARIO_IDS.roles.business],
        roleNames: [`${SCENARIO_PREFIX}-delegated`, `${SCENARIO_PREFIX}-business`],
        roleMode: RoleMode.COMBINE,
        currentRoleId: SCENARIO_IDS.roles.delegated,
        mfaSetup: true,
        deptId: null,
      }),
      multiSwitch: await createOtpAdminAccount({
        key: 'multiSwitch',
        emailTag: 'mswitch',
        roleIds: [rootRoleId, visitorRoleId],
        roleNames: [Role.ROOT, Role.VISITOR],
        roleMode: RoleMode.SWITCH,
        currentRoleId: visitorRoleId,
        mfaSetup: true,
        deptId: null,
      }),
      disabledRoleUser: await createOtpAdminAccount({
        key: 'disabledRoleUser',
        emailTag: 'druser',
        roleIds: [SCENARIO_IDS.roles.business, SCENARIO_IDS.roles.disabled],
        roleNames: [`${SCENARIO_PREFIX}-business`, `${SCENARIO_PREFIX}-disabled-role`],
        roleMode: RoleMode.COMBINE,
        currentRoleId: SCENARIO_IDS.roles.business,
        mfaSetup: true,
        deptId: null,
      }),
      zeroPermission: await createOtpAdminAccount({
        key: 'zeroPermission',
        emailTag: 'zero',
        roleIds: [SCENARIO_IDS.roles.zeroPermission],
        roleNames: [`${SCENARIO_PREFIX}-zero`],
        roleMode: RoleMode.COMBINE,
        currentRoleId: SCENARIO_IDS.roles.zeroPermission,
        mfaSetup: true,
        deptId: null,
      }),
      scopeSwitch: await createOtpAdminAccount({
        key: 'scopeSwitch',
        emailTag: 'scope',
        roleIds: [
          SCENARIO_IDS.roles.scopeDept,
          SCENARIO_IDS.roles.scopeSelf,
          SCENARIO_IDS.roles.scopeCustom,
        ],
        roleNames: [
          `${SCENARIO_PREFIX}-scope-dept`,
          `${SCENARIO_PREFIX}-scope-self`,
          `${SCENARIO_PREFIX}-scope-custom`,
        ],
        roleMode: RoleMode.SWITCH,
        currentRoleId: SCENARIO_IDS.roles.scopeDept,
        mfaSetup: true,
        deptId: SCENARIO_IDS.depts.a,
      }),
      policyUser: await createOtpAdminAccount({
        key: 'policyUser',
        emailTag: 'policy',
        roleIds: [visitorRoleId],
        roleNames: [Role.VISITOR],
        roleMode: RoleMode.SWITCH,
        currentRoleId: visitorRoleId,
        mfaSetup: false,
        deptId: null,
      }),
    }

    // ── 5. 还原 seed admin 快照（测试期使用独立 root 账号）────────────────────
    await restoreSeedAdminSnapshot()
    seedAdminElevated = false

    // ── 6. 独立 root 账号登录（测试期所有 root 操作的通道）─────────────────────
    const rootClient = await createWebClient()
    await rootClient.loginWithOpaque({
      userName: userNameOfKey('root'),
      password: passwords.root,
    })
    await trustDeviceRow(pg, SCENARIO_IDS.users.root, rootClient.serverDeviceId)
    await rootClient.refresh()
    const rootDeviceId = rootClient.serverDeviceId
    activeRootClient = rootClient

    const accounts = Object.fromEntries(
      accountSpecs.map((spec) => [
        spec.key,
        {
          key: spec.key,
          userId: spec.userId,
          userName: userNameOfKey(spec.key),
          password: passwords[spec.key],
          realm: Realm.ADMIN,
          roleIds: spec.roleIds,
          roleNames: spec.roleNames,
          roleMode: spec.roleMode,
          currentRoleId: spec.currentRoleId,
          mfaSetup: spec.mfaSetup,
          status: spec.status,
          deptId: spec.deptId,
        } satisfies ScenarioAccount,
      ]),
    ) as Record<ScenarioAccountKey, ScenarioAccount>
    accounts.visitorOnly = otpAccounts.visitorOnly
    accounts.visitorBusiness = otpAccounts.visitorBusiness
    accounts.multiCombine = otpAccounts.multiCombine
    accounts.multiSwitch = otpAccounts.multiSwitch
    accounts.zeroPermission = otpAccounts.zeroPermission
    accounts.disabledRoleUser = otpAccounts.disabledRoleUser
    accounts.scopeSwitch = otpAccounts.scopeSwitch
    accounts.policyUser = otpAccounts.policyUser

    const targets = {
      targetA: {
        userId: SCENARIO_IDS.users.targetA,
        userName: userNameOf('targetA'),
        deptId: SCENARIO_IDS.depts.a,
      },
      targetA1: {
        userId: SCENARIO_IDS.users.targetA1,
        userName: userNameOf('targetA1'),
        deptId: SCENARIO_IDS.depts.a1,
      },
      targetB: {
        userId: SCENARIO_IDS.users.targetB,
        userName: userNameOf('targetB'),
        deptId: SCENARIO_IDS.depts.b,
      },
      targetNone: {
        userId: SCENARIO_IDS.users.targetNone,
        userName: userNameOf('targetNone'),
        deptId: null,
      },
    }

    // ── 7. 策略 API 包装（乐观锁安全，自动读取当前 version）────────────────────
    const readPolicy = async (
      realm: IWalnutAdminRealm,
      clientType: IWalnutAdminClientType,
    ): Promise<ScenarioPolicyView> => {
      const response = await rootClient.root('GET', `/system/auth/policy/${realm}/${clientType}`)
      return dataOf<ScenarioPolicyView>(response, `read policy ${realm}:${clientType}`)
    }

    const patchPolicy = async (
      realm: IWalnutAdminRealm,
      clientType: IWalnutAdminClientType,
      patch: Record<string, unknown>,
      patchOptions: { reason?: string; expectedVersion?: number } = {},
    ): Promise<ServerE2eHttpResponse> => {
      const current = await readPolicy(realm, clientType)
      return rootClient.root('PATCH', `/system/auth/policy/${realm}/${clientType}`, {
        ...patch,
        expectedVersion: patchOptions.expectedVersion ?? current.version,
        reason: patchOptions.reason ?? `server-e2e scenario patch ${realm}:${clientType}`,
      })
    }

    const setPolicyStatus = async (
      realm: IWalnutAdminRealm,
      clientType: IWalnutAdminClientType,
      status: boolean,
      statusOptions: { reason?: string; expectedVersion?: number } = {},
    ): Promise<ServerE2eHttpResponse> => {
      const current = await readPolicy(realm, clientType)
      return rootClient.root('PATCH', `/system/auth/policy/${realm}/${clientType}/status`, {
        status,
        expectedVersion: statusOptions.expectedVersion ?? current.version,
        reason: statusOptions.reason ?? `server-e2e scenario status ${realm}:${clientType}`,
      })
    }

    const resetPolicy = async (
      realm: IWalnutAdminRealm,
      clientType: IWalnutAdminClientType,
    ): Promise<void> => {
      const key = buildPolicyKey(realm, clientType)
      const base = baseline.policies[key]
      if (base === undefined) {
        return
      }
      // 已是基线行（列值全等）时跳过 API 写，afterEach 的恢复不产生无谓审计/版本噪声
      const rawRows = await pg.query<{
        allow_concurrent: boolean | null
        share_token: boolean | null
        max_sessions: number | null
        on_new_login: string | null
        replace_scope: string | null
        absolute_ttl_seconds: number | null
        require_device: boolean | null
        require_sign: boolean | null
        require_cap: boolean | null
        require_mfa: boolean | null
        status: boolean
      }>(
        `SELECT allow_concurrent, share_token, max_sessions, on_new_login, replace_scope,
              absolute_ttl_seconds, require_device, require_sign, require_cap, require_mfa, status
         FROM auth_client_policy
        WHERE realm = $1 AND client_type = $2`,
        [realm, clientType],
      )
      const raw = rawRows.rows[0]
      if (
        raw !== undefined &&
        raw.allow_concurrent === base.allowConcurrent &&
        raw.share_token === base.shareToken &&
        raw.max_sessions === base.maxSessions &&
        raw.on_new_login === base.onNewLogin &&
        raw.replace_scope === base.replaceScope &&
        raw.absolute_ttl_seconds === base.absoluteTtlSeconds &&
        raw.require_device === base.requireDevice &&
        raw.require_sign === base.requireSign &&
        raw.require_cap === base.requireCap &&
        raw.require_mfa === base.requireMfa &&
        raw.status === base.status
      ) {
        return
      }
      const current = await readPolicy(realm, clientType)
      const patch = {
        allowConcurrent: base.allowConcurrent,
        shareToken: base.shareToken,
        maxSessions: base.maxSessions,
        onNewLogin: base.onNewLogin,
        replaceScope: base.replaceScope,
        absoluteTtlSeconds: base.absoluteTtlSeconds,
        requireDevice: base.requireDevice,
        requireSign: base.requireSign,
        requireCap: base.requireCap,
        requireMfa: base.requireMfa,
      }
      const updatedResponse = await patchPolicy(realm, clientType, patch, {
        expectedVersion: current.version,
        reason: `restore policy baseline ${realm}:${clientType}`,
      })
      if (codeOf(updatedResponse) !== 20000) {
        throw new Error(
          `[auth-scenario] restore policy ${key} 失败：code=${codeOf(updatedResponse)}`,
        )
      }
      const updated = dataOf<ScenarioPolicyView>(updatedResponse, `restore policy ${key}`)
      if (updated.status !== base.status) {
        const statusResponse = await setPolicyStatus(realm, clientType, base.status, {
          expectedVersion: updated.version,
          reason: `restore policy status ${realm}:${clientType}`,
        })
        if (codeOf(statusResponse) !== 20000) {
          throw new Error(
            `[auth-scenario] restore policy status ${key} 失败：code=${codeOf(statusResponse)}`,
          )
        }
      }
    }

    const restorePolicies = async (): Promise<void> => {
      for (const base of Object.values(baseline.policies)) {
        await resetPolicy(base.realm, base.clientType)
      }
    }

    // 测试间重置（afterEach / try-finally）：功能角色回到原始基线（或删除场景行）；
    // 邮箱验证码优先回到原始基线，原始基线缺失时回到场景启用快照（保证后续 OTP 用例可用）
    const restoreSettings = async (): Promise<void> => {
      await restoreSettingTo(
        SCENARIO_FUNCTIONAL_ROLE_KEY,
        baseline.settings[SCENARIO_FUNCTIONAL_ROLE_KEY] ?? null,
      )
      await restoreSettingTo(
        SCENARIO_EMAIL_SETTING_KEY,
        baseline.settings[SCENARIO_EMAIL_SETTING_KEY] ?? scenarioEmailSettingRow,
      )
    }

    // 最终清理（cleanup）：回到 seed 之前的原始基线（原本缺失的行删除）
    const restoreOriginalSettings = async (): Promise<void> => {
      await restoreSettingTo(
        SCENARIO_FUNCTIONAL_ROLE_KEY,
        baseline.settings[SCENARIO_FUNCTIONAL_ROLE_KEY] ?? null,
      )
      await restoreSettingTo(
        SCENARIO_EMAIL_SETTING_KEY,
        baseline.settings[SCENARIO_EMAIL_SETTING_KEY] ?? null,
      )
    }

    let cleaned = false
    const cleanup = async (): Promise<void> => {
      if (cleaned) {
        return
      }
      cleaned = true
      const failures: string[] = []

      try {
        await restorePolicies()
      } catch (error) {
        failures.push(`还原策略失败：${error instanceof Error ? error.message : String(error)}`)
      }

      try {
        await restoreOriginalSettings()
      } catch (error) {
        failures.push(`还原设置失败：${error instanceof Error ? error.message : String(error)}`)
      }

      try {
        await cleanupScenarioDbRows()
      } catch (error) {
        failures.push(`清理矩阵数据失败：${error instanceof Error ? error.message : String(error)}`)
      }

      try {
        await clearOtpAbuseKeys(redis, identity)
        for (const identifier of [appUserEmail, adminNativeEmail, ...otpEmails]) {
          await redis.del(`${identity.cachePrefix}_AUTH:VERIFY_CODE:visitor:login:${identifier}`)
        }
      } catch (error) {
        failures.push(
          `清理 Redis OTP 键失败：${error instanceof Error ? error.message : String(error)}`,
        )
      }

      if (failures.length > 0) {
        throw new Error(`[auth-scenario] cleanup 失败：\n- ${failures.join('\n- ')}`)
      }
    }

    return {
      accounts,
      appUser: {
        userId: appUserId,
        userName: appUserName,
        email: appUserEmail,
        realm: Realm.APP,
        roleIds: [appUserRoleId],
        roleNames: ['app-user'],
        mfaSetup: false,
      },
      adminNative: {
        userId: adminNativeUserId,
        userName: adminNativeUserName,
        email: adminNativeEmail,
        realm: Realm.ADMIN,
        roleIds: [adminRoleId],
        roleNames: [Role.ADMIN],
        mfaSetup: true,
        totpSecret,
      },
      roles: {
        root: rootRoleId,
        developer: developerRoleId,
        admin: adminRoleId,
        visitor: visitorRoleId,
        delegated: SCENARIO_IDS.roles.delegated,
        business: SCENARIO_IDS.roles.business,
        zeroPermission: SCENARIO_IDS.roles.zeroPermission,
        disabled: SCENARIO_IDS.roles.disabled,
        scopeDept: SCENARIO_IDS.roles.scopeDept,
        scopeSelf: SCENARIO_IDS.roles.scopeSelf,
        scopeCustom: SCENARIO_IDS.roles.scopeCustom,
      },
      menus: SCENARIO_IDS.menus,
      depts: SCENARIO_IDS.depts,
      targets,
      baseline,
      rootClient,
      rootDeviceId,
      nextForwardedFor,
      trustDevice: trustDeviceRow.bind(null, pg),
      readPolicy,
      patchPolicy,
      setPolicyStatus,
      resetPolicy,
      restorePolicies,
      setFunctionalRoleScope,
      restoreSettings,
      cleanup,
    }
  } catch (error) {
    const rollbackFailures: string[] = []
    if (seedAdminElevated) {
      try {
        await restoreSeedAdminSnapshot()
      } catch (rollbackError) {
        rollbackFailures.push(
          `还原 seed admin 快照失败：${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`,
        )
      }
    }
    if (settingsMutated) {
      try {
        await restoreSettingsBaselineDirect()
      } catch (rollbackError) {
        rollbackFailures.push(
          `还原设置基线失败：${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`,
        )
      }
    }
    try {
      await cleanupScenarioDbRows()
    } catch (cleanupError) {
      rollbackFailures.push(
        `回滚清理场景数据失败：${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
      )
    }
    if (rollbackFailures.length > 0) {
      const original = error instanceof Error ? error.message : String(error)
      throw new Error(
        `[auth-scenario][seed] 初始化失败且回滚不完整：${original}\n- ${rollbackFailures.join('\n- ')}`,
        { cause: error },
      )
    }
    throw error
  }
}

import type { IWalnutAdminClientType, IWalnutAdminRealm, RoleModeType } from '@walnut/contract'
import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import type { ServerE2eHttpResponse } from './client'
import type { ServerE2EIdentity } from './const'
import { Buffer } from 'node:buffer'
import { createCipheriv, randomBytes } from 'node:crypto'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { AppPermissions, SystemPermissions } from '@walnut/contract'
import { AES_GCM_WIRE } from '@walnut/contract/crypto-wire'
import { ServerE2eApiClient } from './client'
import { readServerEnvFile, requireEnvValue } from './env'
import { resolveServerRoot } from './server-process'

/**
 * 真实认证/权限场景的稳定基线夹具（AU-04 / REV-ARCH-15 拆分）：
 * - 固定 ID / 账号键 / 权限点 / 菜单名与场景矩阵公共类型；
 * - 纯 helper（响应解包 / 策略键 / 授权版本 bump / 设备信任 / MFA 加密）；
 * - 原 `auth-scenario-seed.ts` 继续 re-export 这里的公共面，测试 import 路径不变。
 *
 * 关注点拆分：fixtures（本文件）· baseline/db 清理 · settings 恢复 · policy API 包装 ·
 * native 登录 · 账号矩阵 · 主编排（auth-scenario-seed.ts）。
 */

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

export const SCENARIO_PREFIX = 'se2e-scn'
export const SCENARIO_EMAIL_SETTING_KEY = 'app.auth.email'
export const SCENARIO_FUNCTIONAL_ROLE_KEY = 'app.functional.role'
export const SCENARIO_EMAIL_SETTING_NAME = '邮箱验证码 (scenario)'
/** 场景用到的两个设置键已迁移 Policy Center（权威值在 sys_policy_value） */
export const SCENARIO_POLICY_SETTING_KEYS = new Set([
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

export const SCENARIO_IDS = {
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
  client: import('./native-client').ServerE2eNativeClient
  session: import('./native-client').ServerE2eNativeSession
  payload: Record<string, unknown>
  identifier: string
}

export interface SeedAdminSnapshot {
  id: string
  roleMode: string
  currentRoleId: string | null
  mfaSetup: boolean
  roleIds: string[]
}

export function decodeAt(accessToken: string): Record<string, unknown> {
  return ServerE2eApiClient.decodeAccessToken(accessToken)
}

export function codeOf(response: { status: number; body: unknown }): number {
  const body = response.body as { code?: unknown } | null
  return typeof body?.code === 'number' ? body.code : response.status
}

export function dataOf<T>(response: ServerE2eHttpResponse, label: string): T {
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

export function userIdsOf(ids: readonly string[]): string[] {
  return [...ids]
}

export function buildPolicyKey(realm: string, clientType: string): string {
  return `${realm}:${clientType}`
}

export async function bumpAuthzVersion(
  redis: RedisClientType,
  identity: ServerE2EIdentity,
  userId: string,
): Promise<void> {
  const key = `${identity.cachePrefix}_${WalnutAdminConstAppCacheKeys.AUTH_USER_VERSION}:${userId}`
  await redis.incr(key)
}

export async function trustDeviceRow(pg: Client, userId: string, deviceId: string): Promise<void> {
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

export function encryptMfaSecret(secret: string): string {
  const envFile = readServerEnvFile(resolveServerRoot())
  const key = Buffer.from(requireEnvValue(envFile.values, 'MFA_ENCRYPTION_KEY'), 'base64')
  const iv = randomBytes(AES_GCM_WIRE.IV_LENGTH)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  const authTag = cipher.getAuthTag()

  return Buffer.concat([iv, ciphertext, authTag]).toString('base64')
}

/** 场景运行期激活的邮箱 OTP 设置（与旧内联值逐字段一致） */
export function buildScenarioEmailSettingValue(): string {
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
  })
}

export function buildPolicyBaselineMap(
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

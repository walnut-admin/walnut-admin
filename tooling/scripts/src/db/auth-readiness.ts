/**
 * `db:auth-readiness` —— 发布门禁：库里的登录凭证在本环境真的可用吗？
 *
 * v0.3.1 事故形态：部署成功 + 容器 healthy，但 `sys_user_identity` 0 行、root/developer 不存在 ⇒ 登录 40103
 * `credential-missing`。既有 `db:credential-check` 对 0 行直接成功，也不查账号 / 角色；本命令补上这些。
 * 只读检查：identity 非空、password 行可解且 valueHash 自洽、root/developer/admin 账号与生效角色、
 * root 的 email/phone login+security、env 指纹（不输出原值）；默认 fail-closed。
 * `--allow-bootstrap` 仅放行「identity 0 行且 root/developer 不存在」的干净新库首装态（不静默放过回归）。
 * 判据 / bootstrap 收尾 / 部署接线：deploy/README.md「登录可用性 readiness」；退出码 0 通过 / 1 违规 / 2 前置条件。
 */
import type { CredentialCheckRow, IdentityCryptoKeys } from './credential-check.ts'
import type { Queryable } from './login-identifier-migration.ts'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { Client } from 'pg'
import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { line, out } from '../lib/log.ts'
import { decryptIdentityValue, hashIdentityValue } from './admin-credential.ts'
import {
  analyzePasswordIdentity,
  formatCredentialCheckReport,
  hasCredentialProblem,
  readIdentityCryptoKeys,
} from './credential-check.ts'
import { loginChannelOfType, normalizeLoginIdentifier } from './login-identifier-migration.ts'
import { resolvePgTarget } from './pg-conn.ts'
import {
  SAFE_DEVELOPER_ROLE_ID,
  SAFE_DEVELOPER_USER_ID,
  SAFE_ROOT_ROLE_ID,
  SAFE_ROOT_USER_ID,
  SAFE_USER_IDS,
} from './safe-identities.ts'
import { parseEnvFile } from './seed.ts'

// ---------------------------------------------------------------------------
// 参数与环境
// ---------------------------------------------------------------------------

export interface AuthReadinessOptions {
  /** `--env-file`：相对路径按仓库根解（与 db:credential-check / db:seed:pg 同口径） */
  envFile: string
  /** `--pg-db`：覆盖 env 里的 DATABASE_PG_NAME */
  pgDbName?: string
  /** `--allow-bootstrap`：仅干净空库态（identity 0 行且 root/developer 不存在）允许降级为 warning */
  allowBootstrap: boolean
}

export function parseAuthReadinessArgs(argv: readonly string[]): AuthReadinessOptions {
  const opts: AuthReadinessOptions = { envFile: '', allowBootstrap: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = (): string => {
      const value = argv[++i]
      if (value === undefined) throw new PreconditionError(`${arg} 后面缺参数值`)
      return value
    }
    switch (arg) {
      case '--pg-db':
        opts.pgDbName = next()
        break
      case '--env-file':
        opts.envFile = next()
        break
      case '--allow-bootstrap':
        opts.allowBootstrap = true
        break
      default:
        throw new PreconditionError(
          `未知参数 ${arg}（支持 --pg-db / --env-file / --allow-bootstrap）`,
        )
    }
  }
  return opts
}

/** 只用于「同一份密钥」比对的指纹：sha256 前 10 位 + 长度；原值绝不进输出 / 报错 / 日志 */
export interface SecretFingerprint {
  name: string
  length: number
  sha256Prefix: string
}

export function fingerprintSecret(name: string, value: string): SecretFingerprint {
  return {
    name,
    length: value.length,
    sha256Prefix: createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 10),
  }
}

/** 指纹输出顺序固定（便于与事故报告 / 另一台机器逐行对比） */
const FINGERPRINTED_ENV_KEYS = [
  'AUTH_OPAQUE_SECRET',
  'USER_ID_ENCRYPTION_KEY',
  'USER_ID_HASH_SALT',
] as const

export function formatSecretFingerprint(fingerprint: SecretFingerprint): string {
  return `  ${fingerprint.name.padEnd(22)} len=${String(fingerprint.length).padEnd(4)} sha256[:10]=${fingerprint.sha256Prefix}`
}

export interface AuthReadinessEnv {
  keys: IdentityCryptoKeys
  /** OPAQUE serverSetup（`AUTH_OPAQUE_SECRET`）：**只**给 `db:bootstrap-auth` 建/验口令用，任何输出都不打印 */
  opaqueSecret: string
  fingerprints: SecretFingerprint[]
}

/**
 * 读本环境的三个登录根密钥（`USER_ID_ENCRYPTION_KEY` / `USER_ID_HASH_SALT` 复用
 * `readIdentityCryptoKeys` 的校验；`AUTH_OPAQUE_SECRET` 只验存在 + 出指纹）。
 */
export function readAuthReadinessEnv(envFile: string): AuthReadinessEnv {
  const keys = readIdentityCryptoKeys(envFile)
  const env = parseEnvFile(readFileSync(envFile, 'utf8'))
  const opaqueSecret = env.AUTH_OPAQUE_SECRET
  if (opaqueSecret === undefined || opaqueSecret === '') {
    throw new PreconditionError(
      `env 里缺 AUTH_OPAQUE_SECRET（${envFile}）—— 口令登录绑定该密钥，必须与后端实际使用的那份同源`,
    )
  }
  const values: Record<(typeof FINGERPRINTED_ENV_KEYS)[number], string> = {
    AUTH_OPAQUE_SECRET: opaqueSecret,
    USER_ID_ENCRYPTION_KEY: keys.encryptionKey,
    USER_ID_HASH_SALT: keys.hashSalt,
  }
  return {
    keys,
    opaqueSecret,
    fingerprints: FINGERPRINTED_ENV_KEYS.map((name) => fingerprintSecret(name, values[name])),
  }
}

// ---------------------------------------------------------------------------
// 快照（只读查询的结果；判定全是纯函数）
// ---------------------------------------------------------------------------

export interface AuthReadinessUserRow {
  id: string
  userName: string | null
  status: boolean
  roleMode: string
  currentRoleId: string | null
}

export interface AuthReadinessRoleRow {
  id: string
  roleName: string | null
  status: boolean
  isSuper: boolean
  isReadOnly: boolean
  requireMfa: boolean
  isProtected: boolean
}

export interface AuthReadinessUserRoleRow {
  userId: string
  roleId: string
}

export interface AuthReadinessIdentityRow {
  id: string
  userId: string
  userName: string | null
  type: string
  purpose: string
  value: string | null
  valueHash: string | null
  verified: boolean
  status: boolean
  metadata: Record<string, unknown> | null
}

export interface AuthReadinessSnapshot {
  users: AuthReadinessUserRow[]
  roles: AuthReadinessRoleRow[]
  userRoles: AuthReadinessUserRoleRow[]
  identities: AuthReadinessIdentityRow[]
  /** `app.functional.role`（Policy Center `sys_policy_value`）读取结果：决定 effectiveRoleMode */
  policy: AuthReadinessPolicySnapshot
}

export interface AuthReadinessPolicySnapshot {
  /** sys_policy_value 是否读取成功；false ⇒ 按服务端缓存 fail-closed 口径回退 GLOBAL SWITCHABLE */
  ok: boolean
  /** 读取失败原因（不含敏感值） */
  error?: string
  /** `policy_key='app.functional.role'` 的 value；undefined = 无行（走 descriptor 默认 GLOBAL COMBINABLE） */
  functionalRoleValue?: unknown
}

function textOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value)
}

function objectOrNull(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** 读全量登录相关表（行数都是「系统账号」量级；只读，不写库） */
export async function readAuthReadinessSnapshot(client: Queryable): Promise<AuthReadinessSnapshot> {
  const userResult = await client.query(
    `SELECT id::text AS id, user_name, status, role_mode, current_role_id::text AS current_role_id
     FROM sys_user
     ORDER BY user_name NULLS LAST, id`,
  )
  const roleResult = await client.query(
    `SELECT id::text AS id, role_name, status, is_super, is_read_only, require_mfa, is_protected
     FROM sys_role
     ORDER BY role_name NULLS LAST, id`,
  )
  const userRoleResult = await client.query(
    `SELECT user_id::text AS user_id, role_id::text AS role_id
     FROM sys_user_role
     ORDER BY user_id, role_id`,
  )
  const identityResult = await client.query(
    `SELECT i.id::text AS id, i.user_id::text AS user_id, u.user_name,
            i.type, i.purpose, i.value, i.value_hash, i.verified, i.status, i.metadata
     FROM sys_user_identity i
     LEFT JOIN sys_user u ON u.id = i.user_id
     ORDER BY u.user_name NULLS LAST, i.user_id, i.type, i.purpose, i.id`,
  )

  // Policy Center 的权威表。**读失败不抛**：服务端 app settings 缓存 read 失败会 fail-closed 回退
  // GLOBAL SWITCHABLE（见 appSettings.cache 的 defaultFunctionalRole），这里同样记下来交给判定层。
  let policy: AuthReadinessPolicySnapshot
  try {
    const policyResult = await client.query(
      `SELECT value FROM sys_policy_value WHERE policy_key = 'app.functional.role' LIMIT 1`,
    )
    policy = { ok: true, functionalRoleValue: policyResult.rows[0]?.value }
  } catch (error) {
    policy = { ok: false, error: describeError(error).slice(0, 200) }
  }

  return {
    users: userResult.rows.map((row) => ({
      id: String(row.id),
      userName: textOrNull(row.user_name),
      status: row.status === true,
      roleMode: String(row.role_mode ?? ''),
      currentRoleId: textOrNull(row.current_role_id),
    })),
    roles: roleResult.rows.map((row) => ({
      id: String(row.id),
      roleName: textOrNull(row.role_name),
      status: row.status === true,
      isSuper: row.is_super === true,
      isReadOnly: row.is_read_only === true,
      requireMfa: row.require_mfa === true,
      isProtected: row.is_protected === true,
    })),
    userRoles: userRoleResult.rows.map((row) => ({
      userId: String(row.user_id),
      roleId: String(row.role_id),
    })),
    identities: identityResult.rows.map((row) => ({
      id: String(row.id),
      userId: String(row.user_id),
      userName: textOrNull(row.user_name),
      type: String(row.type),
      purpose: String(row.purpose),
      value: textOrNull(row.value),
      valueHash: textOrNull(row.value_hash),
      verified: row.verified === true,
      status: row.status === true,
      metadata: objectOrNull(row.metadata),
    })),
    policy,
  }
}

// ---------------------------------------------------------------------------
// 判据（纯函数）
// ---------------------------------------------------------------------------

export interface RequiredAccountSpec {
  userName: string
  roleName: string
  /** root / developer 的内置 safe user id；admin 是 seed 账号，无 safe id 约束 */
  safeUserId?: string
  /** root / developer 的内置 safe role id；admin 按全局 role_name 定位 */
  safeRoleId?: string
  /** 种子控制的不可编辑角色属性（可编辑的 requireMfa 不在此校验） */
  expectedRoleFlags?: Partial<Pick<AuthReadinessRoleRow, 'isSuper' | 'isReadOnly' | 'isProtected'>>
  /** root 额外要求 email/phone 的 login + security 四条联系身份 */
  requiresContactIdentities: boolean
}

/**
 * 必需账号：root / developer（内置 safe 账号）+ admin（seed 管理员）。
 * 「role correct」不是只看 junction 有行：还要按服务端 `resolveWalnutEffectiveRoles` 的口径
 * 算出**登录后实际生效的角色**（switchable 取 currentRole → 失效回退首角色；combinable 取全部）。
 */
export const REQUIRED_ACCOUNTS: readonly RequiredAccountSpec[] = [
  {
    userName: 'root',
    roleName: 'root',
    safeUserId: SAFE_ROOT_USER_ID,
    safeRoleId: SAFE_ROOT_ROLE_ID,
    expectedRoleFlags: { isSuper: true, isReadOnly: false, isProtected: true },
    requiresContactIdentities: true,
  },
  {
    userName: 'developer',
    roleName: 'developer',
    safeUserId: SAFE_DEVELOPER_USER_ID,
    safeRoleId: SAFE_DEVELOPER_ROLE_ID,
    expectedRoleFlags: { isSuper: false, isReadOnly: false, isProtected: true },
    requiresContactIdentities: false,
  },
  { userName: 'admin', roleName: 'admin', requiresContactIdentities: false },
]

export const ROOT_CONTACT_SLOTS = [
  { type: 'emailAddress', purpose: 'login', label: 'email login' },
  { type: 'emailAddress', purpose: 'security', label: 'email security' },
  { type: 'phoneNumber', purpose: 'login', label: 'phone login' },
  { type: 'phoneNumber', purpose: 'security', label: 'phone security' },
] as const

// ---------------------------------------------------------------------------
// 生效角色策略：复现服务端 effectiveRoleMode 解析链（不以 sys_user.role_mode 当「实际生效」）
// ---------------------------------------------------------------------------

export type EffectiveRoleMode = 'combinable' | 'switchable'

/**
 * `app.functional.role` 的解析结果。与 server 同源（`policy-center.registry.ts`）：
 * - `sys_policy_value` 有合法行 → scope=global 用 `globalValue`，scope=scope（local）才用用户行；
 * - 无行 → descriptor 默认 **GLOBAL COMBINABLE**；
 * - 读取失败 / 行值非法 → 服务端 app settings 缓存 fail-closed 回落 **GLOBAL SWITCHABLE**。
 */
export interface FunctionalRolePolicy {
  scope: 'global' | 'scope'
  globalValue: EffectiveRoleMode
  localKey: string
  source: 'policy-center' | 'default' | 'fail-closed'
  note: string
}

const DEFAULT_FUNCTIONAL_ROLE = {
  scope: 'global',
  globalValue: 'combinable',
  localKey: 'roleMode',
} as const

const FAIL_CLOSED_FUNCTIONAL_ROLE = {
  scope: 'global',
  globalValue: 'switchable',
  localKey: 'roleMode',
} as const

export function resolveFunctionalRolePolicy(
  policy: AuthReadinessPolicySnapshot | undefined,
): FunctionalRolePolicy {
  const fallback = (reason: string): FunctionalRolePolicy => ({
    ...FAIL_CLOSED_FUNCTIONAL_ROLE,
    source: 'fail-closed',
    note: `app.functional.role 解析失败（${reason}）→ 按 fail-closed 回退 GLOBAL SWITCHABLE`,
  })

  if (policy === undefined) {
    return {
      ...DEFAULT_FUNCTIONAL_ROLE,
      source: 'default',
      note: '未提供 policy 快照 → 按 descriptor 默认 GLOBAL COMBINABLE',
    }
  }
  if (!policy.ok) return fallback(`读取 sys_policy_value 失败：${policy.error ?? '未知错误'}`)
  if (policy.functionalRoleValue === undefined || policy.functionalRoleValue === null) {
    return {
      ...DEFAULT_FUNCTIONAL_ROLE,
      source: 'default',
      note: 'sys_policy_value 无 app.functional.role 行 → descriptor 默认 GLOBAL COMBINABLE',
    }
  }

  const raw = policy.functionalRoleValue
  if (typeof raw !== 'object' || Array.isArray(raw)) return fallback('value 不是对象')
  const record = raw as Record<string, unknown>

  if (record.scope !== 'global' && record.scope !== 'scope') {
    return fallback('scope 不是 global/scope')
  }
  if (record.globalValue !== 'combinable' && record.globalValue !== 'switchable') {
    return fallback('globalValue 不是 combinable/switchable')
  }
  // 与 descriptor schema 的 required / pattern 对齐（缺 defaultRole 的 policy 行服务端也判非法）
  if (typeof record.defaultRole !== 'string' || !/^[0-9a-f-]{36}$/i.test(record.defaultRole)) {
    return fallback('defaultRole 缺失或格式非法')
  }
  if (
    record.localKey !== undefined &&
    (typeof record.localKey !== 'string' || record.localKey.trim() === '')
  ) {
    return fallback('localKey 非法')
  }
  const localKey = typeof record.localKey === 'string' ? record.localKey : 'roleMode'

  return {
    scope: record.scope,
    globalValue: record.globalValue,
    localKey,
    source: 'policy-center',
    note:
      `sys_policy_value app.functional.role：scope=${record.scope} / globalValue=${record.globalValue}` +
      `${record.scope === 'scope' ? ` / localKey=${localKey}` : ''}`,
  }
}

export interface EffectiveRoleModeResolution {
  mode: EffectiveRoleMode
  source: 'global' | 'local' | 'fallback'
  note: string
}

/**
 * 单个用户的 effectiveRoleMode（对应 server `resolveEffectiveRoleMode` + `SharedScopeResolver`）：
 * - scope=global → `globalValue`（默认 combinable，此时**不看**用户行 role_mode/current_role）；
 * - scope=scope（local）→ 用户行 `roleMode`（服务端 target 就是该实体，默认 localKey=roleMode）；
 * - localKey 非默认 / role_mode 非法 → readiness 只认 roleMode，按 fail-closed SWITCHABLE 判。
 */
export function resolveEffectiveRoleModeForUser(
  policy: FunctionalRolePolicy,
  user: Pick<AuthReadinessUserRow, 'roleMode'>,
): EffectiveRoleModeResolution {
  if (policy.scope === 'global') {
    return {
      mode: policy.globalValue,
      source: 'global',
      note: `GLOBAL ${policy.globalValue} / source=${policy.source}`,
    }
  }
  if (policy.localKey !== 'roleMode') {
    return {
      mode: 'switchable',
      source: 'fallback',
      note: `LOCAL localKey=${policy.localKey} 非 readiness 识别的 roleMode → 按 fail-closed SWITCHABLE 判`,
    }
  }
  if (user.roleMode === 'combinable' || user.roleMode === 'switchable') {
    return {
      mode: user.roleMode,
      source: 'local',
      note: `LOCAL → sys_user.role_mode=${user.roleMode}`,
    }
  }
  return {
    mode: 'switchable',
    source: 'fallback',
    note: `LOCAL 但 sys_user.role_mode=${user.roleMode === '' ? '未设置' : user.roleMode} 非法 → 按 fail-closed SWITCHABLE 判`,
  }
}

export type AuthReadinessSeverity = 'ok' | 'warn' | 'fail'

export interface AuthReadinessFinding {
  id: string
  title: string
  severity: AuthReadinessSeverity
  detail: string
  suggestion: string | null
  /** 干净空库首装态下可降级为 warning（只有「缺 credentials」类判据为 true；回归类一律 false） */
  bootstrapDowngradable: boolean
}

export type AuthReadinessVerdict = 'ok' | 'bootstrap-required' | 'bootstrap-allowed' | 'failed'

export interface AuthReadinessCounts {
  users: number
  identities: number
  passwordIdentities: number
  passwordLoginIdentities: number
  emailIdentities: number
  phoneIdentities: number
}

export interface AuthReadinessEvaluation {
  verdict: AuthReadinessVerdict
  /** 干净首装态：identity 0 行，且 root / developer 都不存在 */
  bootstrapState: boolean
  findings: AuthReadinessFinding[]
  counts: AuthReadinessCounts
  passwordRows: CredentialCheckRow[]
  /** 本次判定采用的 effectiveRoleMode 策略（来自 sys_policy_value / descriptor 默认 / fail-closed 回退） */
  functionalRolePolicy: FunctionalRolePolicy
  /** 非内置账号的 root/developer 绑定（demo.* 按 Demo 数据平面设计排除，另计数） */
  unsafeSafeRoleBindings: { userId: string; userName: string | null; roleName: string }[]
  demoSafeRoleBindings: { userId: string; userName: string | null; roleName: string }[]
}

interface DraftFinding {
  id: string
  title: string
  severity: AuthReadinessSeverity
  detail: string
  suggestion: string | null
  bootstrapDowngradable: boolean
}

function finding(
  id: string,
  title: string,
  severity: AuthReadinessSeverity,
  detail: string,
  options: { suggestion?: string; bootstrapDowngradable?: boolean } = {},
): DraftFinding {
  return {
    id,
    title,
    severity,
    detail,
    suggestion: options.suggestion ?? null,
    bootstrapDowngradable: options.bootstrapDowngradable ?? false,
  }
}

const BOOTSTRAP_AUTH_HINT =
  '在部署环境运行 `db:bootstrap-auth`（随 seed-tooling 下发；容器内命令见 deploy/README.md「新库首装凭证 bootstrap」）：幂等补齐 root/developer/admin + 角色绑定 + root 联系身份 + 口令'

const PASSWORD_REWRITE_HINT =
  '用**当前 env** 重写该账号口令：生产容器内 `node /app/seed-tooling/bin/db-bootstrap-auth.ts --env-file /app/env-local/.env.production --payload-stdin`（见 deploy/README.md），或本机 `pnpm walnut db:bootstrap-auth` / `pnpm walnut db:seed:pg --admin <账号> --password <新口令>`'

function normalizeUuid(value: string): string {
  return value.replaceAll('-', '').toLowerCase()
}

function ownedBindings(
  snapshot: AuthReadinessSnapshot,
  userId: string,
): { boundRoleIds: string[]; enabledRoles: AuthReadinessRoleRow[] } {
  const rolesById = new Map(snapshot.roles.map((role) => [role.id, role]))
  const boundRoleIds = snapshot.userRoles
    .filter((binding) => binding.userId === userId)
    .map((binding) => binding.roleId)
    .sort()
  const enabledRoles: AuthReadinessRoleRow[] = []
  for (const roleId of boundRoleIds) {
    const role = rolesById.get(roleId)
    if (role === undefined) continue
    if (role.status !== true) continue
    enabledRoles.push(role)
  }
  return { boundRoleIds, enabledRoles }
}

interface AccountProblem {
  detail: string
  suggestion: string
}

function evaluateAccount(
  spec: RequiredAccountSpec,
  snapshot: AuthReadinessSnapshot,
  policy: FunctionalRolePolicy,
): DraftFinding {
  const id = `account:${spec.userName}`
  const title = `${spec.userName} 账号与角色`
  const matches = snapshot.users.filter((user) => user.userName === spec.userName)

  if (matches.length === 0) {
    return finding(id, title, 'fail', `sys_user 里没有 user_name='${spec.userName}' 的账号`, {
      suggestion: BOOTSTRAP_AUTH_HINT,
      bootstrapDowngradable: true,
    })
  }
  if (matches.length > 1) {
    return finding(id, title, 'fail', `sys_user 里有 ${matches.length} 行同名账号（应唯一）`, {
      suggestion: '人工清理重复账号后重跑 readiness',
    })
  }

  const user = matches[0]!
  const problems: AccountProblem[] = []
  const add = (detail: string, suggestion: string): void => {
    problems.push({ detail, suggestion })
  }

  if (spec.safeUserId !== undefined && normalizeUuid(user.id) !== normalizeUuid(spec.safeUserId)) {
    add(
      `userId=${user.id} 不是内置 safe user id（应为 ${spec.safeUserId}；删除保护 / junction 审计只认内置 id）`,
      '该同名账号的 id 不是内置 safe id：需人工处理（内置值见 apps/server/libs/const/src/role/index.ts；db:bootstrap-auth 不会替同名不同 id 的账号改 id）',
    )
  }
  if (user.status !== true) {
    add(
      '账号 status=false（已停用，无法登录）',
      `把 sys_user.status 置 true（user_name='${spec.userName}'）后重跑 readiness`,
    )
  }
  if (user.roleMode !== 'switchable' && user.roleMode !== 'combinable') {
    add(
      `sys_user.role_mode=${user.roleMode === '' ? '未设置' : user.roleMode}（应为 switchable / combinable）`,
      '修正 sys_user.role_mode（或重跑 db:bootstrap-auth 归一）',
    )
  }

  const matchingRoles = snapshot.roles.filter((role) => role.roleName === spec.roleName)
  const expectedRole = matchingRoles[0]
  if (expectedRole === undefined) {
    add(
      `内置角色 ${spec.roleName} 不存在于 sys_role`,
      '内置角色由 seed 负责：确认 db:seed:pg 成功；或运行 db:bootstrap-auth 补齐 root/developer/admin 角色',
    )
  } else {
    if (matchingRoles.length > 1) {
      add(
        `sys_role 有 ${matchingRoles.length} 行 ${spec.roleName}（应全局唯一）`,
        '人工清理重复角色后重跑 readiness',
      )
    }
    if (
      spec.safeRoleId !== undefined &&
      normalizeUuid(expectedRole.id) !== normalizeUuid(spec.safeRoleId)
    ) {
      add(
        `角色 ${spec.roleName} 的 id=${expectedRole.id} 不是内置 safe role id（应为 ${spec.safeRoleId}）`,
        'root/developer 必须是内置 safe role id（见 apps/server/libs/const/src/role/index.ts）；不要改内置 safe role id',
      )
    }
    if (expectedRole.status !== true) {
      add(
        `角色 ${spec.roleName} status=false（已停用）`,
        '启用 sys_role.status=true（db:bootstrap-auth 会把三个内置角色恢复启用）',
      )
    }
    if (spec.expectedRoleFlags !== undefined) {
      const flagProblems: string[] = []
      if (
        spec.expectedRoleFlags.isSuper !== undefined &&
        expectedRole.isSuper !== spec.expectedRoleFlags.isSuper
      )
        flagProblems.push(
          `is_super=${String(expectedRole.isSuper)}（应为 ${String(spec.expectedRoleFlags.isSuper)}）`,
        )
      if (
        spec.expectedRoleFlags.isReadOnly !== undefined &&
        expectedRole.isReadOnly !== spec.expectedRoleFlags.isReadOnly
      )
        flagProblems.push(
          `is_read_only=${String(expectedRole.isReadOnly)}（应为 ${String(spec.expectedRoleFlags.isReadOnly)}）`,
        )
      if (
        spec.expectedRoleFlags.isProtected !== undefined &&
        expectedRole.isProtected !== spec.expectedRoleFlags.isProtected
      )
        flagProblems.push(
          `is_protected=${String(expectedRole.isProtected)}（应为 ${String(spec.expectedRoleFlags.isProtected)}）`,
        )
      if (flagProblems.length > 0) {
        add(
          `内置角色 ${spec.roleName} 的属性不符合种子口径：${flagProblems.join('、')}`,
          `重播 db:seed:pg 或运行 db:bootstrap-auth 恢复内置角色属性（${spec.roleName}）`,
        )
      }
    }
  }

  const { enabledRoles } = ownedBindings(snapshot, user.id)
  const enabledNames = enabledRoles.map((role) => role.roleName ?? '(未命名)').join(', ') || '无'
  const modeResolution = resolveEffectiveRoleModeForUser(policy, user)

  if (expectedRole !== undefined) {
    const expectedBound = enabledRoles.some((role) => role.id === expectedRole.id)
    if (!expectedBound) {
      add(
        `未绑定启用中的 ${spec.roleName} 角色（当前启用绑定：${enabledNames}）`,
        '补 sys_user_role 绑定（db:bootstrap-auth 会补 root/developer/admin → 对应角色）',
      )
    } else if (modeResolution.mode === 'switchable') {
      const current =
        enabledRoles.find((role) => role.id === user.currentRoleId) ?? enabledRoles[0] ?? null
      if (current?.id !== expectedRole.id) {
        add(
          `effectiveRoleMode=switchable（${modeResolution.note}）下实际生效角色是 ${current?.roleName ?? '无'}（current_role_id=${user.currentRoleId ?? 'NULL'}）—— 登录后拿不到 ${spec.roleName}`,
          `检查 app.functional.role（Policy Center）：GLOBAL SWITCHABLE / LOCAL+switchable 时需把 current_role_id 指到 ${spec.roleName} 角色（db:bootstrap-auth 会归一），否则改回 GLOBAL COMBINABLE`,
        )
      }
    }
    // combinable 下所有启用绑定角色都生效；expectedBound 已保证期望角色在其中（不要求 current_role=它）
  }

  const passwordLoginRows = snapshot.identities.filter(
    (identity) =>
      identity.userId === user.id && identity.type === 'password' && identity.purpose === 'login',
  )
  if (passwordLoginRows.length === 0) {
    add(
      '缺 password / login 身份行',
      '运行 db:bootstrap-auth 补齐三个账号的 OPAQUE 口令（见 deploy/README.md）；或本机 `pnpm walnut db:seed:pg --admin <账号> --password <新口令>`',
    )
  } else if (
    !passwordLoginRows.some((identity) => identity.verified === true && identity.status === true)
  ) {
    add(
      'password / login 行没有 verified=true 且 status=true 的（登录会 40103）',
      PASSWORD_REWRITE_HINT,
    )
  }

  if (problems.length > 0) {
    const suggestions = [...new Set(problems.map((problem) => problem.suggestion))]
    return finding(id, title, 'fail', problems.map((problem) => problem.detail).join('；'), {
      suggestion: suggestions.join('；'),
      bootstrapDowngradable: passwordLoginRows.length === 0 && problems.length === 1,
    })
  }

  return finding(
    id,
    title,
    'ok',
    `${spec.safeUserId === undefined ? 'seed 管理员账号' : '内置 safe user id'}，启用；` +
      `effectiveRoleMode=${modeResolution.mode}（${modeResolution.note}）→ ${spec.roleName} 生效；password login 行 verified/status=true`,
  )
}

function evaluateRootContact(
  snapshot: AuthReadinessSnapshot,
  keys: IdentityCryptoKeys,
): DraftFinding {
  const id = 'root:contact'
  const title = 'root 联系身份（email/phone × login/security）'
  const root = snapshot.users.find((user) => user.userName === 'root')
  const missing: string[] = []
  const invalid: string[] = []
  const hashDrift: string[] = []

  for (const slot of ROOT_CONTACT_SLOTS) {
    if (root === undefined) {
      missing.push(slot.label)
      continue
    }
    const matches = snapshot.identities.filter(
      (identity) =>
        identity.userId === root.id &&
        identity.type === slot.type &&
        identity.purpose === slot.purpose,
    )
    if (matches.length === 0) {
      missing.push(slot.label)
      continue
    }
    if (matches.length > 1) {
      invalid.push(`${slot.label} 有 ${matches.length} 行（应唯一）`)
      continue
    }

    const row = matches[0]!
    const reasons: string[] = []
    if (row.verified !== true) reasons.push('verified=false')
    if (row.status !== true) reasons.push('status=false')
    if (row.value === null || row.value.trim() === '') {
      reasons.push('value 为空')
    } else {
      try {
        const plain = decryptIdentityValue(row.value, keys.encryptionKey)
        const channel = loginChannelOfType(slot.type)
        const normalized = channel === null ? null : normalizeLoginIdentifier(channel, plain)
        if (normalized === null || !normalized.ok) {
          reasons.push('解密值不是合法的邮箱/手机号（登录规范化会拒绝）')
        } else {
          // 登录按 canonical → legacy 查找：legacy 行（明文 hash / 旧盐）仍可被解密回退命中，
          // 所以 valueHash 不自洽只降级为 warning（提示跑 db:audit:login-identifiers 归一），
          // 不当作「登录不可用」。加密失败 / 值不合法 / verified=false 才是硬失败。
          const rawHash = hashIdentityValue(plain, keys.hashSalt)
          const canonicalHash = hashIdentityValue(normalized.value, keys.hashSalt)
          if (
            row.valueHash === null ||
            (row.valueHash !== rawHash && row.valueHash !== canonicalHash)
          ) {
            hashDrift.push(slot.label)
          }
        }
      } catch {
        reasons.push('AES-GCM 解密失败（USER_ID_ENCRYPTION_KEY 与写入时不一致？）')
      }
    }
    if (reasons.length > 0) invalid.push(`${slot.label}（${reasons.join(' / ')}）`)
  }

  if (invalid.length > 0) {
    return finding(
      id,
      title,
      'fail',
      `不可用：${invalid.join('；')}${missing.length > 0 ? `；缺失：${missing.join('、')}` : ''}`,
      {
        suggestion: `用当前 env 补齐 root 的 email/phone × login/security 四条 verified/status=true 身份行`,
      },
    )
  }
  if (missing.length > 0) {
    return finding(
      id,
      title,
      'fail',
      `缺失：${missing.join('、')}（需 email/phone × login/security 四行齐，且 verified/status=true）`,
      {
        suggestion: `按 deploy/README.md「新库首装凭证 bootstrap」补 root 的 email/phone login+security 身份`,
        bootstrapDowngradable: true,
      },
    )
  }
  if (hashDrift.length > 0) {
    return finding(
      id,
      title,
      'warn',
      `四条齐全（email/phone × login/security），verified=true、status=true 且可被当前 USER_ID_ENCRYPTION_KEY 解密；` +
        `但 ${hashDrift.join('、')} 的 valueHash 与当前 USER_ID_HASH_SALT 不一致（旧盐 / legacy 行）—— ` +
        'email/phone 登录可经 legacy 解密回退，不阻断，但建议归一到当前盐',
      {
        suggestion:
          '先只读审计 `pnpm walnut db:audit:login-identifiers --pg-db <目标库>`，确认后 `pnpm walnut db:migrate:login-identifiers --pg-db <目标库> --apply --yes`',
      },
    )
  }
  return finding(
    id,
    title,
    'ok',
    '四条齐全（email/phone × login/security），verified=true、status=true，可解密且 valueHash 一致',
  )
}

/**
 * 判定入口（纯函数：快照 + 两把身份密钥 + 是否允许 bootstrap 放行 → 结论）。
 *
 * 只有「干净空库首装态」且全部失败判据都是 `bootstrapDowngradable` 时，才可能被
 * `--allow-bootstrap` 放行；其余任何失败都不会因开关而变绿。
 */
export function evaluateAuthReadiness(
  snapshot: AuthReadinessSnapshot,
  keys: IdentityCryptoKeys,
  options: { allowBootstrap: boolean } = { allowBootstrap: false },
): AuthReadinessEvaluation {
  const counts: AuthReadinessCounts = {
    users: snapshot.users.length,
    identities: snapshot.identities.length,
    passwordIdentities: snapshot.identities.filter((identity) => identity.type === 'password')
      .length,
    passwordLoginIdentities: snapshot.identities.filter(
      (identity) => identity.type === 'password' && identity.purpose === 'login',
    ).length,
    emailIdentities: snapshot.identities.filter((identity) => identity.type === 'emailAddress')
      .length,
    phoneIdentities: snapshot.identities.filter((identity) => identity.type === 'phoneNumber')
      .length,
  }
  const hasUser = (userName: string): boolean =>
    snapshot.users.some((user) => user.userName === userName)
  const bootstrapState = counts.identities === 0 && !hasUser('root') && !hasUser('developer')
  const functionalRolePolicy = resolveFunctionalRolePolicy(snapshot.policy)

  const findings: DraftFinding[] = []

  // 1) sys_user_identity 非空
  if (counts.identities === 0) {
    findings.push(
      finding(
        'identity:non-empty',
        'sys_user_identity 非空',
        'fail',
        '0 行 —— 库里没有任何身份（口令 / 邮箱 / 手机全缺），登录必然 40103 credential-missing（2026-12-20 事故形态）',
        {
          suggestion:
            '新库首装窗口需手工触发 Deploy 并勾选 allow_auth_bootstrap=true；部署成功后按 deploy/README.md「新库首装凭证 bootstrap」运行 db:bootstrap-auth 收尾',
          bootstrapDowngradable: true,
        },
      ),
    )
  } else {
    const otherTypes =
      counts.identities -
      counts.emailIdentities -
      counts.phoneIdentities -
      counts.passwordIdentities
    findings.push(
      finding(
        'identity:non-empty',
        'sys_user_identity 非空',
        'ok',
        `${counts.identities} 行（password ${counts.passwordIdentities} / email ${counts.emailIdentities} / phone ${counts.phoneIdentities} / 其他 ${otherTypes}）`,
      ),
    )
  }

  // 2) 所有 password 行：复用 db:credential-check 的判定
  const passwordRows: CredentialCheckRow[] = snapshot.identities
    .filter((identity) => identity.type === 'password')
    .map((identity) =>
      analyzePasswordIdentity(
        {
          userName: identity.userName,
          userId: identity.userId,
          value: identity.value,
          valueHash: identity.valueHash,
          metadata: identity.metadata,
        },
        keys,
      ),
    )
  if (passwordRows.length === 0) {
    findings.push(
      finding(
        'password:all-usable',
        'password 身份',
        'fail',
        '没有 type=password 的身份行（口令登录全不可用）',
        {
          suggestion: BOOTSTRAP_AUTH_HINT,
          bootstrapDowngradable: true,
        },
      ),
    )
  } else {
    const broken = passwordRows.filter(hasCredentialProblem)
    if (broken.length === 0) {
      findings.push(
        finding(
          'password:all-usable',
          'password 身份',
          'ok',
          `${passwordRows.length} 行全部可解密且 valueHash 一致（opaque-v1 元数据；USER_ID_ENCRYPTION_KEY / USER_ID_HASH_SALT 与写入时一致）`,
        ),
      )
    } else {
      findings.push(
        finding(
          'password:all-usable',
          'password 身份',
          'fail',
          `${broken.length}/${passwordRows.length} 行不可用：${broken.map((row) => row.userName).join(', ')}（明细见下方口令凭证表）`,
          {
            suggestion:
              '按口令凭证表的「建议」列逐账号用**当前 env** 重写：`db:bootstrap-auth`（见 deploy/README.md）或本机 `pnpm walnut db:seed:pg --admin <账号> --password <新口令>`；旧 env 生成的密文/旧格式行不会被当前 env 接受',
          },
        ),
      )
    }
  }

  // 3) 内置角色（seed 负责）：即使账号还没建（新库首装），角色表也必须已就位 —— 否则是 seed /
  //    数据平面没跑成，不属于「缺凭证」可放行类；root/developer 角色还必须是内置 safe role id。
  const roleProblems: string[] = []
  for (const spec of REQUIRED_ACCOUNTS) {
    const matches = snapshot.roles.filter((role) => role.roleName === spec.roleName)
    if (matches.length === 0) {
      roleProblems.push(`${spec.roleName} 不存在`)
      continue
    }
    if (matches.length > 1) {
      roleProblems.push(`${spec.roleName} 有 ${matches.length} 行（应唯一）`)
      continue
    }
    const role = matches[0]!
    if (
      spec.safeRoleId !== undefined &&
      normalizeUuid(role.id) !== normalizeUuid(spec.safeRoleId)
    ) {
      roleProblems.push(
        `${spec.roleName} 的 id=${role.id} 不是内置 safe role id（应为 ${spec.safeRoleId}）`,
      )
    }
    if (role.status !== true) roleProblems.push(`${spec.roleName} status=false（已停用）`)
    if (spec.expectedRoleFlags !== undefined) {
      if (
        spec.expectedRoleFlags.isSuper !== undefined &&
        role.isSuper !== spec.expectedRoleFlags.isSuper
      )
        roleProblems.push(
          `${spec.roleName} is_super=${String(role.isSuper)}（应为 ${String(spec.expectedRoleFlags.isSuper)}）`,
        )
      if (
        spec.expectedRoleFlags.isReadOnly !== undefined &&
        role.isReadOnly !== spec.expectedRoleFlags.isReadOnly
      )
        roleProblems.push(
          `${spec.roleName} is_read_only=${String(role.isReadOnly)}（应为 ${String(spec.expectedRoleFlags.isReadOnly)}）`,
        )
      if (
        spec.expectedRoleFlags.isProtected !== undefined &&
        role.isProtected !== spec.expectedRoleFlags.isProtected
      )
        roleProblems.push(
          `${spec.roleName} is_protected=${String(role.isProtected)}（应为 ${String(spec.expectedRoleFlags.isProtected)}）`,
        )
    }
  }
  findings.push(
    roleProblems.length === 0
      ? finding(
          'roles:required',
          '内置角色',
          'ok',
          'root / developer / admin 全局唯一且启用；root/developer 为内置 safe role id 且保护属性正确',
        )
      : finding('roles:required', '内置角色', 'fail', roleProblems.join('；'), {
          suggestion:
            '内置角色由 seed 负责：确认 db:seed:pg 已成功；root/developer 角色 id 必须是内置 safe id（见 apps/server/libs/const/src/role/index.ts）',
        }),
  )

  // 3.5) effectiveRoleMode 策略（`app.functional.role`）：读失败/非法 → 已按 fail-closed GLOBAL SWITCHABLE 判定；
  //      这里只出 warn（不单凭策略不可读判死），让「按严格回退算出的角色失败」去暴露真正的问题。
  findings.push(
    functionalRolePolicy.source === 'fail-closed'
      ? finding(
          'policy:functional-role',
          'app.functional.role（生效角色策略）',
          'warn',
          functionalRolePolicy.note,
          {
            suggestion:
              '检查 Policy Center 的 `app.functional.role`（sys_policy_value）是否可读 / 值是否合法并恢复；当前按 fail-closed GLOBAL SWITCHABLE 判生效角色',
          },
        )
      : finding(
          'policy:functional-role',
          'app.functional.role（生效角色策略）',
          'ok',
          functionalRolePolicy.note,
        ),
  )

  // 4) 必需账号 + 角色绑定 + password login 行
  for (const spec of REQUIRED_ACCOUNTS) {
    findings.push(evaluateAccount(spec, snapshot, functionalRolePolicy))
  }

  // 5) root 联系身份（email/phone × login/security）
  findings.push(evaluateRootContact(snapshot, keys))

  // 6) 安全观察（非阻断）：root/developer 角色只应绑定内置 safe 账号
  const rolesById = new Map(snapshot.roles.map((role) => [role.id, role]))
  const usersById = new Map(snapshot.users.map((user) => [user.id, user]))
  const safeUserIdSet = new Set(SAFE_USER_IDS.map(normalizeUuid))
  const unsafeMap = new Map<string, { userId: string; userName: string | null; roleName: string }>()
  for (const binding of snapshot.userRoles) {
    const role = rolesById.get(binding.roleId)
    const roleName = role?.roleName ?? ''
    if (roleName !== 'root' && roleName !== 'developer') continue
    if (safeUserIdSet.has(normalizeUuid(binding.userId))) continue
    const key = `${binding.userId}\u0000${roleName}`
    if (unsafeMap.has(key)) continue
    unsafeMap.set(key, {
      userId: binding.userId,
      userName: usersById.get(binding.userId)?.userName ?? null,
      roleName,
    })
  }
  const allUnsafeBindings = [...unsafeMap.values()]
  // Demo 数据平面按设计把 6 个 `demo.*` 账号绑到 developer 角色（apps/server/db/demo/sys_user_role.json）：
  // 这些不是告警噪声源，单独计数并在 detail 说明；全量人工审计仍走 db:audit:junctions。
  const demoSafeRoleBindings = allUnsafeBindings.filter((item) =>
    (item.userName ?? '').startsWith('demo.'),
  )
  const unsafeSafeRoleBindings = allUnsafeBindings.filter(
    (item) => !(item.userName ?? '').startsWith('demo.'),
  )
  const demoNote =
    demoSafeRoleBindings.length > 0
      ? `；另有 ${demoSafeRoleBindings.length} 条 demo.* 账号的 developer 绑定（Demo 数据平面设计如此，不计告警；全量核对用 db:audit:junctions）`
      : ''
  if (unsafeSafeRoleBindings.length > 0) {
    findings.push(
      finding(
        'roles:unsafe-bindings',
        'root/developer 角色绑定范围',
        'warn',
        `发现 ${unsafeSafeRoleBindings.length} 条非内置账号的 root/developer 绑定（不阻断登录 readiness）：${unsafeSafeRoleBindings
          .slice(0, 5)
          .map((item) => `${item.userName ?? item.userId} → ${item.roleName}`)
          .join('、')}${demoNote}`,
        { suggestion: '人工复核：`pnpm walnut db:audit:junctions`（只读，不改数据）' },
      ),
    )
  } else {
    findings.push(
      finding(
        'roles:unsafe-bindings',
        'root/developer 角色绑定范围',
        'ok',
        `仅绑定内置 safe 账号（无非内置账号持有 root/developer）${demoNote}`,
      ),
    )
  }

  // 7) 结论：仅「干净空库 + 全部失败都是缺凭证类」才可被放行
  const failing = findings.filter((item) => item.severity === 'fail')
  let verdict: AuthReadinessVerdict
  if (failing.length === 0) {
    verdict = 'ok'
  } else if (bootstrapState && failing.every((item) => item.bootstrapDowngradable)) {
    verdict = options.allowBootstrap ? 'bootstrap-allowed' : 'bootstrap-required'
  } else {
    verdict = 'failed'
  }

  const finalFindings: AuthReadinessFinding[] = findings.map((item) => ({
    ...item,
    severity:
      verdict === 'bootstrap-allowed' && item.severity === 'fail' && item.bootstrapDowngradable
        ? 'warn'
        : item.severity,
  }))

  return {
    verdict,
    bootstrapState,
    findings: finalFindings,
    counts,
    passwordRows,
    functionalRolePolicy,
    unsafeSafeRoleBindings,
    demoSafeRoleBindings,
  }
}

const SEVERITY_MARK: Record<AuthReadinessSeverity, string> = {
  ok: '[ok]  ',
  warn: '[warn]',
  fail: '[FAIL]',
}

/** 逐条判据（纯函数；只含计数 / 用户名 / 槽位名 / 库内 id，绝不含明文值、密文、valueHash） */
export function formatAuthReadinessLines(evaluation: AuthReadinessEvaluation): string[] {
  const lines: string[] = []
  for (const item of evaluation.findings) {
    lines.push(`  ${SEVERITY_MARK[item.severity]} ${item.title}：${item.detail}`)
    if (item.suggestion !== null && item.severity !== 'ok')
      lines.push(`         处置：${item.suggestion}`)
  }
  return lines
}

/** 最终判定行（供 deploy 日志 / 注解抓取：稳定前缀，不带 emoji） */
export const AUTH_READINESS_MARKER_OK = 'AUTH-READINESS OK'
export const AUTH_READINESS_MARKER_BOOTSTRAP = 'AUTH-READINESS BOOTSTRAP-WARN'
export const AUTH_READINESS_MARKER_FAILED = 'AUTH-READINESS FAILED'

export const BOOTSTRAP_INSTRUCTIONS =
  '新库首装（bootstrap）：手工触发 Deploy workflow（workflow_dispatch）并勾选 allow_auth_bootstrap=true，' +
  '空凭证库会被放行（仅 warning）；部署成功后立即按 deploy/README.md「新库首装凭证 bootstrap」在 backend 容器内运行 ' +
  '`db:bootstrap-auth`（随 seed-tooling 下发，幂等）：补齐 root / developer / admin 账号、角色、口令与 root 的 email/phone login+security 身份行（写后自验 OPAQUE 握手与严格 readiness），' +
  '再以默认 allow_auth_bootstrap=false 重新部署，严格 readiness 必须通过。'

// ---------------------------------------------------------------------------
// 命令行主体
// ---------------------------------------------------------------------------

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isUndefinedTable(error: unknown): boolean {
  const code = (error as { code?: unknown }).code
  return code === '42P01'
}

/** 命令行主体（只读：连接 → 读快照 → 判定 → 打印；不写库） */
export async function main(): Promise<void> {
  const repoRoot = process.cwd()
  const opts = parseAuthReadinessArgs(process.argv.slice(2))
  const { target, envFile } = resolvePgTarget(
    repoRoot,
    opts.envFile === '' ? undefined : opts.envFile,
    opts.pgDbName,
  )
  const env = readAuthReadinessEnv(envFile)

  out(`目标 PG 库：${target.database}（env：${envFile}；只读登录 readiness，不写库）`)
  out(
    'env 指纹（sha256 前 10 位；只用于核对「写入凭证时的 env」与当前 env 是否同一份，不输出原值）：',
  )
  for (const fingerprint of env.fingerprints) out(formatSecretFingerprint(fingerprint))
  if (opts.allowBootstrap) {
    out(
      '模式：--allow-bootstrap 已启用（仅「identity 0 行且 root/developer 不存在」的干净新库可降级为 warning）',
    )
  }

  const pg = new Client(target)
  try {
    await pg.connect()
  } catch (error) {
    await pg.end().catch(() => undefined)
    throw new PreconditionError(
      `连不上 PG（${target.host}:${target.port}/${target.database}）：${describeError(error)}`,
    )
  }

  let snapshot: AuthReadinessSnapshot
  try {
    snapshot = await readAuthReadinessSnapshot(pg)
  } catch (error) {
    if (isUndefinedTable(error)) {
      throw new PreconditionError(
        `库里缺登录相关表（sys_user / sys_role / sys_user_role / sys_user_identity）—— 先跑 migration:run（部署流程在 seed 之前已跑）；${describeError(error)}`,
      )
    }
    throw error
  } finally {
    await pg.end()
  }

  const evaluation = evaluateAuthReadiness(snapshot, env.keys, {
    allowBootstrap: opts.allowBootstrap,
  })

  out('登录 readiness 检查：')
  for (const reportLine of formatAuthReadinessLines(evaluation)) out(reportLine)

  if (evaluation.passwordRows.some(hasCredentialProblem)) {
    out('口令凭证明细（同 db:credential-check 口径；只含账号 / userId / 判定，不含密文与明文）：')
    for (const reportLine of formatCredentialCheckReport(evaluation.passwordRows)) out(reportLine)
  }

  if (evaluation.verdict === 'ok') {
    out(
      `${AUTH_READINESS_MARKER_OK}: ${evaluation.counts.identities} 个身份行 / ${evaluation.counts.passwordIdentities} 个 password 行；` +
        'root / developer / admin 账号+生效角色+root 联系身份齐全；password 行全部可解密且 valueHash 一致',
    )
    line('ok', '登录 readiness 通过（只读检查；未写库，未产生登录失败计数）')
    return
  }

  if (evaluation.verdict === 'bootstrap-allowed') {
    line(
      'warning',
      '新库首装（bootstrap）：sys_user_identity 为 0 行且 root/developer 尚未创建 —— 本次因 allow_auth_bootstrap=true 仅告警放行，不判失败。',
    )
    line(
      'warning',
      '部署完成后必须立即补齐凭证，再以默认 allow_auth_bootstrap=false 重新部署让严格 readiness 通过；下次发版此状态会直接阻断。',
    )
    out(`  ${BOOTSTRAP_INSTRUCTIONS}`)
    out(
      `${AUTH_READINESS_MARKER_BOOTSTRAP}: 空库尚未 bootstrap（identity 0 行、root/developer 不存在）；已由 allow_auth_bootstrap 显式放行；部署后必须补齐凭证并重跑严格 readiness`,
    )
    return
  }

  if (evaluation.verdict === 'bootstrap-required') {
    out(
      `${AUTH_READINESS_MARKER_FAILED}: 这是尚未 bootstrap 凭证的新库（sys_user_identity 0 行、root/developer 不存在），严格模式不予放行`,
    )
    throw new ViolationError(`登录 readiness 未通过：${BOOTSTRAP_INSTRUCTIONS}`)
  }

  const failing = evaluation.findings.filter((item) => item.severity === 'fail')
  const summary = failing.map((item) => item.title).join('、')
  out(`${AUTH_READINESS_MARKER_FAILED}: ${failing.length} 项失败：${summary}`)
  throw new ViolationError(
    `登录 readiness 未通过（${failing.length} 项失败：${summary}）。` +
      '按上表「处置」逐项修复（凭证一律用**当前 env** 生成）；这是部署成功前的硬门禁，不会带着不可登录的库继续发版。',
  )
}

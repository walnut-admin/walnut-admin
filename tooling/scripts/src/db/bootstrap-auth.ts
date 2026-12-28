/**
 * `db:bootstrap-auth` —— 新库首装窗口（`allow_auth_bootstrap`）后的**仓库内可执行收尾**。
 *
 * 幂等收敛：root / developer（内置 safe user id）+ admin 账号与内置角色、角色绑定、root 的
 * email/phone × login/security 联系身份、三个账号的 OPAQUE 口令（都用**当前 env** 写入并自验）。
 * 随 seed-tooling 下发，生产 backend 容器内可直接 `node /app/seed-tooling/bin/db-bootstrap-auth.ts`。
 * 写在单事务：写后先对库里的密文重放 OPAQUE 握手，再跑严格 readiness；不通过就回滚。
 * 不输出口令 / 邮箱 / 手机号原文（只打印账号、槽位、动作、指纹）。`--dry-run` 只出计划。
 * 详细用法与容器内可复制命令见 deploy/README.md「新库首装凭证 bootstrap」。
 */
import type { LoginProof, PasswordIdentity } from './admin-credential.ts'
import type {
  AuthReadinessEnv,
  AuthReadinessSnapshot,
  RequiredAccountSpec,
} from './auth-readiness.ts'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { Client } from 'pg'
import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { line, out } from '../lib/log.ts'
import {
  buildPasswordIdentity,
  decryptIdentityValue,
  encryptIdentityValue,
  hashIdentityValue,
  verifyPasswordIdentity,
} from './admin-credential.ts'
import {
  evaluateAuthReadiness,
  formatAuthReadinessLines,
  formatSecretFingerprint,
  readAuthReadinessEnv,
  readAuthReadinessSnapshot,
  REQUIRED_ACCOUNTS,
  ROOT_CONTACT_SLOTS,
} from './auth-readiness.ts'
import {
  loginChannelOfType,
  maskLoginIdentifier,
  normalizeLoginIdentifier,
} from './login-identifier-migration.ts'
import { resolvePgTarget } from './pg-conn.ts'

/** 与 `apps/server/db/seed/sys_user.json` 的 admin 行一致（seed 未跑 / 缺 admin 时用来创建） */
export const SEED_ADMIN_USER_ID = 'aefa0706-4102-5438-99f3-85e0683335b8'
/** 与 `apps/server/db/seed/sys_role.json` 的 admin 角色一致（seed 未跑 / 缺 admin 角色时用来创建） */
export const SEED_ADMIN_ROLE_ID = '09240451-323b-5349-9d58-7635f638a24d'

const ROLE_DEFAULTS: Record<
  string,
  {
    description: string
    sortOrder: number
    isSuper: boolean
    isReadOnly: boolean
    requireMfa: boolean
    isProtected: boolean
  }
> = {
  root: {
    description: '根用户',
    sortOrder: -999,
    isSuper: true,
    isReadOnly: false,
    requireMfa: true,
    isProtected: true,
  },
  developer: {
    description: '开发者',
    sortOrder: -888,
    isSuper: false,
    isReadOnly: false,
    requireMfa: true,
    isProtected: true,
  },
  admin: {
    description: '管理员',
    sortOrder: -1,
    isSuper: false,
    isReadOnly: false,
    requireMfa: true,
    isProtected: false,
  },
}

// ---------------------------------------------------------------------------
// 参数与秘密输入
// ---------------------------------------------------------------------------

export interface BootstrapAuthOptions {
  envFile: string
  pgDbName?: string
  dryRun: boolean
  payloadStdin: boolean
  adminPassword?: string
  rootPassword?: string
  developerPassword?: string
  rootEmail?: string
  rootPhone?: string
}

export function parseBootstrapAuthArgs(argv: readonly string[]): BootstrapAuthOptions {
  const opts: BootstrapAuthOptions = { envFile: '', dryRun: false, payloadStdin: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = (): string => {
      const value = argv[++i]
      if (value === undefined) throw new PreconditionError(`${arg} 后面缺参数值`)
      return value
    }
    switch (arg) {
      case '--env-file':
        opts.envFile = next()
        break
      case '--pg-db':
        opts.pgDbName = next()
        break
      case '--dry-run':
        opts.dryRun = true
        break
      case '--payload-stdin':
        opts.payloadStdin = true
        break
      case '--admin-password':
        opts.adminPassword = next()
        break
      case '--root-password':
        opts.rootPassword = next()
        break
      case '--developer-password':
        opts.developerPassword = next()
        break
      case '--root-email':
        opts.rootEmail = next()
        break
      case '--root-phone':
        opts.rootPhone = next()
        break
      default:
        throw new PreconditionError(
          `未知参数 ${arg}（支持 --dry-run / --env-file / --pg-db / --payload-stdin / --admin-password / --root-password / --developer-password / --root-email / --root-phone）`,
        )
    }
  }
  return opts
}

export interface BootstrapSecrets {
  rootPassword: string
  developerPassword: string
  adminPassword: string
  /** canonical（规范化后）的 root 邮箱 / 手机号；同时写入 login + security 两槽 */
  rootEmail: string
  rootPhone: string
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function passwordForUser(userName: string, secrets: BootstrapSecrets): string {
  if (userName === 'root') return secrets.rootPassword
  if (userName === 'developer') return secrets.developerPassword
  return secrets.adminPassword
}

/**
 * 合并 `--*-password/--root-email/--root-phone` 旗标与 `--payload-stdin` 的 JSON
 * （`rootPassword` / `developerPassword` / `adminPassword` / `rootEmail` / `rootPhone`）。
 * 旗标优先；root/developer 口令缺省沿用 adminPassword。错误信息绝不回显值。
 */
export function resolveBootstrapSecrets(
  options: BootstrapAuthOptions,
  stdinText: string,
): BootstrapSecrets {
  let payload: Record<string, unknown> = {}
  if (options.payloadStdin) {
    if (stdinText.trim() === '') {
      throw new PreconditionError(
        '--payload-stdin 但 stdin 为空：需要 JSON 对象（rootPassword / developerPassword / adminPassword / rootEmail / rootPhone）',
      )
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(stdinText)
    } catch {
      throw new PreconditionError('stdin payload 不是合法 JSON（--payload-stdin 需要 JSON 对象）')
    }
    if (!isPlainRecord(parsed)) throw new PreconditionError('stdin payload 必须是 JSON 对象')
    payload = parsed
  }

  const pick = (flag: string | undefined, key: string): string | undefined => {
    if (flag !== undefined && flag !== '') return flag
    const value = payload[key]
    if (value === undefined || value === null) return undefined
    if (typeof value !== 'string') {
      throw new PreconditionError(`payload 的 ${key} 必须是字符串`)
    }
    return value === '' ? undefined : value
  }

  const adminPassword = pick(options.adminPassword, 'adminPassword')
  if (adminPassword === undefined) {
    throw new PreconditionError(
      '缺 admin 口令：传 --admin-password，或用 --payload-stdin 提供 adminPassword',
    )
  }
  const rootPassword = pick(options.rootPassword, 'rootPassword') ?? adminPassword
  const developerPassword = pick(options.developerPassword, 'developerPassword') ?? adminPassword

  const rawEmail = pick(options.rootEmail, 'rootEmail')
  if (rawEmail === undefined) {
    throw new PreconditionError(
      '缺 root 邮箱：传 --root-email，或用 --payload-stdin 提供 rootEmail',
    )
  }
  const rawPhone = pick(options.rootPhone, 'rootPhone')
  if (rawPhone === undefined) {
    throw new PreconditionError(
      '缺 root 手机号：传 --root-phone，或用 --payload-stdin 提供 rootPhone',
    )
  }

  const email = normalizeLoginIdentifier('email', rawEmail)
  if (!email.ok) throw new PreconditionError('root 邮箱不合法（值不回显；请检查邮箱格式）')
  const phone = normalizeLoginIdentifier('sms', rawPhone)
  if (!phone.ok) throw new PreconditionError('root 手机号不合法（值不回显；请检查手机号格式）')

  return {
    rootPassword,
    developerPassword,
    adminPassword,
    rootEmail: email.value,
    rootPhone: phone.value,
  }
}

// ---------------------------------------------------------------------------
// 规划（纯函数式读取快照后决定要写什么；不写库）
// ---------------------------------------------------------------------------

export type BootstrapAction = 'insert' | 'update' | 'noop'

interface PlannedRole {
  roleName: string
  roleId: string
  action: BootstrapAction
}

interface PlannedContact {
  label: string
  type: 'emailAddress' | 'phoneNumber'
  purpose: 'login' | 'security'
  action: BootstrapAction
  value?: string
  valueHash?: string
  maskedValue?: string
}

interface PlannedAccount {
  spec: RequiredAccountSpec
  userId: string
  roleId: string
  roleName: string
  userAction: BootstrapAction
  roleAction: BootstrapAction
  bindingAction: BootstrapAction
  passwordAction: 'write' | 'noop'
  passwordIdentity?: PasswordIdentity
  handshake: LoginProof
  contacts: PlannedContact[]
}

interface BootstrapPlan {
  roles: PlannedRole[]
  accounts: PlannedAccount[]
}

function normalizeUuid(value: string): string {
  return value.replaceAll('-', '').toLowerCase()
}

function planRoles(snapshot: AuthReadinessSnapshot): PlannedRole[] {
  return REQUIRED_ACCOUNTS.map((spec) => {
    const matches = snapshot.roles.filter((role) => role.roleName === spec.roleName)
    if (matches.length > 1) {
      throw new ViolationError(
        `sys_role 有 ${matches.length} 行 ${spec.roleName}，应全局唯一 —— 需人工处理`,
      )
    }
    const existing = matches[0]
    const defaults = ROLE_DEFAULTS[spec.roleName] ?? {
      description: '',
      sortOrder: 0,
      isSuper: false,
      isReadOnly: false,
      requireMfa: true,
      isProtected: false,
    }
    if (existing !== undefined) {
      if (
        spec.safeRoleId !== undefined &&
        normalizeUuid(existing.id) !== normalizeUuid(spec.safeRoleId)
      ) {
        throw new ViolationError(
          `角色 ${spec.roleName} 已存在但 id=${existing.id} 不是内置 safe role id（应为 ${spec.safeRoleId}）—— 需人工处理，bootstrap 不改内置 id`,
        )
      }
      const baseline =
        existing.status === true &&
        existing.isSuper === defaults.isSuper &&
        existing.isReadOnly === defaults.isReadOnly &&
        existing.requireMfa === defaults.requireMfa &&
        existing.isProtected === defaults.isProtected
      return {
        roleName: spec.roleName,
        roleId: existing.id,
        action: baseline ? 'noop' : 'update',
      }
    }
    const roleId = spec.safeRoleId ?? SEED_ADMIN_ROLE_ID
    const occupied = snapshot.roles.find((role) => normalizeUuid(role.id) === normalizeUuid(roleId))
    if (occupied !== undefined) {
      throw new ViolationError(`角色 id=${roleId} 已被 ${occupied.roleName} 占用 —— 需人工处理`)
    }
    return { roleName: spec.roleName, roleId, action: 'insert' }
  })
}

function verifyStoredPassword(
  row: AuthReadinessSnapshot['identities'][number],
  userName: string,
  password: string,
  env: AuthReadinessEnv,
): LoginProof {
  if (row.verified !== true || row.status !== true) {
    return { ok: false, reason: '已有 password 行 verified/status 不满足' }
  }
  if (row.value === null || row.valueHash === null) {
    return { ok: false, reason: '已有 password 行缺 value / valueHash' }
  }
  if (row.metadata?.format !== 'opaque-v1') {
    return { ok: false, reason: '已有 password 行 metadata 非 opaque-v1' }
  }
  try {
    const record = decryptIdentityValue(row.value, env.keys.encryptionKey)
    if (hashIdentityValue(record, env.keys.hashSalt) !== row.valueHash) {
      return { ok: false, reason: '已有 password 行 valueHash 与解密值不一致' }
    }
    return verifyPasswordIdentity(userName, password, record, env.opaqueSecret)
  } catch {
    return { ok: false, reason: '已有 password 行解密失败' }
  }
}

function contactMatches(
  row: AuthReadinessSnapshot['identities'][number],
  normalized: string,
  env: AuthReadinessEnv,
): boolean {
  if (
    row.verified !== true ||
    row.status !== true ||
    row.value === null ||
    row.valueHash === null
  ) {
    return false
  }
  try {
    const plain = decryptIdentityValue(row.value, env.keys.encryptionKey)
    return (
      plain === normalized && row.valueHash === hashIdentityValue(normalized, env.keys.hashSalt)
    )
  } catch {
    return false
  }
}

function planBootstrapAuth(
  snapshot: AuthReadinessSnapshot,
  env: AuthReadinessEnv,
  secrets: BootstrapSecrets,
): BootstrapPlan {
  const roles = planRoles(snapshot)
  const accounts: PlannedAccount[] = []

  for (const [index, spec] of REQUIRED_ACCOUNTS.entries()) {
    const role = roles[index]!
    const matches = snapshot.users.filter((user) => user.userName === spec.userName)
    if (matches.length > 1) {
      throw new ViolationError(
        `sys_user 有 ${matches.length} 行 user_name='${spec.userName}'，应唯一`,
      )
    }

    let userId: string
    let userAction: BootstrapAction
    const existingUser = matches[0]
    if (existingUser !== undefined) {
      if (
        spec.safeUserId !== undefined &&
        normalizeUuid(existingUser.id) !== normalizeUuid(spec.safeUserId)
      ) {
        throw new ViolationError(
          `账号 ${spec.userName} 已存在但 id=${existingUser.id} 不是内置 safe user id（应为 ${spec.safeUserId}）—— 需人工处理`,
        )
      }
      userId = existingUser.id
      const baseline =
        existingUser.status === true &&
        existingUser.roleMode === 'switchable' &&
        existingUser.currentRoleId !== null &&
        normalizeUuid(existingUser.currentRoleId) === normalizeUuid(role.roleId)
      userAction = baseline ? 'noop' : 'update'
    } else {
      userId = spec.safeUserId ?? SEED_ADMIN_USER_ID
      const occupied = snapshot.users.find(
        (user) => normalizeUuid(user.id) === normalizeUuid(userId),
      )
      if (occupied !== undefined) {
        throw new ViolationError(`用户 id=${userId} 已被 ${occupied.userName} 占用 —— 需人工处理`)
      }
      userAction = 'insert'
    }

    const bindingAction: BootstrapAction = snapshot.userRoles.some(
      (binding) =>
        normalizeUuid(binding.userId) === normalizeUuid(userId) &&
        normalizeUuid(binding.roleId) === normalizeUuid(role.roleId),
    )
      ? 'noop'
      : 'insert'

    const password = passwordForUser(spec.userName, secrets)
    const existingPassword = snapshot.identities.find(
      (identity) =>
        normalizeUuid(identity.userId) === normalizeUuid(userId) &&
        identity.type === 'password' &&
        identity.purpose === 'login',
    )
    let passwordAction: 'write' | 'noop' = 'write'
    let passwordIdentity: PasswordIdentity | undefined
    let handshake: LoginProof
    const storedProof =
      existingPassword === undefined
        ? null
        : verifyStoredPassword(existingPassword, spec.userName, password, env)
    if (storedProof !== null && storedProof.ok) {
      passwordAction = 'noop'
      handshake = storedProof
    } else {
      passwordIdentity = buildPasswordIdentity(
        userId,
        spec.userName,
        password,
        env.opaqueSecret,
        env.keys.encryptionKey,
        env.keys.hashSalt,
      )
      handshake = verifyPasswordIdentity(
        spec.userName,
        password,
        passwordIdentity.registrationRecord,
        env.opaqueSecret,
      )
      if (!handshake.ok) {
        throw new ViolationError(
          `OPAQUE 握手自验失败（${spec.userName}）：${handshake.reason ?? '未知'} —— 检查 AUTH_OPAQUE_SECRET 是否后端实际使用的那份`,
        )
      }
    }

    const contacts: PlannedContact[] = []
    if (spec.requiresContactIdentities) {
      for (const slot of ROOT_CONTACT_SLOTS) {
        const normalized = slot.type === 'emailAddress' ? secrets.rootEmail : secrets.rootPhone
        const existingContact = snapshot.identities.find(
          (identity) =>
            normalizeUuid(identity.userId) === normalizeUuid(userId) &&
            identity.type === slot.type &&
            identity.purpose === slot.purpose,
        )
        if (existingContact !== undefined && contactMatches(existingContact, normalized, env)) {
          contacts.push({
            label: slot.label,
            type: slot.type,
            purpose: slot.purpose,
            action: 'noop',
          })
          continue
        }
        const channel = loginChannelOfType(slot.type)
        if (channel === null) throw new ViolationError(`未知联系身份类型 ${slot.type}`)
        contacts.push({
          label: slot.label,
          type: slot.type,
          purpose: slot.purpose,
          action: existingContact === undefined ? 'insert' : 'update',
          value: encryptIdentityValue(normalized, env.keys.encryptionKey),
          valueHash: hashIdentityValue(normalized, env.keys.hashSalt),
          maskedValue: maskLoginIdentifier(slot.type, normalized),
        })
      }
    }

    accounts.push({
      spec,
      userId,
      roleId: role.roleId,
      roleName: spec.roleName,
      userAction,
      roleAction: role.action,
      bindingAction,
      passwordAction,
      passwordIdentity,
      handshake,
      contacts,
    })
  }

  return { roles, accounts }
}

// ---------------------------------------------------------------------------
// 写入（事务内）与写后自验
// ---------------------------------------------------------------------------

const UPSERT_PASSWORD_SQL = `INSERT INTO sys_user_identity
  (user_id, type, purpose, value, value_hash, masked_value, verified, verified_at, is_primary, status, metadata)
  VALUES ($1, 'password', 'login', $2, $3, $4, true, $5, true, true, $6::jsonb)
  ON CONFLICT (user_id, type, purpose) DO UPDATE SET
    value = EXCLUDED.value, value_hash = EXCLUDED.value_hash, masked_value = EXCLUDED.masked_value,
    verified = true, verified_at = EXCLUDED.verified_at, is_primary = true, status = true,
    metadata = EXCLUDED.metadata, updated_at = now()`

const UPSERT_CONTACT_SQL = `INSERT INTO sys_user_identity
  (user_id, type, purpose, value, value_hash, masked_value, verified, verified_at, is_primary, status, metadata)
  VALUES ($1, $2, $3, $4, $5, $6, true, now(), true, true, '{}'::jsonb)
  ON CONFLICT (user_id, type, purpose) DO UPDATE SET
    value = EXCLUDED.value, value_hash = EXCLUDED.value_hash, masked_value = EXCLUDED.masked_value,
    verified = true, verified_at = now(), is_primary = true, status = true,
    metadata = '{}'::jsonb, updated_at = now()`

async function applyBootstrapPlan(pg: Client, plan: BootstrapPlan): Promise<void> {
  for (const role of plan.roles) {
    if (role.action === 'insert') {
      const defaults = ROLE_DEFAULTS[role.roleName] ?? {
        description: '',
        sortOrder: 0,
        isSuper: false,
        isReadOnly: false,
        requireMfa: true,
        isProtected: false,
      }
      await pg.query(
        `INSERT INTO sys_role
           (id, role_name, description, sort_order, status, is_super, is_read_only, require_mfa, is_protected)
         VALUES ($1, $2, $3, $4, true, $5, $6, $7, $8)`,
        [
          role.roleId,
          role.roleName,
          defaults.description,
          defaults.sortOrder,
          defaults.isSuper,
          defaults.isReadOnly,
          defaults.requireMfa,
          defaults.isProtected,
        ],
      )
    } else if (role.action === 'update') {
      const defaults = ROLE_DEFAULTS[role.roleName] ?? {
        isSuper: false,
        isReadOnly: false,
        requireMfa: true,
        isProtected: false,
      }
      await pg.query(
        `UPDATE sys_role
            SET status = true,
                is_super = $2,
                is_read_only = $3,
                require_mfa = $4,
                is_protected = $5,
                updated_at = now()
          WHERE id = $1`,
        [
          role.roleId,
          defaults.isSuper,
          defaults.isReadOnly,
          defaults.requireMfa,
          defaults.isProtected,
        ],
      )
    }
  }

  for (const account of plan.accounts) {
    if (account.userAction === 'insert') {
      await pg.query(
        `INSERT INTO sys_user (id, user_name, nick_name, status, role_mode, current_role_id)
         VALUES ($1, $2, $3, true, 'switchable', $4)`,
        [account.userId, account.spec.userName, account.spec.userName, account.roleId],
      )
    } else if (account.userAction === 'update') {
      await pg.query(
        `UPDATE sys_user SET status = true, role_mode = 'switchable',
           current_role_id = $2, updated_at = now() WHERE id = $1`,
        [account.userId, account.roleId],
      )
    }

    if (account.bindingAction === 'insert') {
      await pg.query(
        `INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [account.userId, account.roleId],
      )
    }

    if (account.passwordAction === 'write') {
      const identity = account.passwordIdentity
      if (identity === undefined)
        throw new Error('内部错误：passwordAction=write 但没有 passwordIdentity')
      await pg.query(UPSERT_PASSWORD_SQL, [
        account.userId,
        identity.value,
        identity.valueHash,
        identity.maskedValue,
        identity.verifiedAt,
        JSON.stringify(identity.metadata),
      ])
    }

    for (const contact of account.contacts) {
      if (contact.action === 'noop') continue
      if (
        contact.value === undefined ||
        contact.valueHash === undefined ||
        contact.maskedValue === undefined
      ) {
        throw new Error('内部错误：联系身份需要写入但缺 payload')
      }
      await pg.query(UPSERT_CONTACT_SQL, [
        account.userId,
        contact.type,
        contact.purpose,
        contact.value,
        contact.valueHash,
        contact.maskedValue,
      ])
    }
  }
}

/** 写后自验 1：从库里读回密文 → 解密回 registration record → 重放完整 OPAQUE 握手 */
function verifyWrittenHandshakes(
  snapshot: AuthReadinessSnapshot,
  plan: BootstrapPlan,
  secrets: BootstrapSecrets,
  env: AuthReadinessEnv,
): Map<string, number | undefined> {
  const proofs = new Map<string, number | undefined>()
  for (const account of plan.accounts) {
    const userName = account.spec.userName
    const row = snapshot.identities.find(
      (identity) =>
        normalizeUuid(identity.userId) === normalizeUuid(account.userId) &&
        identity.type === 'password' &&
        identity.purpose === 'login',
    )
    if (row === undefined || row.value === null) {
      throw new ViolationError(`写后自验：找不到 ${userName} 的 password/login 行 —— 已回滚`)
    }
    let record: string
    try {
      record = decryptIdentityValue(row.value, env.keys.encryptionKey)
    } catch {
      throw new ViolationError(`写后自验：${userName} 的 password 行解密失败 —— 已回滚`)
    }
    const proof = verifyPasswordIdentity(
      userName,
      passwordForUser(userName, secrets),
      record,
      env.opaqueSecret,
    )
    if (!proof.ok) {
      throw new ViolationError(
        `写后自验：${userName} 的 OPAQUE 握手失败（${proof.reason ?? '未知'}）—— 已回滚`,
      )
    }
    proofs.set(userName, proof.sessionKeyLength)
  }
  return proofs
}

// ---------------------------------------------------------------------------
// 结果与打印
// ---------------------------------------------------------------------------

export interface BootstrapContactResult {
  label: string
  action: BootstrapAction
}

export interface BootstrapAccountResult {
  userName: string
  userId: string
  roleName: string
  roleId: string
  userAction: BootstrapAction
  roleAction: BootstrapAction
  bindingAction: BootstrapAction
  passwordAction: 'write' | 'noop'
  /** OPAQUE 握手自验的会话密钥长度（只报长度，不回显密钥/口令） */
  handshakeSessionKeyLength: number | undefined
  contacts: BootstrapContactResult[]
}

export interface BootstrapAuthResult {
  dryRun: boolean
  committed: boolean
  accounts: BootstrapAccountResult[]
  readinessVerdict?: 'ok'
}

function summarizePlan(
  plan: BootstrapPlan,
  proofLengths?: Map<string, number | undefined>,
): BootstrapAccountResult[] {
  return plan.accounts.map((account) => ({
    userName: account.spec.userName,
    userId: account.userId,
    roleId: account.roleId,
    roleName: account.roleName,
    userAction: account.userAction,
    roleAction: account.roleAction,
    bindingAction: account.bindingAction,
    passwordAction: account.passwordAction,
    handshakeSessionKeyLength:
      proofLengths === undefined
        ? account.handshake.sessionKeyLength
        : proofLengths.get(account.spec.userName),
    contacts: account.contacts.map((contact) => ({
      label: contact.label,
      action: contact.action,
    })),
  }))
}

/** 计划 / 执行结果的行格式（纯函数；只含账号、槽位、动作与会话密钥长度，绝不含明文/密文） */
export function formatBootstrapAuthLines(result: BootstrapAuthResult): string[] {
  return result.accounts.map((account) => {
    const dry = result.dryRun
    const actionLabel = (action: BootstrapAction): string =>
      action === 'noop' ? '已就绪' : `${dry ? '将' : ''}${action === 'insert' ? '新增' : '更新'}`
    const passwordLabel =
      account.passwordAction === 'noop' ? '已可用（未重写）' : dry ? '将写入' : '已写入'
    const handshake =
      account.handshakeSessionKeyLength === undefined
        ? ''
        : `（OPAQUE 握手自验通过，会话密钥 ${account.handshakeSessionKeyLength} 字节）`
    const contacts =
      account.contacts.length === 0
        ? '—'
        : account.contacts
            .map((contact) => `${contact.label} ${actionLabel(contact.action)}`)
            .join('、')
    return (
      `  [ok] ${account.userName}：账号 ${actionLabel(account.userAction)}；角色 ${account.roleName} ${actionLabel(account.roleAction)}；` +
      `绑定 ${actionLabel(account.bindingAction)}；口令 ${passwordLabel}${handshake}；联系身份 ${contacts}`
    )
  })
}

export async function runBootstrapAuth(
  pg: Client,
  env: AuthReadinessEnv,
  secrets: BootstrapSecrets,
  options: { dryRun: boolean },
): Promise<BootstrapAuthResult> {
  const before = await readAuthReadinessSnapshot(pg)
  const plan = planBootstrapAuth(before, env, secrets)
  if (options.dryRun) {
    return { dryRun: true, committed: false, accounts: summarizePlan(plan) }
  }

  await pg.query('BEGIN')
  try {
    await applyBootstrapPlan(pg, plan)
    const after = await readAuthReadinessSnapshot(pg)
    const proofLengths = verifyWrittenHandshakes(after, plan, secrets, env)
    // 写后自验 2：严格 readiness 必须通过才提交（否则整笔回滚）
    const evaluation = evaluateAuthReadiness(after, env.keys)
    if (evaluation.verdict !== 'ok') {
      const failing = evaluation.findings.filter((item) => item.severity === 'fail')
      throw new ViolationError(
        `bootstrap 写入后严格 readiness 仍未通过（${failing.length} 项：${failing.map((item) => item.title).join('、')}）—— 已回滚。\n${formatAuthReadinessLines(
          evaluation,
        ).join('\n')}`,
      )
    }
    await pg.query('COMMIT')
    return {
      dryRun: false,
      committed: true,
      accounts: summarizePlan(plan, proofLengths),
      readinessVerdict: 'ok',
    }
  } catch (error) {
    await pg.query('ROLLBACK').catch(() => undefined)
    throw error
  }
}

// ---------------------------------------------------------------------------
// 命令行主体
// ---------------------------------------------------------------------------

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isUndefinedTable(error: unknown): boolean {
  return (error as { code?: unknown }).code === '42P01'
}

export async function main(): Promise<void> {
  const repoRoot = process.cwd()
  const opts = parseBootstrapAuthArgs(process.argv.slice(2))
  const { target, envFile } = resolvePgTarget(
    repoRoot,
    opts.envFile === '' ? undefined : opts.envFile,
    opts.pgDbName,
  )
  const env = readAuthReadinessEnv(envFile)
  const stdinText = opts.payloadStdin ? readFileSync(0, 'utf8') : ''
  const secrets = resolveBootstrapSecrets(opts, stdinText)

  out(
    `目标 PG 库：${target.database}（env：${envFile}；db:bootstrap-auth ${opts.dryRun ? '--dry-run（只读计划）' : '幂等收尾（事务写入）'}）`,
  )
  out('env 指纹（sha256 前 10 位；只用于核对与后端同源，不输出原值）：')
  for (const fingerprint of env.fingerprints) out(formatSecretFingerprint(fingerprint))

  const pg = new Client(target)
  try {
    await pg.connect()
  } catch (error) {
    await pg.end().catch(() => undefined)
    throw new PreconditionError(
      `连不上 PG（${target.host}:${target.port}/${target.database}）：${describeError(error)}`,
    )
  }

  let result: BootstrapAuthResult
  try {
    result = await runBootstrapAuth(pg, env, secrets, { dryRun: opts.dryRun })
  } catch (error) {
    if (isUndefinedTable(error)) {
      throw new PreconditionError(
        `库里缺 bootstrap 需要的表 —— 先跑 migration:run 与 db:seed:pg（部署流程已跑）；${describeError(error)}`,
      )
    }
    throw error
  } finally {
    await pg.end()
  }

  out('bootstrap 计划 / 执行结果（不显示口令、邮箱、手机号原文）：')
  for (const reportLine of formatBootstrapAuthLines(result)) out(reportLine)

  if (result.dryRun) {
    out(
      `BOOTSTRAP-AUTH DRY-RUN: 未写库；计划收敛 ${result.accounts.length} 个账号（再不带 --dry-run 重跑才会写入）`,
    )
    line('ok', 'dry-run 完成（未写库）')
    return
  }

  out(
    `BOOTSTRAP-AUTH OK: ${result.accounts.length} 个账号已收敛；OPAQUE 握手自验 + 严格 readiness 均通过后才提交（单事务）`,
  )
  line('ok', 'bootstrap 完成（已提交，未回滚）：请再跑 db:auth-readiness 或重新部署验证严格门禁')
}

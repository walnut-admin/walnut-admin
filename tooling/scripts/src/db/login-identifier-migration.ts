/**
 * admin 存量登录身份（phoneNumber/emailAddress + purpose='login'）的只读审计与 canonical 迁移：
 * audit 按 type + canonicalHash 分组找重复组；migrate 默认 dry-run、`--apply --yes` 才重写
 * value / valueHash / maskedValue，password 行不动。重复组 / 脏行 / 写失败一律 abort。
 * tooling 不能依赖 `@walnut/utils`（kind-tooling 边界），规范化的镜像实现由 parity 测试对拍。
 * 输出只含 user id / realm / hash 前 12 位，不打印明文。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §3.9 / §8.1
 */
import type { IdentityCryptoKeys } from './credential-check.ts'
import { PreconditionError, ViolationError } from '../lib/errors.ts'
import {
  decryptIdentityValue,
  encryptIdentityValue,
  hashIdentityValue,
} from './admin-credential.ts'

export const LOGIN_IDENTITY_TYPES = ['phoneNumber', 'emailAddress'] as const

export type LoginIdentityType = (typeof LOGIN_IDENTITY_TYPES)[number]

export type LoginIdentifierChannel = 'sms' | 'email'

/** 与 `@walnut/utils` 的 `normalizeLoginIdentifier` 逐字同口径（见文件头「为什么镜像」） */
const EMAIL_MAX_LENGTH = 254
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+$/
const SMS_SEPARATORS = /[\s\-()]/g
const SMS_PLUS_DIGITS = /^\+(\d{6,15})$/
const SMS_DIGITS_ONLY = /^\d{6,20}$/

export type NormalizeLoginIdentifierResult =
  | { ok: true; value: string }
  | { ok: false; code: 'INVALID_IDENTIFIER' }

function invalidIdentifier(): NormalizeLoginIdentifierResult {
  return { ok: false, code: 'INVALID_IDENTIFIER' }
}

/** 身份 type → 登录标识通道；password / idCard 不参与规范化 */
export function loginChannelOfType(type: string): LoginIdentifierChannel | null {
  if (type === 'phoneNumber') return 'sms'
  if (type === 'emailAddress') return 'email'
  return null
}

/** 纯函数、永不抛错：调用方必须显式处理 `ok: false` */
export function normalizeLoginIdentifier(
  channel: LoginIdentifierChannel,
  raw: string,
): NormalizeLoginIdentifierResult {
  if (typeof raw !== 'string') {
    return invalidIdentifier()
  }

  if (channel === 'email') {
    const value = raw.trim().toLowerCase()

    if (value.length === 0 || value.length > EMAIL_MAX_LENGTH || !EMAIL_SHAPE.test(value)) {
      return invalidIdentifier()
    }

    return { ok: true, value }
  }

  const stripped = raw.replace(SMS_SEPARATORS, '')

  if (stripped === '') {
    return invalidIdentifier()
  }

  const plus = SMS_PLUS_DIGITS.exec(stripped)

  if (plus !== null) {
    const digits = plus[1] ?? ''

    // `+86` + 11 位 → 本地 11 位（历史微信手机号口径）
    if (digits.startsWith('86') && digits.length === 13) {
      return { ok: true, value: digits.slice(2) }
    }

    return { ok: true, value: `+${digits}` }
  }

  if (!SMS_DIGITS_ONLY.test(stripped)) {
    return invalidIdentifier()
  }

  // `86` + 11 位（无 `+`）→ 本地 11 位
  if (stripped.length === 13 && stripped.startsWith('86')) {
    return { ok: true, value: stripped.slice(2) }
  }

  return { ok: true, value: stripped.length === 11 ? stripped : `+${stripped}` }
}

/**
 * 与 server `maskIdentityValue`（`apps/server/libs/utils/src/mask.ts`）对
 * phoneNumber / emailAddress 两个分支逐字同口径；迁移只写这两类。
 */
export function maskLoginIdentifier(type: LoginIdentityType, value: string): string {
  if (type === 'phoneNumber') {
    const countryCode = value.startsWith('+') ? value.slice(0, value.length - 11) : ''
    const mainNumber = countryCode ? value.slice(value.length - 11) : value
    return `${countryCode}${mainNumber.slice(0, 3)}****${mainNumber.slice(-4)}`
  }

  const [local = '', domain = ''] = value.split('@')

  if (local.length <= 2) {
    return `*@${domain}`
  }

  return `${local.charAt(0)}${'*'.repeat(local.length - 2)}${local.charAt(local.length - 1)}@${domain}`
}

/** `pg.Client` 的最小结构面（测试用假实现注入，不需要真库） */
export interface QueryResultLike {
  rows: Record<string, unknown>[]
  rowCount: number | null
}

export interface Queryable {
  query: (sql: string, params?: unknown[]) => Promise<QueryResultLike>
}

/** 一行 login 身份（只取审计 / 迁移需要的列；value 是密文） */
export interface LoginIdentityRawRow {
  id: string
  userId: string
  realm: string | null
  type: LoginIdentityType
  value: string
  valueHash: string
  maskedValue: string
}

export interface LoginIdentityChange {
  id: string
  userId: string
  realm: string | null
  type: LoginIdentityType
  currentHash: string
  canonicalHash: string
  nextValue: string
  nextMaskedValue: string
}

export type LoginIdentityInvalidReason = 'decrypt-failed' | 'normalize-rejected'

export interface LoginIdentityInvalidEntry {
  id: string
  userId: string
  realm: string | null
  type: LoginIdentityType
  reason: LoginIdentityInvalidReason
}

export interface LoginIdentityDuplicateEntry {
  id: string
  userId: string
  realm: string | null
  currentHash: string
  needsChange: boolean
}

export interface LoginIdentityDuplicateGroup {
  type: LoginIdentityType
  canonicalHash: string
  entries: LoginIdentityDuplicateEntry[]
  crossRealm: boolean
}

export interface LoginIdentityTypeCounts {
  total: number
  changed: number
  unchanged: number
  invalid: number
}

export interface LoginIdentityAuditReport {
  total: number
  changed: number
  unchanged: number
  invalid: number
  byType: Record<LoginIdentityType, LoginIdentityTypeCounts>
  duplicates: LoginIdentityDuplicateGroup[]
  invalidEntries: LoginIdentityInvalidEntry[]
  changes: LoginIdentityChange[]
}

const SELECT_LOGIN_IDENTITIES_SQL = `
SELECT i.id, i.user_id, i.type, i.value, i.value_hash, i.masked_value, u.realm
FROM sys_user_identity i
LEFT JOIN sys_user u ON u.id = i.user_id
WHERE i.type IN ('phoneNumber', 'emailAddress') AND i.purpose = 'login'
ORDER BY i.type, i.user_id, i.id`

const UPDATE_LOGIN_IDENTITY_SQL = `
UPDATE sys_user_identity
SET value = $2, value_hash = $3, masked_value = $4, updated_at = now()
WHERE id = $1 AND value_hash = $5`

function countsOf(): LoginIdentityTypeCounts {
  return { total: 0, changed: 0, unchanged: 0, invalid: 0 }
}

function shortHash(value: string): string {
  return value.slice(0, 12)
}

function realmLabel(realm: string | null): string {
  return realm ?? '(未知)'
}

/** 读 login 身份行（调用方负责连接 / 关闭；本函数只查询，不写库） */
export async function readLoginIdentityRows(client: Queryable): Promise<LoginIdentityRawRow[]> {
  const result = await client.query(SELECT_LOGIN_IDENTITIES_SQL)

  return result.rows.map((row) => ({
    id: String(row.id),
    userId: String(row.user_id),
    realm: row.realm === null || row.realm === undefined ? null : String(row.realm),
    type: String(row.type) as LoginIdentityType,
    value: String(row.value),
    valueHash: String(row.value_hash),
    maskedValue: String(row.masked_value),
  }))
}

/** 逐行解密 → 规范化 → 重算 canonical hash；按 (type, canonicalHash) 分组找重复 */
export function analyzeLoginIdentities(
  rows: readonly LoginIdentityRawRow[],
  keys: IdentityCryptoKeys,
): LoginIdentityAuditReport {
  const report: LoginIdentityAuditReport = {
    total: 0,
    changed: 0,
    unchanged: 0,
    invalid: 0,
    byType: { phoneNumber: countsOf(), emailAddress: countsOf() },
    duplicates: [],
    invalidEntries: [],
    changes: [],
  }
  const groups = new Map<string, LoginIdentityDuplicateEntry[]>()

  for (const row of rows) {
    const channel = loginChannelOfType(row.type)

    // 防御：查询已按 type 过滤；password / idCard 永不进入本命令的写面
    if (channel === null || !LOGIN_IDENTITY_TYPES.includes(row.type)) {
      continue
    }

    report.total += 1
    report.byType[row.type].total += 1

    let plain: string

    try {
      plain = decryptIdentityValue(row.value, keys.encryptionKey)
    } catch {
      report.invalid += 1
      report.byType[row.type].invalid += 1
      report.invalidEntries.push({
        id: row.id,
        userId: row.userId,
        realm: row.realm,
        type: row.type,
        reason: 'decrypt-failed',
      })
      continue
    }

    const normalized = normalizeLoginIdentifier(channel, plain)

    if (!normalized.ok) {
      report.invalid += 1
      report.byType[row.type].invalid += 1
      report.invalidEntries.push({
        id: row.id,
        userId: row.userId,
        realm: row.realm,
        type: row.type,
        reason: 'normalize-rejected',
      })
      continue
    }

    const canonicalHash = hashIdentityValue(normalized.value, keys.hashSalt)
    const expectedMask = maskLoginIdentifier(row.type, normalized.value)
    const needsChange =
      plain !== normalized.value ||
      row.valueHash !== canonicalHash ||
      row.maskedValue !== expectedMask

    if (needsChange) {
      report.changed += 1
      report.byType[row.type].changed += 1
      report.changes.push({
        id: row.id,
        userId: row.userId,
        realm: row.realm,
        type: row.type,
        currentHash: row.valueHash,
        canonicalHash,
        nextValue: encryptIdentityValue(normalized.value, keys.encryptionKey),
        nextMaskedValue: expectedMask,
      })
    } else {
      report.unchanged += 1
      report.byType[row.type].unchanged += 1
    }

    const groupKey = `${row.type}\u0000${canonicalHash}`
    const group = groups.get(groupKey) ?? []
    group.push({
      id: row.id,
      userId: row.userId,
      realm: row.realm,
      currentHash: row.valueHash,
      needsChange,
    })
    groups.set(groupKey, group)
  }

  for (const [groupKey, entries] of groups) {
    if (entries.length < 2) {
      continue
    }

    const [type, canonicalHash] = groupKey.split('\u0000') as [LoginIdentityType, string]
    const realms = new Set(entries.map((entry) => realmLabel(entry.realm)))

    report.duplicates.push({
      type,
      canonicalHash,
      entries,
      crossRealm: realms.size > 1,
    })
  }

  return report
}

/** 重复组 / 无法处理行都不自动处理：apply 前必须人工清掉 */
export function assertMigrationSafe(report: LoginIdentityAuditReport): void {
  if (report.duplicates.length > 0) {
    throw new ViolationError(
      `发现 ${report.duplicates.length} 组重复登录身份（同一 canonical hash 挂多行）：` +
        '迁移会让这些行撞上 uq_identity_login_hash，且不静默挑一行。' +
        '请先按上表把重复账号交给 owner 人工合并 / 删除，再重跑审计。',
    )
  }

  if (report.invalid > 0) {
    throw new ViolationError(
      `发现 ${report.invalid} 行无法解密 / 无法规范化（reason 见上表）：迁移不会跳过脏行。` +
        '请先确认 USER_ID_ENCRYPTION_KEY 与本环境一致，并人工修复这些行，再重跑审计。',
    )
  }
}

/** 审计报告（纯函数；任何一行都不含明文 / 密文 / maskedValue） */
export function formatLoginIdentityAuditReport(report: LoginIdentityAuditReport): string[] {
  const lines = [
    '登录身份审计（type ∈ phoneNumber/emailAddress，purpose=login）',
    `总行数 ${report.total} / 待改 ${report.changed} / 无变化 ${report.unchanged} / 无法处理 ${report.invalid}`,
  ]

  for (const type of LOGIN_IDENTITY_TYPES) {
    const counts = report.byType[type]
    lines.push(
      `  ${type}: 总 ${counts.total} / 待改 ${counts.changed} / 无变化 ${counts.unchanged} / 无法处理 ${counts.invalid}`,
    )
  }

  if (report.changes.length > 0) {
    lines.push('待改行（currentHash → canonicalHash）：')

    for (const change of report.changes) {
      lines.push(
        `  userId=${change.userId} realm=${realmLabel(change.realm)} type=${change.type} ` +
          `${shortHash(change.currentHash)} → ${shortHash(change.canonicalHash)}`,
      )
    }
  }

  lines.push(`重复组：${report.duplicates.length}`)

  for (const group of report.duplicates) {
    lines.push(
      `  type=${group.type} canonicalHash=${shortHash(group.canonicalHash)} ` +
        `行数=${group.entries.length} 跨 realm=${group.crossRealm ? '是' : '否'}`,
    )

    for (const entry of group.entries) {
      lines.push(
        `    userId=${entry.userId} realm=${realmLabel(entry.realm)} ` +
          `currentHash=${shortHash(entry.currentHash)} 待改=${entry.needsChange ? '是' : '否'}`,
      )
    }
  }

  lines.push(`无法处理行：${report.invalid}`)

  for (const entry of report.invalidEntries) {
    lines.push(
      `  id=${entry.id} userId=${entry.userId} realm=${realmLabel(entry.realm)} ` +
        `type=${entry.type} reason=${entry.reason}`,
    )
  }

  if (report.changed > 0) {
    lines.push(
      `待迁移：${report.changed} 行（只重写 value / value_hash / masked_value；password 行不动）`,
    )
  }

  return lines
}

function planKey(
  change: Pick<LoginIdentityChange, 'id' | 'currentHash' | 'canonicalHash'>,
): string {
  return `${change.id}\u0000${change.currentHash}\u0000${change.canonicalHash}`
}

/**
 * 事务内执行迁移：加表锁 → 重读重算 → 与审计快照对拍 → 逐行 UPDATE → COMMIT。
 * 任何一步失败都 ROLLBACK（重复组 / 脏行在进事务前就 abort）。
 */
export async function applyLoginIdentityMigration(
  client: Queryable,
  keys: IdentityCryptoKeys,
  preview: LoginIdentityAuditReport,
): Promise<number> {
  assertMigrationSafe(preview)

  if (preview.changes.length === 0) {
    return 0
  }

  await client.query('BEGIN')

  try {
    // 阻止并发写 identity（读不受影响）；一次性运维命令，按 §8.1 在低峰执行
    await client.query('LOCK TABLE sys_user_identity IN SHARE ROW EXCLUSIVE MODE')

    const actual = analyzeLoginIdentities(await readLoginIdentityRows(client), keys)
    assertMigrationSafe(actual)

    const expectedKeys = new Set(preview.changes.map(planKey))
    const actualKeys = new Set(actual.changes.map(planKey))

    if (
      expectedKeys.size !== actualKeys.size ||
      [...expectedKeys].some((key) => !actualKeys.has(key))
    ) {
      throw new PreconditionError(
        '审计后登录身份数据发生变化（行增删 / 原文或 hash 变动）：已回滚，请重跑审计再 apply',
      )
    }

    for (const change of actual.changes) {
      const result = await client.query(UPDATE_LOGIN_IDENTITY_SQL, [
        change.id,
        change.nextValue,
        change.canonicalHash,
        change.nextMaskedValue,
        change.currentHash,
      ])

      if (result.rowCount !== 1) {
        throw new ViolationError(
          `更新失败（id=${change.id}：影响行数 ${String(result.rowCount)}，预期 1）：已回滚`,
        )
      }
    }

    await client.query('COMMIT')

    return actual.changes.length
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch (rollbackError) {
      throw new Error(`${errorMessage(error)}；回滚也失败：${errorMessage(rollbackError)}`)
    }

    if ((error as { code?: unknown }).code === '23505') {
      throw new ViolationError(
        '迁移撞上 uq_identity_login_hash（23505）：库里有审计未识别的并发重复行，已回滚。' +
          '请重跑 `db:audit:login-identifiers` 让人工处理重复组后再试。',
      )
    }

    throw error
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export interface LoginIdentifierAuditOptions {
  pgDbName: string
  envFile: string
}

export interface LoginIdentifierMigrateOptions extends LoginIdentifierAuditOptions {
  apply: boolean
  yes: boolean
}

function requireValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index]

  if (value === undefined) {
    throw new PreconditionError(`${flag} 后面缺参数值`)
  }

  return value
}

function parseCommonArgs(argv: readonly string[]): {
  pgDbName: string
  envFile: string
  rest: { apply: boolean; yes: boolean }
} {
  let pgDbName = ''
  let envFile = ''
  let apply = false
  let yes = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!

    switch (arg) {
      case '--pg-db':
        pgDbName = requireValue(argv, ++i, arg)
        break
      case '--env-file':
        envFile = requireValue(argv, ++i, arg)
        break
      case '--apply':
        apply = true
        break
      case '--yes':
        yes = true
        break
      default:
        throw new PreconditionError(
          `未知参数 ${arg}（支持 --pg-db / --env-file / --apply / --yes）`,
        )
    }
  }

  if (pgDbName === '') {
    throw new PreconditionError(
      '必须用 --pg-db 明确指定目标库：本命令不会默认连 env 里的 dev 库（--env-file 只提供密钥）',
    )
  }

  return { pgDbName, envFile, rest: { apply, yes } }
}

export function parseLoginIdentifierAuditArgs(
  argv: readonly string[],
): LoginIdentifierAuditOptions {
  const parsed = parseCommonArgs(argv)

  if (parsed.rest.apply || parsed.rest.yes) {
    throw new PreconditionError(
      '审计是只读命令：--apply / --yes 只属于 db:migrate:login-identifiers',
    )
  }

  return { pgDbName: parsed.pgDbName, envFile: parsed.envFile }
}

export function parseLoginIdentifierMigrateArgs(
  argv: readonly string[],
): LoginIdentifierMigrateOptions {
  const parsed = parseCommonArgs(argv)

  if (parsed.rest.yes && !parsed.rest.apply) {
    throw new PreconditionError('--yes 只能与 --apply 一起用（单独 --yes 不会写库，也容易误解）')
  }

  return {
    pgDbName: parsed.pgDbName,
    envFile: parsed.envFile,
    apply: parsed.rest.apply,
    yes: parsed.rest.yes,
  }
}

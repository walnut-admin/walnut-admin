/**
 * `db:audit:junctions` —— 只读审计：列出绑定到 root/developer 的非内置账号 junction。
 * safe role 只能由 seed/DB 维护，但历史数据里存在普通账号挂 root/developer junction
 * 的情况（ETL 遗留、手工授权、旧版本缺陷）。本命令只查询 + 出表，不生成 DELETE、
 * 不改任何行；人工复核后按 runbook 决定是否撤销绑定。
 * 判据：角色名是 root/developer 且 user id 不是内置 safe user；内置 id 与
 * `apps/server/libs/const/src/role/index.ts` 的 `WalnutAdminConstSafeUserId` 同源
 * （tooling 不 import server lib，值在此镜像并由测试对拍）。
 */
import process from 'node:process'
import { Client } from 'pg'
import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { line, out } from '../lib/log.ts'
import { resolvePgTarget } from './pg-conn.ts'

/** 与 `WalnutAdminConstSafeUserId` 同源（ETL 派生的 v5 uuid，root / developer 账号） */
export const SAFE_USER_IDS: readonly string[] = [
  '7323c6ec-322f-588d-bb6a-81a768912c35',
  'fb053bc0-db73-559f-b01e-6d2f51b1d242',
] as const

const SAFE_USER_ID_SET = new Set(SAFE_USER_IDS.map(normalizeUuid))

function normalizeUuid(value: string): string {
  return value.replaceAll('-', '').toLowerCase()
}

export interface JunctionAuditOptions {
  envFile: string
  pgDbName?: string
}

/** 与 `db:credential-check` 同款参数面（只保留本命令需要的两个） */
export function parseJunctionAuditArgs(argv: readonly string[]): JunctionAuditOptions {
  const opts: JunctionAuditOptions = { envFile: '' }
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
      default:
        throw new PreconditionError(`未知参数 ${arg}（支持 --pg-db / --env-file）`)
    }
  }
  return opts
}

/** `sys_user_role × sys_user × sys_role` 的一行（只取审计需要的列） */
export interface JunctionAuditRow {
  userId: string
  userName: string | null
  userStatus: boolean | null
  userRealm: string | null
  roleId: string
  roleName: string | null
  roleStatus: boolean | null
}

export interface JunctionAuditResult {
  total: number
  suspicious: JunctionAuditRow[]
}

/** 普通账号挂 root/developer 才算遗留；内置 root/developer 账号自身不算 */
export function isSuspiciousRootJunction(row: JunctionAuditRow): boolean {
  if (row.roleName !== 'root' && row.roleName !== 'developer') {
    return false
  }
  return !SAFE_USER_ID_SET.has(normalizeUuid(row.userId))
}

export function classifyJunctionAuditRows(rows: readonly JunctionAuditRow[]): JunctionAuditResult {
  return {
    total: rows.length,
    suspicious: rows.filter(isSuspiciousRootJunction),
  }
}

/** 出表（纯函数，便于逐字断言；不输出任何可执行 SQL） */
export function formatJunctionAuditReport(rows: readonly JunctionAuditRow[]): string[] {
  const header = ['账号', 'userId', '角色', '用户状态', '角色状态', '建议']
  const body = rows.map((row) => [
    row.userName ?? '(未命名)',
    row.userId,
    row.roleName ?? '(已删除角色)',
    row.userStatus === false ? '停用' : '启用',
    row.roleStatus === false ? '停用' : '启用',
    '人工复核（本命令不写库）',
  ])
  const widths = header.map((_, column) =>
    Math.max(header[column]!.length, ...body.map((cells) => cells[column]!.length)),
  )
  const render = (cells: readonly string[]): string =>
    cells
      .map((cell, column) => (column === cells.length - 1 ? cell : cell.padEnd(widths[column]!)))
      .join('  ')
  const separator = widths.map((width) => '-'.repeat(width)).join('  ')
  return [render(header), separator, ...body.map(render)]
}

/** 命令行主体：只读查询 + 出表；有可疑行时以违规退出（0 行 = 通过） */
export async function main(): Promise<void> {
  const repoRoot = process.cwd()
  const opts = parseJunctionAuditArgs(process.argv.slice(2))
  const { target, envFile } = resolvePgTarget(
    repoRoot,
    opts.envFile === '' ? undefined : opts.envFile,
    opts.pgDbName,
  )

  out(`目标 PG 库：${target.database}（env：${envFile}；只读审计，不写库）`)

  const pg = new Client(target)
  await pg.connect()
  let rows: JunctionAuditRow[]
  try {
    const result = await pg.query<{
      user_id: string
      user_name: string | null
      user_status: boolean | null
      user_realm: string | null
      role_id: string
      role_name: string | null
      role_status: boolean | null
    }>(
      `SELECT u.id AS user_id, u.user_name, u.status AS user_status, u.realm AS user_realm,
              r.id AS role_id, r.role_name, r.status AS role_status
       FROM sys_user_role ur
       JOIN sys_user u ON u.id = ur.user_id
       JOIN sys_role r ON r.id = ur.role_id
       WHERE r.role_name IN ('root', 'developer')
       ORDER BY r.role_name, u.user_name NULLS LAST, u.id`,
    )
    rows = result.rows.map((row) => ({
      userId: row.user_id,
      userName: row.user_name,
      userStatus: row.user_status,
      userRealm: row.user_realm,
      roleId: row.role_id,
      roleName: row.role_name,
      roleStatus: row.role_status,
    }))
  } finally {
    await pg.end()
  }

  if (rows.length === 0) {
    line('ok', '没有任何 root/developer junction（无需复核）')
    return
  }

  for (const reportLine of formatJunctionAuditReport(rows)) out(reportLine)

  const { suspicious } = classifyJunctionAuditRows(rows)
  if (suspicious.length === 0) {
    line('ok', `root/developer junction 全部属于内置账号（${rows.length} 行）`)
    return
  }

  throw new ViolationError(
    `发现 ${suspicious.length} 行非内置账号的 root/developer junction（共 ${rows.length} 行 root/developer 绑定）。` +
      '本命令只读、不会删除任何数据；请人工复核上表后按权限 runbook 撤销绑定。',
  )
}

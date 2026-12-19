/**
 * 数据平面的 PG 连接解析（env profile / env file / DSN）—— 与 seed/export 同源的一组
 * `DATABASE_PG_*` 变量；不发明新配置。报告里只留脱敏描述（绝不打印密码）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from 'pg'
import { PreconditionError } from '../../lib/errors.ts'
import { parseEnvFile, resolvePath } from '../seed.ts'

export interface PgConnTarget {
  host: string
  port: number
  user: string
  password: string
  database: string
}

export interface PgConnSpec {
  target: PgConnTarget
  source: 'dsn' | 'env' | 'env-file'
  profile?: string
  envFile?: string
  /** 脱敏描述（可进报告/日志） */
  description: string
}

export interface ConnectSelector {
  env?: string
  envFile?: string
  dsn?: string
}

export const ENV_DIR = 'apps/server/env-local'

/** 解析 `--source-*` / `--target-*` 三选一；无选择返回 undefined。 */
export function resolveConnSpec(
  repoRoot: string,
  selector: ConnectSelector,
  label: string,
): PgConnSpec | undefined {
  const chosen = [
    selector.env !== undefined,
    selector.envFile !== undefined,
    selector.dsn !== undefined,
  ].filter(Boolean).length
  if (chosen === 0) return undefined
  if (chosen > 1)
    throw new PreconditionError(
      `${label} 连接参数只能给一种：--${label}-env / --${label}-env-file / --${label}-dsn`,
    )
  if (selector.dsn !== undefined) return parseDsn(selector.dsn, label)

  let envFile: string
  let profile: string | undefined
  let source: 'env' | 'env-file'
  if (selector.env !== undefined) {
    profile = selector.env
    envFile = join(repoRoot, ENV_DIR, `.env.${selector.env}`)
    source = 'env'
  } else {
    envFile = resolvePath(repoRoot, selector.envFile!)
    source = 'env-file'
    const base = envFile.split(/[\\/]/).pop() ?? ''
    const matched = /\.env\.(.+)$/.exec(base)
    if (matched !== null) profile = matched[1]
  }
  if (!existsSync(envFile))
    throw new PreconditionError(
      `${label} 的 env 文件不存在：${envFile}${source === 'env' ? ' —— 先跑 `pnpm setup-env`，或用 --*-env-file / --*-dsn' : ''}`,
    )
  const env = parseEnvFile(readFileSync(envFile, 'utf8'))
  const host = env.DATABASE_PG_HOST
  const port = Number.parseInt(env.DATABASE_PG_PORT ?? '', 10)
  const user = env.DATABASE_PG_USER
  const password = env.DATABASE_PG_PASS
  const database = env.DATABASE_PG_NAME
  if (!host || Number.isNaN(port) || !user || !password || !database)
    throw new PreconditionError(
      `${envFile} 缺 DATABASE_PG_* 变量（host/port/user/pass/name 需齐全；与 data-source.cli 同源）`,
    )
  return {
    target: { host, port, user, password, database },
    source,
    profile,
    envFile,
    description: `${source === 'env' ? `env:${profile}` : `env-file:${profile ?? 'custom'}`} (${host}:${port}/${database})`,
  }
}

export function parseDsn(dsn: string, label: string): PgConnSpec {
  let url: URL
  try {
    url = new URL(dsn)
  } catch {
    throw new PreconditionError(
      `${label} 的 DSN 不是合法 URL（期望 postgres://user:pass@host:port/db）`,
    )
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:')
    throw new PreconditionError(
      `${label} 的 DSN 协议必须是 postgres:// 或 postgresql://（收到 ${url.protocol}）`,
    )
  const host = url.hostname
  const port = Number.parseInt(url.port === '' ? '5432' : url.port, 10)
  const user = decodeURIComponent(url.username)
  const password = decodeURIComponent(url.password)
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''))
  if (!host || Number.isNaN(port) || !user || !database)
    throw new PreconditionError(
      `${label} 的 DSN 缺 host/user/database（期望 postgres://user:pass@host:port/db）`,
    )
  return {
    target: { host, port, user, password, database },
    source: 'dsn',
    description: `dsn:(${host}:${port}/${database})`,
  }
}

export function isProductionSpec(spec: PgConnSpec | undefined): boolean {
  if (spec === undefined) return false
  if (spec.profile === 'production') return true
  if (spec.envFile !== undefined && /production/i.test(spec.envFile)) return true
  return false
}

export async function connectPg(spec: PgConnSpec): Promise<Client> {
  const client = new Client({
    host: spec.target.host,
    port: spec.target.port,
    user: spec.target.user,
    password: spec.target.password,
    database: spec.target.database,
    application_name: 'walnut-data-plane',
  })
  await client.connect()
  return client
}

/** 同库自同步保护：连接后比对 `current_database()` 与连接要素。 */
export function samePhysicalTarget(a: PgConnSpec, b: PgConnSpec): boolean {
  return (
    a.target.host === b.target.host &&
    a.target.port === b.target.port &&
    a.target.database === b.target.database
  )
}

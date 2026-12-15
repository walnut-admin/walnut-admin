/**
 * **每轮都要重做**的运行时状态 —— 与「封板快照」互补的那一半。
 *
 * 封板（scripts/baseline.ts 的 seal）保存**库内数据**（迁移 / seed / admin 提升 root / CAP 放宽）；
 * 下面这些**不在 dump 里**，无论 restore 还是全量 prepare 每轮都必须重做：
 *
 * 1. `walnut_app` 角色与口令：集群级角色（pg_dump 不导）。全新集群（CI / 空卷）上角色不存在，
 *    baseline restore 必须在 pg_restore **之前**幂等建号（迁移同款 LOGIN/RLS 属性）并设固定口令；
 * 2. Redis 的应用设置缓存：库换了，键还留着上一轮的读数（例如 CAP 节流仍是旧的 4/60）。
 */
import type { Client } from 'pg'
import { createClient } from 'redis'
import { ServerCacheKey } from '../lib/server-consts.ts'
import {
  assertE2eRedisPort,
  E2E_PG_APP_PASS,
  E2E_PG_APP_USER,
  E2E_REDIS_HOST,
  E2E_REDIS_PASS,
  E2E_REDIS_PORT,
} from './env.ts'

function log(message: string): void {
  console.log(`[e2e/runtime-reset] ${message}`)
}

/** PostgreSQL 未加引号标识符的白名单（字母 / 下划线开头，后接字母 / 数字 / 下划线） */
const PG_IDENTIFIER_PATTERN = /^[a-z_]\w{0,62}$/i

/** SQL 标识符引用（常量角色名也先过白名单，再包双引号；无注入面但显式收口） */
function quoteIdentifier(identifier: string): string {
  if (!PG_IDENTIFIER_PATTERN.test(identifier)) {
    throw new Error(
      `[e2e/runtime-reset] 角色名 ${JSON.stringify(identifier)} 不是合法的 PostgreSQL 标识符`,
    )
  }
  return `"${identifier}"`
}

/** SQL 字符串字面量引用（标准 SQL 单引号双写） */
function quoteLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

/**
 * 确保运行时角色 `walnut_app` 存在并重置为本栈固定口令（幂等）。
 * 角色缺失（全新集群）时先 CREATE（与迁移同款 LOGIN/RLS 最小权限属性）——
 * 否则 baseline restore 的 pg_restore 会因 dump 里的 OWNER/GRANT 批量报角色不存在。
 * 口令与角色名来自 env 常量（无注入面），仍显式做标识符 / 字面量引用。
 */
export async function resetRuntimeRolePassword(client: Client): Promise<void> {
  const role = quoteIdentifier(E2E_PG_APP_USER)
  const password = quoteLiteral(E2E_PG_APP_PASS)

  const { rows } = await client.query<{ role_exists: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1) AS role_exists',
    [E2E_PG_APP_USER],
  )

  if (rows[0]?.role_exists !== true) {
    await client.query(
      `CREATE ROLE ${role} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD ${password}`,
    )
    log(`运行时角色 ${E2E_PG_APP_USER} 不存在 → 已创建（新集群 / baseline restore 前）`)
  }

  await client.query(`ALTER ROLE ${role} WITH LOGIN PASSWORD ${password}`)
  log(`已重置 ${E2E_PG_APP_USER} 口令（stage 启动不接受迁移里的开发引导密码）`)
}

/**
 * 清掉应用设置的 Redis 缓存（**只删这两个键，不 FLUSHDB** —— compose 里 FLUSH 已被禁用）。
 *
 * 键形对齐 apps/server/libs/const/src/app/cache.ts；服务端改键形时这里要同步。
 *
 */
export async function clearAppSettingCache(): Promise<void> {
  assertE2eRedisPort(E2E_REDIS_PORT)
  const redis = createClient({
    socket: { host: E2E_REDIS_HOST, port: E2E_REDIS_PORT },
    password: E2E_REDIS_PASS,
  })
  redis.on('error', () => {})
  try {
    await redis.connect()
    await redis.del([
      `${ServerCacheKey.PREFIX}_${ServerCacheKey.APP_SETTING}`,
      ServerCacheKey.APP_SETTING,
    ])
  } finally {
    await redis.quit().catch(() => {})
  }
  log('已清 Redis 应用设置缓存（WALNUT_CACHE_APP:SETTING / APP:SETTING）')
}

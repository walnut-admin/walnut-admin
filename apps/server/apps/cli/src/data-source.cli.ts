import * as fs from 'node:fs'
import * as path from 'node:path'
import * as process from 'node:process'

import { DataSource } from 'typeorm'

/**
 * TypeORM migration 专用 CLI 数据源（`migration:run` / `migration:revert` 的 `-d` 入口）。
 *
 * 与运行时 `WalnutPGConfigService` 同源：连接四要素读同一组 `DATABASE_PG_*`，但角色不同 ——
 * 本文件走 `DATABASE_PG_USER`（DDL 权限），运行时走 `DATABASE_PG_APP_USER`（受 RLS 约束），
 * 两通道分离是 RLS 生效前提；`synchronize: false`，schema 演进一律走迁移。
 * typeorm CLI 用 Node 原生类型剥离直接执行（无 Nest DI / dotenvx），所以用 `node:fs` 手动解析
 * env（与 `readEnvLocal` 同模式）；`process.cwd()` 定位，只应从 `apps/server/` 运行；语法只允许
 * 可剥离 TS（不用 enum / 参数属性 / 装饰器 / namespace）。
 */

function readEnvLocal(key: string): string {
  const env = process.env.NODE_ENV ?? 'development'
  const envPath = path.resolve(process.cwd(), 'env-local', `.env.${env}`)

  if (!fs.existsSync(envPath)) {
    throw new Error(
      `[data-source.cli] env file not found: ${envPath} (run \`pnpm setup-env\` first)`,
    )
  }

  const line = fs
    .readFileSync(envPath, 'utf-8')
    .split(/\r?\n/)
    .find((l) => l.startsWith(`${key}=`))

  if (line === undefined) {
    throw new Error(`[data-source.cli] missing ${key} in ${envPath}`)
  }

  return line.slice(key.length + 1).trim()
}

export default new DataSource({
  type: 'postgres',
  host: readEnvLocal('DATABASE_PG_HOST'),
  port: Number.parseInt(readEnvLocal('DATABASE_PG_PORT'), 10),
  username: readEnvLocal('DATABASE_PG_USER'),
  password: readEnvLocal('DATABASE_PG_PASS'),
  database: readEnvLocal('DATABASE_PG_NAME'),

  // B0a 子批：实体尚未注册（运行时行为零变化）；接线批次在此补全
  entities: [],

  // 手写迁移目录（与 phase2 第 6 节一致：migration 属于应用部署物，跟 api app 走）
  migrations: ['./apps/api/migrations/*.ts'],

  // 结构演进只经显式命令（migration:run），应用启动不自动跑迁移、更不自动同步
  synchronize: false,
  migrationsRun: false,

  logging: ['error'],
})

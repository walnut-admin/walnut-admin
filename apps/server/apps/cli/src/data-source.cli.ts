import * as fs from 'node:fs'
import * as path from 'node:path'
import * as process from 'node:process'

import { DataSource } from 'typeorm'

/**
 * TypeORM migration 专用 CLI 数据源（migration:run / migration:revert 的 -d 入口）。
 * 与运行时同源：连接四要素读 DATABASE_PG_*，但走 DATABASE_PG_USER（DDL）而非运行时 RLS 角色。
 * typeorm CLI 用 Node 原生类型剥离直接执行（无 Nest DI / dotenvx），故用 node:fs 手动解析 env；
 * process.cwd() 定位，只应从 apps/server/ 运行；语法只允许可剥离 TS（无 enum / 参数属性等）。
 * env 治理例外：本文件不能走 @walnut-server/* 别名，是唯一允许裸读 process.env.NODE_ENV
 * 的非配置层 CLI 入口（仅决定加载哪份 env-local，不承载业务配置）。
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

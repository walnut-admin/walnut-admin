import * as process from 'node:process'

import { integrationRunIdentity } from './integration.const'

/**
 * 集成测试 env 注入 —— 必须在任何 Nest 模块被加载前生效（setupFiles 的执行时机满足）。
 *
 * 为什么不依赖 vitest 的 `test.env`：这里需要的保证是「Nest 模块加载前值已在 `process.env`
 * 上」—— `libs/config/src/config.module.ts` 在**模块加载期**读 `process.env.NODE_ENV` 决定
 * 加载哪个 env 文件（vitest 默认把 NODE_ENV 设成 `test`，会导致 ConfigModule 去找不存在的
 * `.env.test`），`libs/config/src/modules/database.config.ts` 读 `process.env.DATABASE_NAME`
 * 决定 dbName。setupFiles 直接赋值拿到第一手保证，不赌 `test.env` 的注入位置与时机。
 *
 * 本轮的库名 / Redis 逻辑库 / 键前缀由 globalSetup 生成并写入 `process.env`；这里只读同一套
 * 身份并 fail-fast —— 两个进程各自生成会指向不同的库。**绝不回退到 dev 库名**。
 */
const identity = integrationRunIdentity()

process.env.NODE_ENV = 'development'
process.env.DATABASE_NAME = identity.databaseName
// PG 集成库：globalSetup 编程式跑 migration，运行时 PG DataSource（pg.config.ts 读
// DATABASE_PG_NAME）必须指向同一个库
process.env.DATABASE_PG_NAME = identity.databaseName

// Redis 隔离：独立逻辑库 + 本 run 唯一键前缀（app config 读 app.redis.db / app.cache.prefix）
process.env.APP_REDIS_DB = String(identity.redisDbIndex)
process.env.APP_CACHE_PREFIX = identity.cachePrefix

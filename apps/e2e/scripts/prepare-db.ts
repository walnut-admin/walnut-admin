/**
 * E2E 库准备：**advisory lock → DROP/CREATE walnut_e2e → 迁移 → seed → 提升 admin 为 root**。
 *
 * 为什么必须在 `playwright test` 之前跑（而不是 globalSetup）：Playwright 的 webServer
 * **先于** globalSetup 启动（官方已知顺序），而 webServer 里的后端一连库就会跑应用初始化
 * （TypeORM 实体 / RLS 连接）。库还不存在时它直接失败，Playwright 会当成「webServer 起不来」
 * 超时。所以建库 / 迁移 / seed 只能放在 `e2e` 脚本的第一段。
 *
 * 两套入口，同一段逻辑（{@link prepareDatabase}）：
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { Client } from 'pg'
import { Role, RoleMode } from '../lib/protocol/contract.ts'
import { ServerSettingKey } from '../lib/server-consts.ts'
import {
  ARTIFACT_DIR,
  assertE2eDatabase,
  assertE2ePgPort,
  AUTH_DIR,
  CREDENTIALS_FILE,
  E2E_ENV_FILE,
  E2E_PG_APP_PASS,
  E2E_PG_APP_USER,
  E2E_PG_DB,
  E2E_PG_HOST,
  E2E_PG_PASS,
  E2E_PG_PORT,
  E2E_PG_USER,
  E2E_REDIS_HOST,
  E2E_REDIS_PORT,
  parseEnvFile,
  REPO_ROOT,
  SERVER_E2E_ENV_FILE,
  SERVER_ROOT,
  SERVER_STAGE_ENV_FILE,
} from './env.ts'
import { E2ePreconditionError, reportFailure } from './failure.ts'
import {
  acquirePgLock,
  connectMaintenance,
  E2E_PG_LOCK_KEY,
  E2E_PROFILE_LOCK_KEY,
  releasePgLock,
} from './pg-lock.ts'
import { runPnpm } from './pnpm.ts'
import { clearAppSettingCache, resetRuntimeRolePassword } from './runtime-reset.ts'
import { STACK_PROFILE } from './stack-profiles.ts'

function log(message: string): void {
  console.log(`[e2e/prepare-db] ${message}`)
}

/**
 * 生成传给 typeorm CLI 的 env 文件：只放 DATABASE_PG_*（data-source.cli 只读这 5 个键）。
 * 写到 apps/server/env-local/.env.e2e 是**唯一可行**的通道 —— CLI 用 `process.cwd()/env-local`
 * 定位文件，没有 `--env-file` 参数。
 *
 */
function writeServerMigrationEnv(): void {
  const lines = [
    '# 由 apps/e2e/scripts/prepare-db.ts 生成（gitignored）：E2E 独立库的迁移通道。',
    '# 含数据库口令，勿提交、勿复制分享；迁移跑完即删（见 prepare-db.ts）。',
    `DATABASE_PG_HOST=${E2E_PG_HOST}`,
    `DATABASE_PG_PORT=${E2E_PG_PORT}`,
    `DATABASE_PG_USER=${E2E_PG_USER}`,
    `DATABASE_PG_PASS=${E2E_PG_PASS}`,
    `DATABASE_PG_NAME=${E2E_PG_DB}`,
    '',
  ]
  mkdirSync(`${SERVER_ROOT}/env-local`, { recursive: true })
  writeFileSync(SERVER_E2E_ENV_FILE, lines.join('\n'), { encoding: 'utf8', mode: 0o600 })
  log(`已写 ${SERVER_E2E_ENV_FILE}（含 DB 口令，0600；迁移结束即删）`)
}

/**
 * 生成 seed 的 env 文件：.env.stage 的**整份副本** + 独立库覆盖。
 *
 * 为什么整份拷贝而不是只写 DATABASE_PG_*：`db:seed:pg --admin` 还要从同一个文件读
 * AUTH_OPAQUE_SECRET —— 口令身份必须用后端实际使用的 OPAQUE 密钥生成，否则登录握手
 */
function writeSeedEnv(): void {
  assertE2eDatabase(E2E_PG_DB)
  assertE2ePgPort(E2E_PG_PORT)

  if (!existsSync(SERVER_STAGE_ENV_FILE)) {
    throw new E2ePreconditionError(
      `找不到 ${SERVER_STAGE_ENV_FILE} —— 先跑 \`pnpm setup-env\` 解密 apps/server/env-local/（需要根 .env.keys）`,
    )
  }

  const overrides: Record<string, string> = {
    DATABASE_PG_HOST: E2E_PG_HOST,
    DATABASE_PG_PORT: String(E2E_PG_PORT),
    DATABASE_PG_USER: E2E_PG_USER,
    DATABASE_PG_PASS: E2E_PG_PASS,
    DATABASE_PG_NAME: E2E_PG_DB,
    DATABASE_PG_APP_USER: E2E_PG_APP_USER,
    DATABASE_PG_APP_PASS: E2E_PG_APP_PASS,
    APP_REDIS_HOST: E2E_REDIS_HOST,
    APP_REDIS_PORT: String(E2E_REDIS_PORT),
  }

  const kept: string[] = []
  const written = new Set<string>()
  for (const raw of readFileSync(SERVER_STAGE_ENV_FILE, 'utf8').split(/\r?\n/)) {
    const key = raw.includes('=') ? raw.slice(0, raw.indexOf('=')).trim() : ''
    if (key in overrides) {
      if (!written.has(key)) {
        kept.push(`${key}=${overrides[key]}`)
        written.add(key)
      }
      continue
    }
    kept.push(raw)
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (!written.has(key)) {
      kept.push(`${key}=${value}`)
    }
  }

  mkdirSync(ARTIFACT_DIR, { recursive: true })
  writeFileSync(E2E_ENV_FILE, `${kept.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 })
  log(
    `已写 ${E2E_ENV_FILE}（.env.stage 副本 + 独立库覆盖；含 AUTH_OPAQUE_SECRET，gitignored，0600）`,
  )

  // 自检：覆盖真的写进去了（免得 seed 静默连到 dev）
  const parsed = parseEnvFile(readFileSync(E2E_ENV_FILE, 'utf8'))
  if (
    parsed.DATABASE_PG_NAME !== E2E_PG_DB ||
    Number.parseInt(parsed.DATABASE_PG_PORT ?? '') !== E2E_PG_PORT
  ) {
    throw new Error('生成的 seed env 指向了非 E2E 库 —— 覆盖失败，拒绝继续')
  }
  assertE2eDatabase(parsed.DATABASE_PG_NAME)
}

/**
 * 提升 admin 为 root（与 apps/server/apps/api/test/api/helpers/auth-login.ts 的
 * registerRootUserFixture 同一套判据，只是对象换成 seed 出来的 admin）：
 * - `role_mode='combinable'` + `current_role_id=<root>` ⇒ 有效角色是显式 `is_super` 的 super
 *   角色，permission / role guard 按 super 属性放行（不再依赖角色名短路）；
 */
async function promoteAdminToRoot(
  client: Client,
  userName: string,
): Promise<{ userId: string; roleId: string }> {
  const userRows = await client.query<{ id: string }>(
    'SELECT id FROM sys_user WHERE user_name = $1',
    [userName],
  )
  const userId = userRows.rows[0]?.id
  if (userId === undefined) {
    throw new Error(`seed 之后库里没有账号 ${userName}（seed 的 sys_user.json 应含 admin）`)
  }

  const roleRows = await client.query<{ id: string }>(
    'SELECT id FROM sys_role WHERE role_name = $1',
    [Role.ROOT],
  )
  const roleId = roleRows.rows[0]?.id
  if (roleId === undefined) {
    throw new Error('seed 之后库里没有 root 角色（sys_role.json 应有 role_name=root）')
  }

  await client.query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
  await client.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
    userId,
    roleId,
  ])
  await client.query(
    `UPDATE sys_user
        SET role_mode = $3, current_role_id = $2, mfa_setup = false, status = true
      WHERE id = $1`,
    [userId, roleId, RoleMode.COMBINE],
  )
  const menuResult = await client.query(
    'INSERT INTO sys_role_menu (role_id, menu_id) SELECT $1, id FROM sys_menu ON CONFLICT DO NOTHING',
    [roleId],
  )

  log(
    `admin → root 完成：user=${userId} role=${roleId}，补齐 sys_role_menu ${menuResult.rowCount ?? 0} 行`,
  )
  return { userId, roleId }
}

/**
 * CAP 在**本栈库**里的测试放宽（只改 Policy Center 权威表 `sys_policy_value`，不动源码，生产零影响）。
 *
 * 安全策略键的权威存储已从 `app_setting` 迁到 Policy Center（seed 只留 5 个前端键；
 * 迁移 179363 的 backfill 在旧库升级时才从 `app_setting` 回填，fresh 库没有行），所以 fresh E2E 库
 * 必须直接写 `sys_policy_value`。这里按 descriptor 默认值写全对象，仅放宽两项（不变量 9）：
 * `throttleLimit` 调大、`difficulty` 降到 2；其余字段保持 Policy Center `app.global.capjs.config`
 * descriptor 的默认值。`prepareDatabase` 每次 DROP/CREATE 库，因此正常路径是 INSERT；UPSERT 只是
 * 让重复调用也幂等。
 */
const E2E_CAPJS_CONFIG = {
  count: 10,
  size: 16,
  difficulty: 2,
  ttl: 3600,
  throttleLimit: 10000,
  throttleTtl: 60,
} as const

async function relaxCapForTests(client: Client): Promise<void> {
  const key = ServerSettingKey.APP_GLOBAL_CAPJS_CONFIG
  const result = await client.query(
    `INSERT INTO sys_policy_value (policy_key, value, version)
     VALUES ($1, $2::jsonb, 1)
     ON CONFLICT (policy_key) DO UPDATE
       SET value = EXCLUDED.value,
           version = sys_policy_value.version + 1,
           updated_at = now()`,
    [key, JSON.stringify(E2E_CAPJS_CONFIG)],
  )
  if ((result.rowCount ?? 0) < 1) {
    throw new Error(`未能写入 Policy Center ${key}（sys_policy_value）`)
  }
  log(
    `已放宽 Policy Center ${key}（sys_policy_value）：throttleLimit → 10000、difficulty → 2（仅本栈库；E2E 仍完整走 CAP 协议）`,
  )
}

/**
 * 重建 E2E 库并播好数据。**可复用**：`scripts/run.ts` 在持有 run 级锁时调它
 * （`lockHeld: true`），独立入口在文件末尾。
 *
 * 它产出的库是**封板快照的内容真源**（scripts/baseline.ts 的 seal 紧接着把它导出成基线）：
 */
export async function prepareDatabase(options: { lockHeld?: boolean } = {}): Promise<void> {
  assertE2eDatabase(E2E_PG_DB)
  assertE2ePgPort(E2E_PG_PORT)

  const started = Date.now()
  const password = `E2e-${randomBytes(12).toString('hex')}`
  writeServerMigrationEnv()
  writeSeedEnv()

  mkdirSync(AUTH_DIR, { recursive: true })
  mkdirSync(ARTIFACT_DIR, { recursive: true })

  const maintenance = await connectMaintenance()
  const ownsLock = options.lockHeld !== true

  try {
    if (ownsLock) {
      // 独立入口：与 run.ts 同一嵌套口径 —— 先全局锁（不变量 6），再 profile 锁
      await acquirePgLock(maintenance, E2E_PG_LOCK_KEY, 'global')
      if (E2E_PROFILE_LOCK_KEY !== E2E_PG_LOCK_KEY) {
        await acquirePgLock(maintenance, E2E_PROFILE_LOCK_KEY, `profile=${STACK_PROFILE.name}`)
      }
    }

    log(`DROP DATABASE IF EXISTS ${E2E_PG_DB} WITH (FORCE)`)
    await maintenance.query(`DROP DATABASE IF EXISTS "${E2E_PG_DB}" WITH (FORCE)`)
    log(`CREATE DATABASE ${E2E_PG_DB}`)
    await maintenance.query(`CREATE DATABASE "${E2E_PG_DB}"`)

    // 迁移：typeorm CLI 只读 env-local/.env.e2e（见 writeServerMigrationEnv）
    log('跑迁移（NODE_ENV=e2e → apps/server/env-local/.env.e2e）')
    try {
      runPnpm(
        ['run', 'migration:run'],
        SERVER_ROOT,
        { ...process.env, NODE_ENV: 'e2e' },
        'migration:run',
      )
    } finally {
      // 迁移通道文件含 DB 口令：一跑完（无论成败）就删，与 .e2e/e2e.env 同处置
      rmSync(SERVER_E2E_ENV_FILE, { force: true })
    }

    // seed：--env-file 指向整份拷贝（AUTH_OPAQUE_SECRET 必须与后端同源）。
    // 跑完立刻删掉这份含密钥的副本 —— 它唯一的消费者是 seed 自己。
    log('播 seed + 建 admin 口令身份（db:seed:pg --admin admin）')
    try {
      runPnpm(
        [
          'exec',
          'walnut-db-seed-pg',
          '--env-file',
          E2E_ENV_FILE,
          '--admin',
          'admin',
          '--password',
          password,
        ],
        REPO_ROOT,
        { ...process.env },
        'db:seed:pg --admin',
      )
    } finally {
      rmSync(E2E_ENV_FILE, { force: true })
    }

    const db = new Client({
      host: E2E_PG_HOST,
      port: E2E_PG_PORT,
      user: E2E_PG_USER,
      password: E2E_PG_PASS,
      database: E2E_PG_DB,
    })
    await db.connect()
    try {
      await promoteAdminToRoot(db, 'admin')
      await relaxCapForTests(db)
      // 运行时角色口令不在快照里（角色是集群级的），每轮由这里/restore 重置
      await resetRuntimeRolePassword(db)
    } finally {
      await db.end()
    }

    writeFileSync(
      CREDENTIALS_FILE,
      `${JSON.stringify({ userName: 'admin', password, totpSecret: '' }, null, 2)}\n`,
      { encoding: 'utf8', mode: 0o600 },
    )
    log(`已写 ${CREDENTIALS_FILE}（口令随机生成、0600；TOTP secret 由 stack.setup 绑定后补上）`)
    await clearAppSettingCache()
    log(
      `完成：库已重建、seed 已播、admin 已提升为 root、CAP 已放宽（节流 + 难度；全量 prepare 耗时 ${((Date.now() - started) / 1000).toFixed(1)}s）`,
    )
  } finally {
    // seed env 含 AUTH_OPAQUE_SECRET、迁移 env 含 DB 口令：正常路径下各自一结束就删了，
    // 这里是异常路径（提前抛错）的兜底 —— 不让这两份副本在盘上多留一轮。
    rmSync(E2E_ENV_FILE, { force: true })
    rmSync(SERVER_E2E_ENV_FILE, { force: true })
    if (ownsLock) {
      if (E2E_PROFILE_LOCK_KEY !== E2E_PG_LOCK_KEY) {
        await releasePgLock(maintenance, E2E_PROFILE_LOCK_KEY)
      }
      await releasePgLock(maintenance, E2E_PG_LOCK_KEY)
    }
    await maintenance.end().catch(() => {})
  }
}

/** 独立入口才跑（`scripts/run.ts` 会 import 本文件的 prepareDatabase，不能连带着执行一次） */
const invokedDirectly =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) {
  prepareDatabase().catch((error: unknown) => {
    process.exitCode = reportFailure('e2e/prepare-db', error)
  })
}

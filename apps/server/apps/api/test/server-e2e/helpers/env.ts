import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

/**
 * 真实 server e2e 的 env 通道：自己解析 `env-local/.env.development` 并显式注入子进程。
 * 原因：子进程必须从 `apps/server` 启动（ConfigModule 用 cwd 定位 env），而我们把
 * `NODE_ENV` 覆盖成 `test`（该 env 文件不存在）⇒ 必须由调用方把开发 env 的值送进去。
 * 不写任何 env 副本到磁盘；解析结果只在内存里使用，日志只打印键名。
 */

export interface ServerEnvFile {
  path: string
  values: Record<string, string>
}

/** 从 `apps/server` 读 env-local/.env.development */
export function readServerEnvFile(serverRoot: string = process.cwd()): ServerEnvFile {
  const envPath = path.resolve(serverRoot, 'env-local', '.env.development')

  if (!existsSync(envPath)) {
    throw new Error(
      `[server-e2e] 找不到 ${envPath} —— 先跑 \`pnpm setup-env\` 解密 env-local/（需要根 .env.keys）`,
    )
  }

  const values: Record<string, string> = {}
  for (const raw of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#') || !line.includes('=')) {
      continue
    }

    const index = line.indexOf('=')
    const key = line.slice(0, index).trim()
    if (key === '') {
      continue
    }

    let value = line.slice(index + 1).trim()
    if (value.length >= 2 && /^(['"]).*\1$/.test(value)) {
      value = value.slice(1, -1)
    }
    values[key] = value
  }

  return { path: envPath, values }
}

export function requireEnvValue(values: Record<string, string>, key: string): string {
  const value = values[key]
  if (value === undefined || value === '') {
    throw new Error(`[server-e2e] env-local/.env.development 缺少 ${key}`)
  }
  return value
}

export interface ServerChildEnvOptions {
  values: Record<string, string>
  databaseName: string
  port: number
  socketPort: number
  redisDbIndex: number
  cachePrefix: string
  /** 追加在基础 env 之上的覆盖（测试专用开关） */
  extra?: Record<string, string>
  /** 进程级 env（通常是 process.env）作为底座，保证 PATH / NODE_OPTIONS 等可用 */
  base?: NodeJS.ProcessEnv
}

/**
 * 构造子进程 env。优先级：`base`（process.env）→ env-local 值 → 测试覆盖 → `extra`。
 * env-local 覆盖 `process.env` 是有意为之：shell 里可能残留别的 DATABASE_PG_*。
 */
export function buildServerChildEnv(options: ServerChildEnvOptions): NodeJS.ProcessEnv {
  return {
    ...(options.base ?? process.env),
    ...options.values,

    // ConfigModule 会去找 env-local/.env.test；该文件不存在时退回 process.env（上面的值已注入）。
    // `NODE_ENV` 的类型被 libs/types 收窄成 dev|stage|prod；test 是刻意选择的「非生产形态」
    // （cookie 无 __Host-/__Secure- 前缀、文档挂载与 dev 同口径），只存在于本套测试进程。
    NODE_ENV: 'test' as unknown as NodeJS.ProcessEnv['NODE_ENV'],

    // 真实监听端口（APP_PORT 是 app.config 的读取键，不是 PORT）
    APP_PORT: String(options.port),

    // socket.io 用独立端口；不覆盖会与 dev 的 SOCKET_SERVER_PORT 撞车
    SOCKET_SERVER_PORT: String(options.socketPort),

    // PG：库名切到本轮测试库；管理角色 / 运行时角色沿用 env-local（同一 PG 集群）
    DATABASE_PG_NAME: options.databaseName,

    // Redis：租到的逻辑库 + 本轮唯一键前缀（禁止落到 DB 0）
    APP_REDIS_DB: String(options.redisDbIndex),
    APP_CACHE_PREFIX: options.cachePrefix,

    // 直连测试（无反向代理）：trust proxy 跳数按 0 处理，避免把 XFF 当成真实来源
    APP_TRUST_PROXY_HOPS: '0',

    // 确定性启动：不跑 cron / bootstrap 预热（它们不属于本套的验证目标，且会引入后台写入）。
    // 真实部署默认跑；这里只隔离测试进程的副作用，不改生产逻辑。
    WORKER_STANDALONE: 'true',
    WALNUT_ADMIN_BOOTSTRAP_TASKS: 'off',

    ...options.extra,
  }
}

/** 需要从日志里抹掉的值：键名命中密钥语义的 env 值 + 调用方追加的临时 secret */
export function collectSecretValues(
  values: Record<string, string>,
  extraSecrets: readonly string[] = [],
): string[] {
  const secretKeyPattern =
    /(?:PASS|PASSWORD|SECRET|PRIVATE|TOKEN|SALT|CLIENTSECRET|ENCRYPTION_KEY)$/i

  const secrets = Object.entries(values)
    .filter(([key]) => secretKeyPattern.test(key))
    .map(([, value]) => value)
    .filter((value) => value.length >= 4)

  return [...new Set([...secrets, ...extraSecrets.filter((value) => value.length >= 4)])]
}

/**
 * 脱敏一段子进程输出：先精确替换已知 secret 值，再兜住常见形态
 * （`password=…` / Bearer / Cookie / PG URL / JWT）与超长 hex 串。
 */
export function redactText(text: string, secretValues: readonly string[] = []): string {
  let redacted = text

  for (const secret of [...secretValues].sort((a, b) => b.length - a.length)) {
    if (secret.length < 4) {
      continue
    }
    redacted = redacted.split(secret).join('<redacted>')
  }

  return redacted
    .replace(
      /\b(password|passwd|pass|secret|token|salt|cookie|authorization)\s*[=:]\s*[^\s,;&]+/gi,
      '$1=<redacted>',
    )
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, 'postgres://<redacted>')
    .replace(/\bBearer\s+[\w.~+/=-]+/g, 'Bearer <redacted>')
    .replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}\b/g, '<redacted-jwt>')
    .replace(/\b[A-F0-9]{64,}\b/gi, '<redacted-hex>')
}

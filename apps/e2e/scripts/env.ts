/**
 * 全链路 E2E 的**唯一环境真源**：端口 / URL / 库名 / 凭据 / cookie 名派生 / 安全闸。
 *
 * 为什么要集中：prepare-db（重建库）、static-server（反代目标）、stack-info（写栈信息）、
 * playwright.config（webServer / baseURL）与 spec 里的 PG / Redis 断言都读这几个值。
 * 任何一处手抄都会漂移，而漂移的症状是「连到了 dev 库」或「代理指到了 dev 后端」——
 * 两种都是**不可接受**的事故（本机同时跑着 dev 栈）。
 *
 * **profile 化（Phase A）**：库名 / 三个端口 / 基线目录 / 锁 key / IP 段全部从
 */
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WalnutAdminConstCookieKeys } from '../lib/protocol/contract.ts'
import { E2ePreconditionError } from './failure.ts'
import { E2E_DATABASE_PATTERN, STACK_PROFILE } from './stack-profiles.ts'

/** `apps/e2e` 的绝对路径（本文件在 scripts/ 下） */
export const E2E_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
/**
 * Playwright 的产物目录（`playwright.config.ts` 的 `outputDir`）。
 *
 * 放这里而不是只写在 config 里：backend 日志包装脚本（`scripts/start-backend.ts`）、
 * CI 的 artifact 上传路径与 `redact-log.ts` 的兜底脱敏都指同一处 —— 三处各写一遍迟早漂移。
 * 目录 gitignored；其中只有 junit / json / 脱敏后的 backend.log 允许上传（见 apps/e2e/AGENTS.md 不变量 8）。
 */
export const TEST_RESULTS_DIR = path.join(E2E_ROOT, 'test-results')
/** 仓库根（D:/walnut-admin/walnut-admin） */
export const REPO_ROOT = path.resolve(E2E_ROOT, '../..')
/** 后端包根 —— 后端的 env 与 dist-stage 都以它为 cwd */
export const SERVER_ROOT = path.join(REPO_ROOT, 'apps/server')
/** 前端 stage 产物目录（static-server 伺服的根） */
export const ADMIN_DIST_DIR = path.join(REPO_ROOT, 'apps/admin/dist-staging')
/** 前端 stage 入口文件（preflight 的存在性判据 / stack-info 的新鲜度读数） */
export const ADMIN_INDEX_FILE = path.join(ADMIN_DIST_DIR, 'index.html')
/** 后端 stage 产物目录（webServer 用 `pnpm run start:stage` 跑它） */
export const SERVER_DIST_DIR = path.join(SERVER_ROOT, 'dist-stage')
/** 后端 stage 入口文件（同上；路径形态由 apps/server 的 build:stage 产出决定） */
export const SERVER_MAIN_FILE = path.join(SERVER_DIST_DIR, 'apps/api/src/main.js')
/**
 * `@walnut/utils` 的 CJS 产物（`pnpm build` 产出）。
 *
 * 判据来自 `lib/protocol/sign-raw.ts` 的 `require('@walnut/utils/sign-raw')`：该包
 * `exports.require` 指向 `dist/*.cjs`。E2E 的 Node 原生执行腿消费的是它与后端**同一份**产物，
 * 缺了它 webServer 启动时才会报模块找不到（Playwright 表现为 180s 超时）—— preflight 要把
 * 这类失败提前成退出码 2。
 *
 * 同名 ESM 产物（`dist/sign-raw.js`，`exports.import`）也在， 起由 server 的 ESM 侧消费；
 */
export const UTILS_SIGN_RAW_DIST_FILE = path.join(
  REPO_ROOT,
  'packages/platform-any/utils-core/dist/sign-raw.cjs',
)
/** `@walnut/contract` 的 CJS 产物（`lib/protocol/contract.ts` 的 require 消费；同名 ESM `dist/index.js` 供 server 的 import 消费，同上） */
export const CONTRACT_DIST_FILE = path.join(
  REPO_ROOT,
  'packages/platform-any/contract/dist/index.cjs',
)
/** `@walnut/sign-sdk/protocol` 的 ESM 产物：server runtime（session-key / sign guard）直接 import */
export const SIGN_SDK_PROTOCOL_DIST_FILE = path.join(
  REPO_ROOT,
  'packages/platform-any/sdk/sign/dist/protocol.js',
)
/** `@walnut/crypto-sdk/p256` 的 ESM 产物：server runtime（session-key / preauth-key）直接 import */
export const CRYPTO_SDK_P256_DIST_FILE = path.join(
  REPO_ROOT,
  'packages/platform-any/sdk/crypto/dist/p256/index.js',
)

/** 运行态目录：凭据（gitignored）与栈信息；命名 profile 各用子目录（default 保持 `.e2e` / `.auth`） */
export const AUTH_DIR = path.join(E2E_ROOT, STACK_PROFILE.authDir)
export const ARTIFACT_DIR = path.join(E2E_ROOT, STACK_PROFILE.artifactDir)
/** prepare-db 写给 seed 的 env 文件（= .env.stage 的副本 + 独立库覆盖；seed 之后即删） */
export const E2E_ENV_FILE = path.join(ARTIFACT_DIR, 'e2e.env')
/**
 * prepare-db 写给 typeorm CLI 的 env 文件（apps/server/env-local/.env.e2e，gitignored）。
 *
 * **固定路径**：CLI 用 `process.cwd()/env-local` 定位、没有 `--env-file` 参数，文件里也没有
 * profile 名的位置 —— 所以同一个 checkout 上不能并发两个 profile 的 prepare。本地由
 * `run.ts` 的全局锁串行；CI 每个 job 独立 checkout，没有冲突。别在 profile 化的名义下
 * 猜 CLI 的其它路径。
 */
export const SERVER_E2E_ENV_FILE = path.join(SERVER_ROOT, 'env-local/.env.e2e')
/** 账号凭据 + TOTP secret（stack.setup 写入；所有 spec 只读；0600） */
export const CREDENTIALS_FILE = path.join(AUTH_DIR, 'credentials.json')
/** 本轮栈信息 */
export const STACK_INFO_FILE = path.join(ARTIFACT_DIR, 'stack.json')
/**
 * D4a 桌面一键登录的服务端摘要签名密钥（**仅 E2E 测试栈**，gitignored）。
 *
 * `.env.stage` 不含 `DESKTOP_SUMMARY_PRIVATE_KEY`（生产由部署注入）；而设备 intent
 * 所有入口在摘要密钥缺失时按开关关闭处理（50301），所以测试栈必须在启动后端前补一把
 * 一次性 Ed25519 密钥。主进程（playwright config）生成后落盘，spec 读同一份公钥验签；
 * 值不打印、不入报告。
 */
export const DESKTOP_SUMMARY_KEY_FILE = path.join(ARTIFACT_DIR, 'desktop-summary-key.json')

export interface DesktopSummaryKeyPair {
  /** PKCS#8 DER 的 base64url（给后端 env `DESKTOP_SUMMARY_PRIVATE_KEY`） */
  privateKey: string
  /** Ed25519 原始公钥 JWK x（base64url；spec 验签用） */
  publicKey: string
}

let cachedDesktopSummaryKeyPair: DesktopSummaryKeyPair | null = null

/** 读取（首次生成）当前 profile 的测试栈摘要签名密钥 */
export function ensureDesktopSummaryKeyPair(): DesktopSummaryKeyPair {
  if (cachedDesktopSummaryKeyPair !== null) {
    return cachedDesktopSummaryKeyPair
  }

  const readExisting = (): DesktopSummaryKeyPair | null => {
    if (!existsSync(DESKTOP_SUMMARY_KEY_FILE)) {
      return null
    }
    try {
      const parsed = JSON.parse(readFileSync(DESKTOP_SUMMARY_KEY_FILE, 'utf8')) as Partial<
        Record<keyof DesktopSummaryKeyPair, unknown>
      >
      if (
        typeof parsed.privateKey === 'string' &&
        parsed.privateKey !== '' &&
        typeof parsed.publicKey === 'string' &&
        parsed.publicKey !== ''
      ) {
        return { privateKey: parsed.privateKey, publicKey: parsed.publicKey }
      }
    } catch {
      // 损坏的旧文件按不存在处理，下面重新生成
    }
    return null
  }

  const existing = readExisting()
  if (existing !== null) {
    cachedDesktopSummaryKeyPair = existing
    return existing
  }

  const pair = generateKeyPairSync('ed25519')
  const privateKey = pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')
  const publicKey = (pair.publicKey.export({ format: 'jwk' }) as { x?: string }).x ?? ''
  if (publicKey === '') {
    throw new Error('[e2e/env] 生成 Ed25519 摘要密钥失败：JWK 缺 x')
  }

  mkdirSync(ARTIFACT_DIR, { recursive: true })
  const generated: DesktopSummaryKeyPair = { privateKey, publicKey }
  try {
    writeFileSync(DESKTOP_SUMMARY_KEY_FILE, `${JSON.stringify(generated)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    })
  } catch (error) {
    // 并发生成（两个进程同时首次加载）时以先落盘的那份为准，保证后端与 spec 同钥
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      const raced = readExisting()
      if (raced !== null) {
        cachedDesktopSummaryKeyPair = raced
        return raced
      }
    }
    throw error
  }

  cachedDesktopSummaryKeyPair = generated
  return generated
}
/**
 * 基线的三个文件。
 *
 * 定义在 env.ts（而不是 scripts/baseline.ts）的原因：**测试进程也要读封板清单**——
 * `tests/fixtures.ts` 在失败现场 attach 它的一份只读投影，而让 fixture import baseline.ts
 * 会把 pg / redis / prepare-db 整条依赖链拖进每个 worker。路径是「环境事实」，与
 * 「怎么 dump / restore」分开放更干净。
 */
export const BASELINE_DUMP_FILE = path.join(ARTIFACT_DIR, 'baseline.dump')
/** 封板清单（字段含义见 scripts/baseline.ts 的 BaselineManifest） */
export const BASELINE_MANIFEST_FILE = path.join(ARTIFACT_DIR, 'baseline.manifest.json')
/** 封板时的 admin 口令（0600） */
export const BASELINE_CREDENTIALS_FILE = path.join(ARTIFACT_DIR, 'baseline.credentials.json')

// ─── 独立栈（绝不指向 dev 的 5432 / 6379 / 3000 / 3100）──────────────────────────
export const E2E_PG_HOST = '127.0.0.1'
/** 独立 PG 端口（compose 里 5433:5432）；**所有 profile 共用同一个实例**，隔离靠库名与 IP 段 */
export const E2E_PG_PORT = 5433
/** 管理通道角色（迁移 / seed / 断言；superuser 语义） */
export const E2E_PG_USER = 'walnut'
export const E2E_PG_PASS = 'e2e_dev_only'
/** 当前 profile 的独立库名 —— 安全闸的判据之一（形态正则 + 逐字相等） */
export const E2E_PG_DB = STACK_PROFILE.database
/** 运行时角色（RLS：迁移会 CREATE ROLE ... PASSWORD；prepare-db 之后改成下面这个值） */
export const E2E_PG_APP_USER = 'walnut_app'
export const E2E_PG_APP_PASS = 'walnut_app_e2e_only'

export const E2E_REDIS_HOST = '127.0.0.1'
/** 独立 Redis 端口（compose 里 6380:6379）；所有 profile 共用（不加前缀 / 不换逻辑库，见 stack-profiles.ts） */
export const E2E_REDIS_PORT = 6380
export const E2E_REDIS_PASS = 'e2e_redis_only'

/** 后端（dist-stage + NODE_ENV=stage）；profile 决定端口（default 3001，smoke/risk/network 3101–3103） */
export const BACKEND_PORT = STACK_PROFILE.backendPort
export const BACKEND_ORIGIN = `http://127.0.0.1:${BACKEND_PORT}`
/** 后端自己的 socket.io 监听端口（见 .env.stage 的 SOCKET_SERVER_PORT；E2E 也换一个） */
export const SOCKET_PORT = STACK_PROFILE.socketPort
/** 测试静态代理（伺服 dist-staging + /api /socket 反代） */
export const WEB_PORT = STACK_PROFILE.webPort
export const WEB_ORIGIN = `http://127.0.0.1:${WEB_PORT}`
/**
 * WebAuthn 用例专用的浏览器 origin —— 主机名必须是 **hostname**，不能是 IP。
 *
 * Chrome 的 RP ID 校验比 WebAuthn 规范的「等于 effective domain」更严：`127.0.0.1` 会被
 * 判成 `SecurityError: 127.0.0.1 is an invalid domain`（实测），浏览器在
 * 调 authenticator 之前就拒了。`localhost` 是唯一既能被 RP ID 接受、又在 http 下算
 * secure context 的名字（WebAuthn 要求安全上下文）。
 *
 * 静态代理监听 127.0.0.1，Windows / Linux 的 `localhost` 会先试 ::1 再回落 IPv4，
 */
export const WEBAUTHN_WEB_ORIGIN = `http://localhost:${WEB_PORT}`

/** 与后端 .env.stage 同源的 API 前缀 / 版本（`/w/v1`） */
export const API_PREFIX = 'w'
export const API_VERSION = '1'
/** 浏览器侧 API 根（dist-staging 的 VITE_PROXY 把 /api 指到这里，代理再改写到 /w/v1） */
export const WEB_API_BASE = `${WEB_ORIGIN}/api`
/** 后端 API 根（代理目标） */
export const BACKEND_API_BASE = `${BACKEND_ORIGIN}/${API_PREFIX}/v${API_VERSION}`

/**
 * stage 形态的 cookie 名（`libs/const/src/app/cookie.ts` 的 getSafeCookieKey：dev 有 __Host-、
 * prod 有 __Secure-，**stage 无前缀**）。E2E 后端固定 NODE_ENV=stage ⇒ 就是基名。
 * 基名与后端同源：`@walnut/contract` 的 `WalnutAdminConstCookieKeys`（见 lib/protocol/contract.ts）。
 */
export const DEVICE_COOKIE_NAME = WalnutAdminConstCookieKeys.DEVICE_ID
export const CAPJS_COOKIE_NAME = WalnutAdminConstCookieKeys.CAPJS_TOKEN
export const RT_JTI_COOKIE_NAME = WalnutAdminConstCookieKeys.RT_JTI

/**
 * 真实 Chrome UA 的**唯一真源**在 lib/protocol/sign.ts（`SIGN_USER_AGENT`）——
 * 协议客户端的签名原文与 Playwright context 的 userAgent 必须逐字一致，
 * 所以这里不再抄第二份，只在 playwright.config.ts 里 import 那个常量。
 */

/**
 * 安全闸：目标库必须**同时**满足两条 ——
 * 1. 形态是 `walnut_e2e` 或 `walnut_e2e_<小写字母>`（挡住 dev 库 `walnut_pg` 与注入形态）；
 * 2. 逐字等于**当前 profile** 的库名（挡住 `walnut_e2e_foo` 这类拼错、以及把 risk 的库名塞给
 *    smoke 的误配）。
 */
export function assertE2eDatabase(database: string): void {
  if (!E2E_DATABASE_PATTERN.test(database)) {
    throw new E2ePreconditionError(
      `[e2e/safety] 拒绝对库 \`${database}\` 执行破坏性操作：库名形态必须是 \`walnut_e2e\` 或 \`walnut_e2e_<小写>\`。` +
        '（dev 的 walnut_pg 与本栈共用一套脚本的话，任何一次误跑都会清掉开发数据）',
    )
  }
  if (database !== E2E_PG_DB) {
    throw new E2ePreconditionError(
      `[e2e/safety] 拒绝对库 \`${database}\` 执行破坏性操作：当前 profile \`${STACK_PROFILE.name}\` 只允许 \`${E2E_PG_DB}\`。` +
        `\n  换 profile 用 E2E_STACK_PROFILE=${STACK_PROFILE.name}（或不设 = default）；不要手工改库名。`,
    )
  }
}

/** 安全闸：PG 端口必须是独立栈的 5433（同 {@link assertE2eDatabase} 的口径：常量实参时是机械标记） */
export function assertE2ePgPort(port: number): void {
  if (port !== E2E_PG_PORT) {
    throw new Error(
      `[e2e/safety] 拒绝在 PG 端口 ${port} 上跑 E2E：只允许 ${E2E_PG_PORT}（dev 是 5432）`,
    )
  }
}

/** 安全闸：Redis 端口必须是独立栈的 6380（同 {@link assertE2eDatabase} 的口径：常量实参时是机械标记） */
export function assertE2eRedisPort(port: number): void {
  if (port !== E2E_REDIS_PORT) {
    throw new Error(
      `[e2e/safety] 拒绝在 Redis 端口 ${port} 上跑 E2E：只允许 ${E2E_REDIS_PORT}（dev 是 6379）`,
    )
  }
}

/** 简单 env 文件解析（与 tooling/scripts/src/db/seed.ts 的 parseEnvFile 同口径） */
export function parseEnvFile(text: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    const lineText = raw.trim()
    if (lineText === '' || lineText.startsWith('#')) continue
    const eq = lineText.indexOf('=')
    if (eq <= 0) continue
    const key = lineText.slice(0, eq).trim()
    let value = lineText.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    )
      value = value.slice(1, -1)
    env[key] = value
  }
  return env
}

/** 后端 stage env 文件（`apps/server/env-local/.env.stage`）—— OPAQUE / cookie 密钥的唯一来源 */
export const SERVER_STAGE_ENV_FILE = path.join(SERVER_ROOT, 'env-local/.env.stage')

/**
 * 读后端 stage env（缺文件时按**前置条件**报错：先跑 `pnpm setup-env`，进程退 2）。
 */
export function readServerStageEnv(): Record<string, string> {
  if (!existsSync(SERVER_STAGE_ENV_FILE)) {
    throw new E2ePreconditionError(
      `[e2e] 找不到 ${SERVER_STAGE_ENV_FILE} —— 先跑 \`pnpm setup-env\` 解密 env-local/（需要根 .env.keys）`,
    )
  }
  return parseEnvFile(readFileSync(SERVER_STAGE_ENV_FILE, 'utf8'))
}

/**
 * 服务端 **cookie 签名密钥**（`APP_COOKIE_SECRET`）。
 *
 * ⑤：该值已换成**不含 `#`** 的高熵十六进制串，`parseEnvFile` 与 dotenv
 * （@nestjs/config，未加引号时在第一个 `#` 处截断）读到的是**同一个值** —— 这条
 */
export function readServerCookieSecret(): string {
  const value = readServerStageEnv().APP_COOKIE_SECRET
  if (value === undefined || value === '') {
    throw new E2ePreconditionError('[e2e] .env.stage 缺 APP_COOKIE_SECRET（cookie 签名密钥）')
  }
  return value
}

/**
 * 注入给后端进程的 env 覆盖：**只覆盖连接目标与端口**，OPAQUE / cookie / JWT 等根密钥
 * 仍取 .env.stage 的那一份（前端构建内嵌的 OPAQUE 公钥与它同源，换一份就登录不上）。
 *
 * 为什么靠进程 env 而不是再写一份 stage env：`@nestjs/config` 的 env 文件加载**不覆盖**
 */
export function backendEnvOverrides(): Record<string, string> {
  return {
    DATABASE_PG_HOST: E2E_PG_HOST,
    DATABASE_PG_PORT: String(E2E_PG_PORT),
    DATABASE_PG_USER: E2E_PG_USER,
    DATABASE_PG_PASS: E2E_PG_PASS,
    DATABASE_PG_NAME: E2E_PG_DB,
    DATABASE_PG_APP_USER: E2E_PG_APP_USER,
    DATABASE_PG_APP_PASS: E2E_PG_APP_PASS,
    APP_REDIS_HOST: E2E_REDIS_HOST,
    APP_REDIS_PORT: String(E2E_REDIS_PORT),
    APP_REDIS_PASS: E2E_REDIS_PASS,
    APP_PORT: String(BACKEND_PORT),
    SOCKET_SERVER_PORT: String(SOCKET_PORT),
    // 限流放宽：ThrottlerGuard 按 req.realIp 计数（内存态），E2E 所有流量都来自 127.0.0.1
    // 同一个桶；整套用例分钟级几十次登录 + 每页几十个请求，120/60s 的缺省会在一两分钟后
    // 把后续用例全变成 42900（/not-allowed?type=tooManyRequests）。这是**测试栈**的配置，
    APP_THROTTLE_TTL: '60',
    APP_THROTTLE_LIMIT: '100000',
    // WebAuthn 的 RP 口径必须与**浏览器实际 origin** 逐字一致：
    // - `AUTH_WEBAUTHN_ORIGIN` 是服务端 verify 时比对的 expectedOrigin；
    // - `AUTH_WEBAUTHN_RPID` 还必须等于页面 host（浏览器在 credentials.create/get 前自己先校验）。
    AUTH_WEBAUTHN_RPID: 'localhost',
    AUTH_WEBAUTHN_ORIGIN: WEBAUTHN_WEB_ORIGIN,
    // 静态代理会把 Host 改写成上游 `127.0.0.1:<backendPort>`，于是浏览器 Origin
    // （`http://127.0.0.1:<webPort>`）与后端看到的 same-origin 不一致 —— AuthRequestOriginGuard
    // 靠 CORS 白名单放行本 profile 的页面源（dev 内置白名单只列了 4173，命名 profile 会 40000）。
    APP_CORS_ALLOW_ORIGINS: `${WEB_ORIGIN},${WEBAUTHN_WEB_ORIGIN}`,
    // D4a 桌面一键登录：`.env.stage` 没有这把摘要私钥，测试栈在启动后端前生成一次性密钥
    // （缺失时设备 intent 全部 50301）。spec 用同一文件的公钥验签。
    DESKTOP_SUMMARY_PRIVATE_KEY: ensureDesktopSummaryKeyPair().privateKey,
  }
}

export interface StackCredentials {
  userName: string
  password: string
  /** TOTP secret（bind 时由服务端返回；auth.setup / spec 用它现算 6 位码） */
  totpSecret: string
}

/** 读 stack.setup 写下的账号凭据（不存在时抛，提示先跑 setup 项目） */
export function readCredentials(): StackCredentials {
  if (!existsSync(CREDENTIALS_FILE)) {
    throw new Error(
      `[e2e] 找不到 ${CREDENTIALS_FILE} —— 先用 \`pnpm --filter @walnut/e2e e2e\` 跑一遍（stack-setup 会绑定 TOTP 并写入）`,
    )
  }
  return JSON.parse(readFileSync(CREDENTIALS_FILE, 'utf8')) as StackCredentials
}

import { createHash } from 'node:crypto'

/**
 * app realm 账号密码（B4，无 WASM）的存储 / KDF / 限流常量。
 *
 * 存储落在 `sys_user_identity`：`type='password'`、`purpose='login'`，
 * `metadata.format` 区分 app Argon2id 与 admin OPAQUE registration record。
 * `value` 仍是 AES-GCM 密文，解密后是 `IAppPasswordHashPayload` 的 JSON。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §9.3
 */

/** password identity 的格式标记（覆盖保护：只覆盖同格式行，绝不覆盖 admin OPAQUE） */
export const APP_PASSWORD_IDENTITY_FORMAT = 'app-password-v1'

/** Argon2id 参数（OWASP 首选；参数写进哈希串，后续升级可逐行识别） */
export const APP_PASSWORD_KDF = {
  algo: 'argon2id',
  /** 内存 64 MiB（单位 KiB，@node-rs/argon2 的 memoryCost） */
  memoryCost: 64 * 1024,
  /** 迭代 3 轮 */
  timeCost: 3,
  /** 并行度 1 */
  parallelism: 1,
  /** 输出 32 字节 */
  outputLen: 32,
  /** 盐 16 字节 */
  saltLength: 16,
} as const

/** 口令策略：8–128 个字符（NFKC 归一后长度） */
export const APP_PASSWORD_MIN_LENGTH = 8
export const APP_PASSWORD_MAX_LENGTH = 128

/**
 * 失败限流：标识 + IP / 设备 / 标识全局，三档都按 10 次 / 15 分钟；
 * 达到阈值后锁 15 分钟（42901，`retryAfterSec` 同 TTL）。
 * 计数必须在 KDF 之前读 —— 64 MiB × 3 轮的 KDF 本身就是 CPU DoS 入口。
 */
export const APP_PASSWORD_FAILURE_LIMIT = 10
export const APP_PASSWORD_FAILURE_WINDOW_SECONDS = 15 * 60

/** 失败计数键前缀（Redis key 只含摘要 / 设备 id，不含手机号 / 邮箱原文） */
export const APP_PASSWORD_FAILURE_KEY_PREFIX = 'AUTH:APP_PASSWORD:FAILURE'

/**
 * 审计标识摘要（app realm）：`app-password:<sha256 前 12 位>`。
 * 口令、手机号、邮箱原文永不进 `sys_log_auth` / 应用日志。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §3.8
 */
export function digestAppPasswordAuditIdentifier(rawIdentifier: string): string {
  const digest = createHash('sha256').update(rawIdentifier, 'utf8').digest('hex').slice(0, 12)
  return `app-password:${digest}`
}

/** 失败计数的标识摘要（与审计同源；键里不落原文） */
export function digestAppPasswordFailureIdentifier(rawIdentifier: string): string {
  return createHash('sha256').update(rawIdentifier, 'utf8').digest('hex').slice(0, 24)
}

/** 解密后可接受的哈希串（version 1） */
export interface IAppPasswordHashPayload {
  v: 1
  algo: 'argon2id'
  params: {
    m: number
    t: number
    p: number
  }
  /** base64 盐（16 字节） */
  salt: string
  /** base64 原始哈希（32 字节） */
  hash: string
}

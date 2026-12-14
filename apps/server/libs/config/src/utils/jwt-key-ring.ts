/**
 * JWT key ring 的纯函数真源（解析 / 按 kid 选 key / 启动摘要）。
 * 放 config 而非 token：启动校验在 infra 层，token 反向 import 会违反 ADR 0022。
 * 安全边界：不打印 secret；非法 / 重复 kid、current 与 previous 冲突、secret 过短
 * 一律抛错（fail-closed）。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-r1-production-hardening-plan.md
 */

/** kid 未配置时的默认值：阶段一（只部署 ring 代码、不换 key）零配置兼容 */
export const WALNUT_JWT_DEFAULT_KID = 'default'

/** kid 形态：URL-safe 短标识（1–16 字符），避免 header 注入 / 日志污染 */
export const WALNUT_JWT_KID_PATTERN = /^[\w-]{1,16}$/

/**
 * previous key 的最小长度（字符）。
 * 口径与 `validation.ts` 的 `SECRET_MIN_LENGTH` 一致（32 字符 = 32 字节密钥在
 * 常见编码下的保守下限）。这里不 import validation 的常量：validation 会加载
 * class-validator 元数据，token 侧只需要一个纯解析器。
 */
export const WALNUT_JWT_KEY_SECRET_MIN_LENGTH = 32

export interface IWalnutAdminJwtKey {
  kid: string
  secret: string
}

export type IWalnutAdminJwtKeyKind = 'access' | 'refresh'

export interface IWalnutAdminJwtKeyRing {
  kind: IWalnutAdminJwtKeyKind
  current: IWalnutAdminJwtKey
  previous: IWalnutAdminJwtKey[]
}

export type IWalnutAdminJwtKeyState = 'current' | 'previous' | 'missing' | 'unknown'

export interface IWalnutAdminJwtKeyResolution {
  state: IWalnutAdminJwtKeyState
  /** `unknown` 时为 null（受控拒绝）；其余状态恒有可用 key */
  key: IWalnutAdminJwtKey | null
}

export interface IBuildJwtKeyRingInput {
  kind: IWalnutAdminJwtKeyKind
  currentKid?: string | undefined
  currentSecret?: string | undefined
  /** `kid:secret;kid:secret` 原串 */
  previousKeys?: string | undefined
}

const KIND_ENV_NAMES: Record<
  IWalnutAdminJwtKeyKind,
  { secret: string; kid: string; previous: string }
> = {
  access: {
    secret: 'JWT_ACCESS_TOKEN_SECRET',
    kid: 'JWT_ACCESS_TOKEN_KID',
    previous: 'JWT_ACCESS_TOKEN_PREVIOUS_KEYS',
  },
  refresh: {
    secret: 'JWT_REFRESH_TOKEN_SECRET',
    kid: 'JWT_REFRESH_TOKEN_KID',
    previous: 'JWT_REFRESH_TOKEN_PREVIOUS_KEYS',
  },
}

function assertKid(kid: string, envName: string): void {
  if (!WALNUT_JWT_KID_PATTERN.test(kid)) {
    throw new Error(
      `[config] ${envName}=${JSON.stringify(kid)} 非法：kid 只允许 [A-Za-z0-9_-]，长度 1–16` +
        '（kid 会写进 JWT header，必须是无歧义的短标识）。',
    )
  }
}

/** 解析 `kid:secret;kid:secret`；空串 / 未配置 → 空列表（阶段一单 key） */
export function parseJwtPreviousKeys(
  raw: string | undefined,
  envName: string,
): IWalnutAdminJwtKey[] {
  if (raw === undefined || raw === null || raw.trim() === '') {
    return []
  }

  const keys: IWalnutAdminJwtKey[] = []
  const seen = new Set<string>()

  // 尾随分号是常见手写形态：空段直接跳过，不当作配置项
  for (const [index, segment] of raw.split(';').entries()) {
    const entry = segment.trim()
    if (entry === '') continue

    const separator = entry.indexOf(':')
    if (separator <= 0) {
      // 错误通道绝不回显 entry：最常见的误配就是「漏 kid:，整段旧 secret」——
      // 回显会把签名密钥打进启动 stderr / CI 日志。只报段序号与长度。
      throw new Error(
        `[config] ${envName} 第 ${index + 1} 段非法（length=${entry.length}）：` +
          '必须为 kid:secret（缺冒号 / kid 为空）；secret 不打印。',
      )
    }

    const kid = entry.slice(0, separator).trim()
    const secret = entry.slice(separator + 1).trim()

    assertKid(kid, envName)

    if (seen.has(kid)) {
      throw new Error(`[config] ${envName} 存在重复 kid=${JSON.stringify(kid)}（key 选择会歧义）。`)
    }
    seen.add(kid)

    if (secret.length < WALNUT_JWT_KEY_SECRET_MIN_LENGTH) {
      throw new Error(
        `[config] ${envName} 的 kid=${JSON.stringify(kid)} secret 长度不足：最小 ` +
          `${WALNUT_JWT_KEY_SECRET_MIN_LENGTH} 字符（32 字节密钥的 base64/hex 保守下限）。`,
      )
    }

    keys.push({ kid, secret })
  }

  return keys
}

/** 构建 ring：当前 key + previous；所有启动期可机械检查的规则都在这 */
export function buildJwtKeyRing(input: IBuildJwtKeyRingInput): IWalnutAdminJwtKeyRing {
  const envNames = KIND_ENV_NAMES[input.kind]
  const trimmedKid = input.currentKid?.trim()
  const currentKid =
    trimmedKid === undefined || trimmedKid === '' ? WALNUT_JWT_DEFAULT_KID : trimmedKid

  assertKid(currentKid, envNames.kid)

  if (input.currentSecret === undefined || input.currentSecret === '') {
    throw new Error(`[config] ${envNames.secret} 未配置（key ring 当前 key 必须存在）。`)
  }

  const previous = parseJwtPreviousKeys(input.previousKeys, envNames.previous)

  if (previous.some((key) => key.kid === currentKid)) {
    throw new Error(
      `[config] ${envNames.kid}=${JSON.stringify(currentKid)} 不得同时出现在 ` +
        `${envNames.previous}（当前 key 与 previous 必须互斥）。`,
    )
  }

  return {
    kind: input.kind,
    current: { kid: currentKid, secret: input.currentSecret },
    previous,
  }
}

/**
 * 按 header `kid` 选 key（五态中的四态；`expired` 由验签层按 token `exp` 判）。
 * `kid` 缺失 → current key（阶段一 / 两阶段上线窗口的老 token）。
 */
export function resolveJwtKey(
  ring: IWalnutAdminJwtKeyRing,
  kidHeader: unknown,
): IWalnutAdminJwtKeyResolution {
  if (typeof kidHeader !== 'string' || kidHeader === '') {
    return { state: 'missing', key: ring.current }
  }

  if (kidHeader === ring.current.kid) {
    return { state: 'current', key: ring.current }
  }

  const previous = ring.previous.find((key) => key.kid === kidHeader)
  if (previous !== undefined) {
    return { state: 'previous', key: previous }
  }

  return { state: 'unknown', key: null }
}

function readString(env: Record<string, unknown>, key: string): string | undefined {
  const value = env[key]
  return typeof value === 'string' ? value : undefined
}

/**
 * 启动校验入口：两套 ring 都构建一遍。
 * 错误信息点名 env；`validateConfig` 在类校验之前调用，确保脏 kid 不会
 * 静默落到默认值。
 */
export function assertJwtKeyRingEnv(env: Record<string, unknown>): void {
  for (const kind of ['access', 'refresh'] as const) {
    const names = KIND_ENV_NAMES[kind]

    buildJwtKeyRing({
      kind,
      currentKid: readString(env, names.kid),
      currentSecret: readString(env, names.secret),
      previousKeys: readString(env, names.previous),
    })
  }
}

export interface IWalnutAdminJwtKeyRingSummary {
  access: { currentKid: string; previousKids: string[] }
  refresh: { currentKid: string; previousKids: string[] }
}

export interface IWalnutAdminJwtKeyRingSummaryOptions {
  accessTtlSeconds: number
  refreshTtlSeconds: number
}

/**
 * 启动摘要 `[AuthKeys]`：只输出 kid 与 TTL，**不输出任何 secret**。
 * previousKeyRetention 给出「切换后至少保留多久」的运维提示（按 RT 滑动 TTL，
 * 不是绝对上限 —— 见 R1 计划 §5.1）。
 */
export function formatJwtKeyRingSummary(
  summary: IWalnutAdminJwtKeyRingSummary,
  options: IWalnutAdminJwtKeyRingSummaryOptions,
): string {
  const accessPrevious = summary.access.previousKids.join(',') || '-'
  const refreshPrevious = summary.refresh.previousKids.join(',') || '-'
  const retention = Math.max(options.accessTtlSeconds, options.refreshTtlSeconds)

  return (
    `[AuthKeys] access.currentKid=${summary.access.currentKid} ` +
    `access.previousKids=${accessPrevious} access.previousCount=${summary.access.previousKids.length} ` +
    `refresh.currentKid=${summary.refresh.currentKid} ` +
    `refresh.previousKids=${refreshPrevious} refresh.previousCount=${summary.refresh.previousKids.length} ` +
    `accessTtl=${options.accessTtlSeconds}s refreshTtl=${options.refreshTtlSeconds}s ` +
    `previousKeyRetention>=${retention}s`
  )
}

import type { SignV2Purpose } from '@walnut/utils/sign-raw'
import { Buffer } from 'node:buffer'
import { createHash, hkdfSync } from 'node:crypto'
import { buildSignV2Info } from '@walnut/utils/sign-raw'

/**
 * Sign v2 服务端密钥派生 / 版本灰度配置；与客户端 `@walnut/sign-sdk` 的 `deriveSignV2*Key`
 * 逐字节对齐（Node crypto 对拍），不新增持久密钥，`exportKey` 不参与。
 * - 双因子请求：`HKDF-SHA256(ikm = authSessionKeyHash [= SHA256(sessionKeyBytes)],
 *   salt = UTF8(aesKey), info = "walnut-reqsign-v2:req:<epoch>", 32)`
 * - 匿名单因子请求：`HKDF-SHA256(ikm = SHA256(UTF8(aesKey)), salt = UTF8(aesKey),
 *   info = "walnut-reqsign-v2:anon:req:<epoch>", 32)`
 * - 响应签名 / ticket：同双因子 ikm/salt，info = `resp:<epoch>` / `ticket:<epoch>`
 * v1 的 `deriveApiSignKey` 原样保留。
 */

export interface ISignV2KeyMaterial {
  /** 会话根 hash（`AuthSessionService.getAuthSessionKeyHash`；Redis 只存这个）。 */
  authSessionKeyHash: Buffer
  /** 设备握手协商的 AES key（字符串原值，UTF-8 作为 HKDF salt）。 */
  aesKey: string
  /** 12h 时间片编号（由已校验的 kid / timestamp 得到）。 */
  epoch: number
}

/** 通用 purpose 派生（默认 32 字节）。 */
export function deriveSignV2Key(purpose: SignV2Purpose, material: ISignV2KeyMaterial): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(material.authSessionKeyHash),
      Buffer.from(material.aesKey, 'utf8'),
      Buffer.from(buildSignV2Info(purpose, material.epoch), 'utf8'),
      32,
    ),
  )
}

/** 已登录双因子请求 key（kReq）。 */
export function deriveSignV2RequestKey(material: ISignV2KeyMaterial): Buffer {
  return deriveSignV2Key('request', material)
}

/** 响应签名 key（kResp）：只应在 dual-factor v2 请求成功后派生。 */
export function deriveSignV2ResponseKey(material: ISignV2KeyMaterial): Buffer {
  return deriveSignV2Key('response', material)
}

/** 一次性 ticket 域 key（保留给 ticket 任务；与请求 / 响应互不可用）。 */
export function deriveSignV2TicketKey(material: ISignV2KeyMaterial): Buffer {
  return deriveSignV2Key('ticket', material)
}

/** 未登录单因子匿名请求 key（anon kReq）：ikm = SHA256(UTF8(aesKey))，salt = UTF8(aesKey)。 */
export function deriveSignV2AnonymousRequestKey(aesKey: string, epoch: number): Buffer {
  const aesKeyBytes = Buffer.from(aesKey, 'utf8')
  const ikm = createHash('sha256').update(aesKeyBytes).digest()
  return Buffer.from(
    hkdfSync(
      'sha256',
      ikm,
      aesKeyBytes,
      Buffer.from(buildSignV2Info('anonymous-request', epoch), 'utf8'),
      32,
    ),
  )
}

/**
 * v2 验签成功后挂在 express request 上的无敏感上下文（供响应签名 / ticket / 审计读取）。
 * 不写日志：`aesKey` 与 `sessionKeyHash` 是密钥材料。
 * - `factor === 'dual-factor'` 时 `sessionKeyHash` 非 null；
 * - `nonce` 为原始 X-Nonce 原值（不改写命名空间）。
 */
export interface IWalnutSignV2RequestContext {
  version: 2
  kid: string
  epoch: number
  factor: 'dual-factor' | 'single-factor'
  ticketId: string
  aesKey: string
  sessionKeyHash: Buffer | null
  nonce: string
}

/**
 * 版本匹配模式（Round8：v1 sunset，默认 `required`）：
 * - `required`（默认）：全量已签名端点只收 v2；v1 一律 40112；
 * - `dual`：仅 `requiredPaths` 高敏清单强制 v2，其余端点 v1/v2 短双读（显式迁移/兼容开关）；
 * - `observe`：双读不强制，仅影子采样观测；
 * - `off`：回滚仅 v1（拒 v2）。
 * 以上非默认值都必须通过 `SIGN_V2_MODE` 显式开启，不存在按请求/按端点的自动降级。
 */
export type SignV2Mode = 'off' | 'observe' | 'dual' | 'required'

/**
 * dual 模式的「高敏 required v2」端点清单（业务路径，剥离 `/{prefix}/v{version}`、无 query）。
 * Round8 默认 `required` 下全量端点要求 v2，本清单只作为显式 `SIGN_V2_MODE=dual` 回滚/兼容时
 * 的强制子集保留（可被 `SIGN_V2_REQUIRED_PATHS` 整体覆盖，逗号分隔，`*` 通配）。
 * 只列已认证 / 高价值 / 敏感写；不包含 `/auth/mfa/verify`（MFA 挑战链）与只读查询。
 */
export const DEFAULT_SIGN_V2_REQUIRED_PATHS: readonly string[] = Object.freeze([
  '/auth/keys',
  '/shared/ali/sts',
  '/security/sensitive/*',
  '/auth/sessions/revoke-all',
  '/auth/device/key/rotate',
  '/auth/device/key/revoke',
  '/system/user/device/force-quit/*',
  '/system/user/device/lock/*',
  '/system/user/mfa/totp/unbind',
  '/system/user/mfa/webauthn/unbind/*',
  '/system/user/lock/reset/*',
])

export interface ISignV2Config {
  mode: SignV2Mode
  requiredPaths: readonly string[]
  /** 影子采样率 0..1：对 v1 请求做非阻塞的「v2 前置条件就绪度」采样记录（默认 0 关闭）。 */
  shadowSampleRate: number
}

const SIGN_V2_MODES: readonly SignV2Mode[] = ['off', 'observe', 'dual', 'required']

function parseRequiredPaths(raw: unknown): readonly string[] {
  if (raw === undefined || raw === null) return DEFAULT_SIGN_V2_REQUIRED_PATHS
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === 'string').map((item) => item.trim())
  }
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
  }
  return DEFAULT_SIGN_V2_REQUIRED_PATHS
}

/**
 * 解析 `app.signV2`（env：`SIGN_V2_MODE` / `SIGN_V2_REQUIRED_PATHS` / `SIGN_V2_SHADOW_SAMPLE_RATE`）。
 * 未配置 → 默认 `required`（Round8 v1 sunset）；`dual|observe|off` 必须显式传入才生效；
 * 默认高敏清单仅在 `dual` 下参与判定；影子采样默认 0。
 * 非法 mode 按最严 `required` 处理（fail-closed，避免拼写错误悄悄削弱保护）；
 */
export function resolveSignV2Config(raw?: {
  mode?: unknown
  requiredPaths?: unknown
  shadowSampleRate?: unknown
}): ISignV2Config {
  const rawMode = typeof raw?.mode === 'string' ? raw.mode.trim().toLowerCase() : ''
  let mode: SignV2Mode
  if (rawMode === '') mode = 'required'
  else if ((SIGN_V2_MODES as readonly string[]).includes(rawMode)) mode = rawMode as SignV2Mode
  else mode = 'required'

  const rawRate =
    typeof raw?.shadowSampleRate === 'number'
      ? raw.shadowSampleRate
      : typeof raw?.shadowSampleRate === 'string' && raw.shadowSampleRate.trim() !== ''
        ? Number(raw.shadowSampleRate)
        : 0
  const shadowSampleRate = Number.isFinite(rawRate) && rawRate > 0 ? Math.min(1, rawRate) : 0

  return { mode, requiredPaths: parseRequiredPaths(raw?.requiredPaths), shadowSampleRate }
}

/**
 * 路径归一（只用于策略匹配，不参与 canonical / 日志）：
 * Express 路由默认大小写不敏感、忽略尾斜杠；若这里不做同口径归一，
 * `/AUTH/KEYS`、`/auth/keys/` 会命中同一 handler 却绕过 required-v2 / 响应签名。
 */
function normalizeSignV2PolicyPath(path: string): string {
  const noQuery = path.split('?')[0] ?? '/'
  const noTrailingSlash = noQuery.replace(/\/+$/, '')
  return (noTrailingSlash === '' ? '/' : noTrailingSlash).toLowerCase()
}

/**
 * 路径是否要求 v2：`required` 模式全量 true；`dual` 模式按清单匹配（支持 `*` 通配；
 * 业务路径不含 query；大小写/尾斜杠归一）；`observe` / `off` 不强制。
 */
export function isSignV2RequiredPath(path: string, config: ISignV2Config): boolean {
  if (config.mode === 'required') return true
  if (config.mode !== 'dual') return false
  const normalized = normalizeSignV2PolicyPath(path)
  return config.requiredPaths.some((pattern) => {
    const normalizedPattern = normalizeSignV2PolicyPath(pattern)
    if (!normalizedPattern.includes('*')) return normalized === normalizedPattern
    const regex = new RegExp(`^${normalizedPattern.split('*').map(escapeRegExp).join('.*')}$`)
    return regex.test(normalized)
  })
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

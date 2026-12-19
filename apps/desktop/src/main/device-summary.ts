import type { IWalnutAdminDesktopSummaryPayload } from '@walnut/contract/desktop'
import { Buffer } from 'node:buffer'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { DESKTOP_SUMMARY_SIGN_CONTEXT, DESKTOP_SUMMARY_VERSION } from '@walnut/contract/desktop'

/**
 * 桌面主进程展示摘要（ADR 0042 Decision 5 / 计划 §4.7）。
 *
 * 主进程只从 loopback / 深链拿 `intentId + challenge`，随后自己直连
 * `POST /auth/device/intent/summary`（无 cookie / AT / CAP / sign），
 * 用 env 提供的 Ed25519 公钥验签后才允许展示；失败一律降级为「只显示 intentId + 拒绝」。
 * 公钥来源只有 `DESKTOP_SUMMARY_PUBLIC_KEY`（base64url 32 字节，逗号分隔支持轮换）；
 * 缺失 / 非法即 fail-closed，不内置任何私钥材料。
 * LINK: apps/docs/src/zh-CN/content/adr/0042-desktop-quick-login-fixed-port-device-key.md
 */

/** 摘要请求超时（主进程直连；比本地发现面的 2s 略宽，但仍是短超时）。 */
export const DEVICE_SUMMARY_TIMEOUT_MS = 3_000

/** 响应体上限：摘要只有十来个短字段，超过即视为异常（不把大 body 读进内存）。 */
export const DEVICE_SUMMARY_MAX_RESPONSE_BYTES = 16 * 1024

/** intentId / challenge 的长度上限（与深链 / loopback 同口径）。 */
export const DEVICE_SUMMARY_MAX_PARAMETER_LENGTH = 128

/** 摘要请求 UA 的长度上限（真实壳 UA < 300；只作防御，不参与任何安全判定）。 */
export const DEVICE_SUMMARY_MAX_USER_AGENT_LENGTH = 1_024

/** 其余展示字段的上限（防御性；服务端本身有清洗）。 */
const MAX_ORIGIN_LENGTH = 2_048
const MAX_UA_LABEL_LENGTH = 512
const MAX_REGION_LENGTH = 256
const MAX_MATCH_CODE_LENGTH = 16

const BASE64URL_PATTERN = /^[\w-]+$/
const ED25519_PUBLIC_KEY_BYTES = 32
const ED25519_SIGNATURE_BYTES = 64

/** 摘要不可用的机器可读分类（只进日志，不展示细节）。 */
export type DeviceSummaryFailureReason =
  | 'public-key-unavailable'
  | 'invalid-request'
  | 'network-error'
  | 'http-error'
  | 'invalid-response'
  | 'intent-mismatch'
  | 'expired'
  | 'signature-invalid'

/** 已验签的摘要：`payload` 与 `sig` 都是服务端签名覆盖的内容。 */
export interface VerifiedDeviceSummary {
  payload: IWalnutAdminDesktopSummaryPayload
  sig: string
  /** `sha256(signing text)` 的 hex；只用于「同一次展示」关联，不是凭据 */
  fingerprint: string
  /** 验签通过的时间（epoch ms） */
  verifiedAt: number
}

export type DeviceSummaryVerification =
  | { ok: true; summary: VerifiedDeviceSummary }
  | { ok: false; reason: DeviceSummaryFailureReason }

export interface DeviceSummaryExpectation {
  intentId: string
  challenge: string
  publicKeys: readonly string[]
  now: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength
}

function isBoundedString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength
}

function isEpoch(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isBase64Url(value: unknown, expectedBytes?: number): value is string {
  if (typeof value !== 'string' || value.length === 0 || !BASE64URL_PATTERN.test(value))
    return false
  if (expectedBytes === undefined) return true
  return Buffer.from(value, 'base64url').length === expectedBytes
}

/**
 * 解析 `DESKTOP_SUMMARY_PUBLIC_KEY`（逗号分隔）。非法项跳过；全部非法返回空数组
 * （调用方按「摘要不可用」处理，不静默换一把来路不明的公钥）。
 */
export function resolveSummaryPublicKeys(raw: string | undefined): string[] {
  const keys: string[] = []

  for (const part of (raw ?? '').split(',')) {
    const value = part.trim()
    if (!isBase64Url(value, ED25519_PUBLIC_KEY_BYTES)) continue
    if (!keys.includes(value)) keys.push(value)
  }

  return keys
}

/** 从 base64url 原始 32 字节导入 Ed25519 公钥；非法材料抛错（调用方 fail-closed）。 */
export function importSummaryPublicKey(publicKey: string) {
  const raw = Buffer.from(publicKey, 'base64url')
  if (raw.length !== ED25519_PUBLIC_KEY_BYTES) throw new Error('summary public key length invalid')

  return createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') },
    format: 'jwk',
  })
}

/**
 * 被签文本：`DESKTOP_SUMMARY_SIGN_CONTEXT + '\n' + canonicalJson(payload)`。
 *
 * canonical JSON 由本模块按 `IWalnutAdminDesktopSummaryPayload` 的**声明顺序**重建，
 * 不依赖服务端 / 代理返回的键顺序；载荷字段集合固定（无账号 / 凭据字段）。
 */
export function buildSummarySigningText(payload: IWalnutAdminDesktopSummaryPayload): string {
  return `${DESKTOP_SUMMARY_SIGN_CONTEXT}\n${JSON.stringify(payload)}`
}

/**
 * 从任意响应对象里重建**被签载荷**（不含 `sig`）。
 *
 * 只读取白名单字段并按固定顺序重建，未知字段一律忽略；任何字段类型 / 范围不合法
 * 都返回 null（摘要不可用），而不是把畸形值带进对话框。
 */
export function parseSummaryPayload(value: unknown): IWalnutAdminDesktopSummaryPayload | null {
  if (!isRecord(value)) return null

  const v = value.v
  const intentId = value.intentId
  const challenge = value.challenge
  const origin = value.origin
  const uaLabel = value.uaLabel
  const region = value.region
  const matchCode = value.matchCode
  const createdAt = value.createdAt
  const expiresAt = value.expiresAt

  if (v !== DESKTOP_SUMMARY_VERSION) return null
  if (!isNonEmptyString(intentId, DEVICE_SUMMARY_MAX_PARAMETER_LENGTH)) return null
  if (!isNonEmptyString(challenge, DEVICE_SUMMARY_MAX_PARAMETER_LENGTH)) return null
  if (!isBoundedString(origin, MAX_ORIGIN_LENGTH)) return null
  if (!isBoundedString(uaLabel, MAX_UA_LABEL_LENGTH)) return null
  if (!isBoundedString(region, MAX_REGION_LENGTH)) return null
  if (!isNonEmptyString(matchCode, MAX_MATCH_CODE_LENGTH)) return null
  if (!isEpoch(createdAt) || !isEpoch(expiresAt)) return null
  if (expiresAt <= createdAt) return null

  const payload: IWalnutAdminDesktopSummaryPayload = {
    v: DESKTOP_SUMMARY_VERSION,
    intentId,
    challenge,
    origin,
    uaLabel,
    region,
    matchCode,
    createdAt,
    expiresAt,
  }

  // 未知字段（包括旧版响应里的 confirmer）一律丢弃：只重建固定展示字段。
  return payload
}

/** 解析完整响应（载荷 + `sig`）；`sig` 必须是 base64url 的 64 字节 Ed25519 签名。 */
export function parseSummaryResponse(
  value: unknown,
): { payload: IWalnutAdminDesktopSummaryPayload; sig: string } | null {
  if (!isRecord(value)) return null

  const payload = parseSummaryPayload(value)
  const sig = value.sig
  if (payload === null || !isBase64Url(sig, ED25519_SIGNATURE_BYTES)) return null

  return { payload, sig }
}

/** 用任意一把配置公钥验签；任何格式 / 密钥 / 签名错误都返回 false（fail-closed）。 */
export function verifySummarySignature(
  publicKeys: readonly string[],
  payload: IWalnutAdminDesktopSummaryPayload,
  sig: string,
): boolean {
  if (publicKeys.length === 0) return false

  let signature: Buffer
  try {
    signature = Buffer.from(sig, 'base64url')
    if (signature.length !== ED25519_SIGNATURE_BYTES) return false
  } catch {
    return false
  }

  const text = Buffer.from(buildSummarySigningText(payload), 'utf8')

  for (const publicKey of publicKeys) {
    try {
      if (verify(null, text, importSummaryPublicKey(publicKey), signature)) return true
    } catch {
      // 单把公钥非法不影响其余公钥；全部失败即不可用。
    }
  }

  return false
}

/** 摘要指纹：`sha256(signing text)`，只用于主进程内部关联同一份展示内容。 */
export function computeSummaryFingerprint(payload: IWalnutAdminDesktopSummaryPayload): string {
  return createHash('sha256').update(buildSummarySigningText(payload), 'utf8').digest('hex')
}

/**
 * 校验一份响应：载荷版本 / 类型 → 与本次唤醒的 intentId + challenge 一致 → 未过期 → 验签。
 *
 * 顺序很重要：先核对「是不是本次 intent」，再验签；两者任一失败都不会把字段交给 UI。
 */
export function verifyDeviceSummary(
  raw: unknown,
  expectation: DeviceSummaryExpectation,
): DeviceSummaryVerification {
  if (expectation.publicKeys.length === 0) {
    return { ok: false, reason: 'public-key-unavailable' }
  }

  const parsed = parseSummaryResponse(raw)
  if (parsed === null) return { ok: false, reason: 'invalid-response' }

  const { payload, sig } = parsed
  if (payload.intentId !== expectation.intentId || payload.challenge !== expectation.challenge) {
    return { ok: false, reason: 'intent-mismatch' }
  }

  if (payload.expiresAt <= expectation.now) {
    return { ok: false, reason: 'expired' }
  }

  if (!verifySummarySignature(expectation.publicKeys, payload, sig)) {
    return { ok: false, reason: 'signature-invalid' }
  }

  return {
    ok: true,
    summary: {
      payload,
      sig,
      fingerprint: computeSummaryFingerprint(payload),
      verifiedAt: expectation.now,
    },
  }
}

/**
 * 解析摘要端点的完整 URL：
 * - 显式 `DESKTOP_SUMMARY_ENDPOINT` 优先（必须是 http(s) 绝对 URL）；
 * - 否则按 loopback 反代同口径拼接：上游无路径 → `/api<route>`（生产边缘）；
 *   上游带路径（本机直连 `http://host:3000/api/v1`）→ 直接拼在该 base 后。
 */
export function resolveDeviceApiEndpoint(
  backendOrigin: string | undefined,
  route: string,
  explicit?: string,
): string | null {
  if (explicit !== undefined && explicit.trim() !== '') {
    try {
      const url = new URL(explicit.trim())
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
      return url.toString()
    } catch {
      return null
    }
  }

  if (backendOrigin === undefined || backendOrigin.trim() === '') return null

  let base: URL
  try {
    base = new URL(backendOrigin.trim())
  } catch {
    return null
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') return null

  const basePath = base.pathname.replace(/\/+$/, '')
  const prefix = basePath === '' ? '/api' : basePath
  base.pathname = `${prefix}${route}`.replace(/\/{2,}/g, '/')
  base.search = ''
  base.hash = ''

  return base.toString()
}

export interface FetchDeviceSummaryOptions {
  endpoint: string | null
  intentId: string
  challenge: string
  publicKeys: readonly string[]
  /**
   * 显式发送的 `user-agent`。主进程全局 fetch 不会继承 `app.userAgentFallback`
   * （默认 UA 是 Node/undici 的，会被 `WalnutAdminGuardSecurity` 步骤 2 的 Bot 检查
   * 以 40608 拦截）；传入壳的 Chrome-like 第一方 UA（含 `@walnut/desktop/<semver>`）
   * 才能走到步骤 3 的桌面 token 放行。缺省 / 空白 / 非法值不发该头（保持旧的默认行为）。
   * UA 只作为请求头发送，不写日志。
   */
  userAgent?: string
  now?: () => number
  timeoutMs?: number
  fetchImpl?: typeof fetch
  log?: (message: string) => void
}

export type FetchDeviceSummaryResult =
  | { ok: true; summary: VerifiedDeviceSummary }
  | { ok: false; reason: DeviceSummaryFailureReason; ref: string }

/** 第一方桌面端 UA 身份 token：`@walnut/desktop/<semver>`（与后端 `WalnutAdminGuardSecurity` 同口径）。 */
const DESKTOP_CLIENT_TOKEN_PATTERN =
  /(?:^|\s)@walnut\/desktop\/(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9a-z-]+(?:\.[0-9a-z-]+)*)?(?:\+[0-9a-z-]+(?:\.[0-9a-z-]+)*)?(?=\s|$)/i

/** 严格 semver 形状（`app.getVersion()` 正常返回值；dev / 异常值不拿来拼 token）。 */
const SEMVER_PATTERN =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9a-z-]+(?:\.[0-9a-z-]+)*)?(?:\+[0-9a-z-]+(?:\.[0-9a-z-]+)*)?$/i

/**
 * 由壳的 `app.userAgentFallback` 构造摘要请求 UA：已含 `@walnut/desktop/<semver>` 原样返回；
 * 缺失时在 Chrome-like UA 末尾补 `@walnut/desktop/<version>`（纯 token UA 会被 isbot 判 bot）。
 * 空 UA / 非法版本不伪造 token（返回原值或空串，调用方按未提供处理）。
 */
export function ensureDesktopSummaryUserAgent(userAgent: string, version: string): string {
  const normalized = userAgent.trim()
  if (normalized === '') return ''
  if (DESKTOP_CLIENT_TOKEN_PATTERN.test(normalized)) return normalized

  const normalizedVersion = version.trim()
  if (!SEMVER_PATTERN.test(normalizedVersion)) return normalized

  return `${normalized} @walnut/desktop/${normalizedVersion}`
}

/** 摘要请求 UA 只接受单行、有界、非空字符串；其余视为未提供（不发 `user-agent` 头）。 */
export function resolveSummaryUserAgent(userAgent: string | undefined): string | undefined {
  if (typeof userAgent !== 'string') return undefined

  const value = userAgent.trim()
  if (value === '' || value.length > DEVICE_SUMMARY_MAX_USER_AGENT_LENGTH) return undefined
  if (/\p{Cc}/u.test(value)) return undefined

  return value
}

/** 日志引用：sha256 前 8 字节（16 hex），不含原始 intentId / challenge。 */
export function summaryRef(intentId: string, challenge: string): string {
  return createHash('sha256').update(`${intentId}\u0000${challenge}`).digest('hex').slice(0, 16)
}

function createTimeoutSignal(timeoutMs: number): { signal: AbortSignal; cancel: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()

  return {
    signal: controller.signal,
    cancel: () => clearTimeout(timer),
  }
}

/**
 * 主进程直连摘要端点：无 cookie / AT / CAP / sign，仅 `x-client-type` + 显式 `user-agent`
 * （Bot 守卫识别第一方客户端所需）。任何失败都返回分类原因，绝不交付未验签响应；
 * 日志只打 `reason + ref`，不打请求头（含 UA）、响应体、签名或账号字段。
 */
export async function fetchDeviceSummary(
  options: FetchDeviceSummaryOptions,
): Promise<FetchDeviceSummaryResult> {
  const now = options.now ?? Date.now
  const log = options.log ?? (() => {})
  const ref = summaryRef(options.intentId, options.challenge)
  const userAgent = resolveSummaryUserAgent(options.userAgent)

  if (options.publicKeys.length === 0) {
    return { ok: false, reason: 'public-key-unavailable', ref }
  }
  if (options.endpoint === null) {
    return { ok: false, reason: 'invalid-request', ref }
  }
  if (
    !isNonEmptyString(options.intentId, DEVICE_SUMMARY_MAX_PARAMETER_LENGTH) ||
    !isNonEmptyString(options.challenge, DEVICE_SUMMARY_MAX_PARAMETER_LENGTH)
  ) {
    return { ok: false, reason: 'invalid-request', ref }
  }

  if (options.userAgent !== undefined && userAgent === undefined) {
    log(`[desktop/device-summary] user-agent ignored reason=invalid ref=${ref}`)
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeout = createTimeoutSignal(options.timeoutMs ?? DEVICE_SUMMARY_TIMEOUT_MS)

  let response: Response
  try {
    response = await fetchImpl(options.endpoint, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'x-client-type': 'admin-desktop',
        // Node/Electron 主进程 fetch 默认 UA 不含 `@walnut/desktop/<semver>`，会被 Bot 守卫
        // 步骤 2 判 40608；显式带壳 UA 才能走到步骤 3 的桌面 token 放行。凭据语义不变。
        ...(userAgent === undefined ? {} : { 'user-agent': userAgent }),
      },
      body: JSON.stringify({ intentId: options.intentId, challenge: options.challenge }),
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: timeout.signal,
    })
  } catch {
    timeout.cancel()
    log(`[desktop/device-summary] unavailable reason=network-error ref=${ref}`)
    return { ok: false, reason: 'network-error', ref }
  }
  timeout.cancel()

  if (!response.ok) {
    log(
      `[desktop/device-summary] unavailable reason=http-error status=${response.status} ref=${ref}`,
    )
    return { ok: false, reason: 'http-error', ref }
  }

  const declaredLength = Number(response.headers.get('content-length') ?? '')
  if (Number.isFinite(declaredLength) && declaredLength > DEVICE_SUMMARY_MAX_RESPONSE_BYTES) {
    log(`[desktop/device-summary] unavailable reason=invalid-response detail=too-large ref=${ref}`)
    return { ok: false, reason: 'invalid-response', ref }
  }

  let text: string
  try {
    text = await response.text()
  } catch {
    log(`[desktop/device-summary] unavailable reason=network-error ref=${ref}`)
    return { ok: false, reason: 'network-error', ref }
  }
  if (Buffer.byteLength(text, 'utf8') > DEVICE_SUMMARY_MAX_RESPONSE_BYTES) {
    log(`[desktop/device-summary] unavailable reason=invalid-response detail=too-large ref=${ref}`)
    return { ok: false, reason: 'invalid-response', ref }
  }

  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    log(
      `[desktop/device-summary] unavailable reason=invalid-response detail=invalid-json ref=${ref}`,
    )
    return { ok: false, reason: 'invalid-response', ref }
  }

  // 服务端统一响应壳 `{ code, data }`；摘要端点成功码固定 20000。
  const payloadCandidate = isRecord(body) && isRecord(body.data) ? body.data : body
  const verified = verifyDeviceSummary(payloadCandidate, {
    intentId: options.intentId,
    challenge: options.challenge,
    publicKeys: options.publicKeys,
    now: now(),
  })

  if (!verified.ok) {
    log(`[desktop/device-summary] unavailable reason=${verified.reason} ref=${ref}`)
    return { ok: false, reason: verified.reason, ref }
  }

  log(`[desktop/device-summary] verified ref=${ref}`)
  return { ok: true, summary: verified.summary }
}

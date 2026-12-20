/**
 * 服务端高价值响应签名（`X-Response-Sign`）纯 helper：白名单开关 / kResp 派生 / 原文 / 发送点签名。
 * `X-Response-Sign: v2.<kid>.<hmac>`；raw = `resp-v2\n<utf8len>:<nonce>\n<len>:<status>\n<len>:<bodySha256Hex>\n`；
 * kResp = HKDF-SHA256(authSessionKeyHash, UTF8(aesKey), "walnut-reqsign-v2:resp:"+epoch, 32)。
 * 只对 v2 dual-factor 或 v3 session-key 请求的成功业务 JSON 响应签发；kid/epoch 取
 * `req.walnutSignV2`（SignGuard v2 / v3 写入）。**响应签始终是 v2 信封**：v3 请求上下文里
 * `factor='session-key'`、`kid` 已是响应 kid（`e<epoch>`）——v3 请求的 `sk1-…` kid 绝不进响应信封。
 * body hash 必须取自实际写出的响应体字节（拦截器在 res.json 发送点对字段加密后的最终文本取 hash）。
 * LINK: apps/docs/src/zh-CN/content/plans/request-signing-hardening-plan.md §3.3.5
 */
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { getProcessEnv } from '@walnut-server/const/app/env'
import {
  buildResponseSignRawV3 as buildResponseSignRawV3Shared,
  findResponseSignRule,
  isResponseSignRequired,
  normalizeResponseSignMethod,
  normalizeResponseSignPath,
  ResponseHeaders,
} from '@walnut/contract/response-sign'

export const RESPONSE_SIGN_RAW_PREFIX = 'resp-v2'
export const RESPONSE_SIGN_HKDF_INFO_PREFIX = 'walnut-reqsign-v2:resp:'
/** 设备绑定响应签（匿名 / sign-free）的 kRespDevice HKDF info 前缀。 */
export const RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX = 'walnut-reqsign-v2:anon:resp:'
/** 响应签 v3 协商头 `X-Response-Sign-Version` 的接受值。 */
export const RESPONSE_SIGN_ACCEPT_HEADER_VERSION = '3'

/** 响应签 v3 原文（与 contract / 客户端共用同一纯函数，避免三处漂移）。 */
export const buildResponseSignRawV3 = buildResponseSignRawV3Shared

/** 服务端读到的 sign-v2 请求上下文（SignGuard 验签成功后挂到 express request 上）。 */
export interface ResponseSignV2RequestContext {
  readonly version?: number
  readonly kid: string
  readonly epoch: number
  /**
   * `dual-factor` = v2 已登录；`session-key` = v3 已登录请求（响应签仍 HMAC kResp v2）；
   * `single-factor` = 匿名 v2（不签响应，读取时返回 null）。
   */
  readonly factor: 'dual-factor' | 'single-factor' | 'session-key'
  readonly ticketId?: string
  readonly aesKey: string
  readonly sessionKeyHash: Buffer | null
  readonly nonce?: string
}

/**
 * `authSessionKeyHash` 经 Redis JSON 往返后是 `{ type: 'Buffer', data: number[] }`（不是真正的
 * Uint8Array）；SignGuard v2 从 `getAuthSessionKeyHash` 拿到的就是这个形状。两种都接受并归一为 Buffer。
 */
function normalizeSessionKeyHash(value: unknown): Buffer | null {
  if (value instanceof Uint8Array) return Buffer.from(value)
  if (value !== null && typeof value === 'object') {
    const candidate = value as { type?: unknown; data?: unknown }
    if (candidate.type === 'Buffer' && Array.isArray(candidate.data)) {
      return Buffer.from(candidate.data as number[])
    }
  }
  return null
}

/** 从 express request 读取 `walnutSignV2`（结构校验；不完整 → 不签，不抛）。 */
export function readResponseSignV2Context(request: {
  walnutSignV2?: unknown
}): ResponseSignV2RequestContext | null {
  const raw = request.walnutSignV2
  if (raw === null || raw === undefined || typeof raw !== 'object') return null
  const ctx = raw as Partial<ResponseSignV2RequestContext>
  const sessionKeyHash = normalizeSessionKeyHash(ctx.sessionKeyHash)
  if (
    typeof ctx.kid !== 'string' ||
    ctx.kid === '' ||
    typeof ctx.epoch !== 'number' ||
    !Number.isSafeInteger(ctx.epoch) ||
    (ctx.factor !== 'dual-factor' && ctx.factor !== 'session-key') ||
    typeof ctx.aesKey !== 'string' ||
    ctx.aesKey === '' ||
    sessionKeyHash === null ||
    sessionKeyHash.length === 0
  ) {
    return null
  }
  return {
    kid: ctx.kid,
    epoch: ctx.epoch,
    factor: ctx.factor,
    aesKey: ctx.aesKey,
    sessionKeyHash,
    ...(typeof ctx.nonce === 'string' && ctx.nonce !== '' ? { nonce: ctx.nonce } : {}),
    ...(typeof ctx.ticketId === 'string' ? { ticketId: ctx.ticketId } : {}),
    ...(ctx.version === undefined ? {} : { version: ctx.version }),
  }
}

/**
 * R4 匿名单因子设备上下文：`walnutSignV2` 里 `factor:'single-factor'` 的成功验签上下文
 * （无 sessionKeyHash → 不能派生 kResp）。`readResponseSignV2Context` 仍拒绝 single-factor
 * （保持 v2 路径不签）；只有 accept-v3 + policy.anonymous + 匿名白名单才用它派生 kRespDevice。
 * 不完整 / 非单因子 → null（不抛）。
 */
export interface ResponseSignDeviceRequestContext {
  readonly epoch: number
  readonly kid: string
  readonly aesKey: string
  readonly nonce: string
}

const RESPONSE_SIGN_DEVICE_KID_PATTERN = /^e(\d+)$/

export function readResponseSignDeviceContext(request: {
  walnutSignV2?: unknown
}): ResponseSignDeviceRequestContext | null {
  const raw = request.walnutSignV2
  if (raw === null || raw === undefined || typeof raw !== 'object') return null
  const ctx = raw as {
    factor?: unknown
    kid?: unknown
    epoch?: unknown
    aesKey?: unknown
    nonce?: unknown
  }
  if (ctx.factor !== 'single-factor') return null
  if (
    typeof ctx.kid !== 'string' ||
    typeof ctx.epoch !== 'number' ||
    !Number.isSafeInteger(ctx.epoch) ||
    ctx.epoch < 0 ||
    typeof ctx.aesKey !== 'string' ||
    ctx.aesKey === '' ||
    typeof ctx.nonce !== 'string' ||
    ctx.nonce === ''
  ) {
    return null
  }
  const kidMatched = RESPONSE_SIGN_DEVICE_KID_PATTERN.exec(ctx.kid)
  if (kidMatched === null || Number(kidMatched[1]) !== ctx.epoch) return null
  return { epoch: ctx.epoch, kid: ctx.kid, aesKey: ctx.aesKey, nonce: ctx.nonce }
}

/**
 * R4 sign-free 设备上下文（v3-pre 匿名签名，`walnutSignV3Pre`）：只有已验签的 deviceId + nonce，
 * aesKey 由调用方查缓存（`getAesKeyCache(deviceId)`）。不完整 → null。
 */
export interface ResponseSignPreAuthDeviceContext {
  readonly deviceId: string
  readonly nonce: string
}

export function readResponseSignPreAuthDeviceContext(request: {
  walnutSignV3Pre?: unknown
}): ResponseSignPreAuthDeviceContext | null {
  const raw = request.walnutSignV3Pre
  if (raw === null || raw === undefined || typeof raw !== 'object') return null
  const ctx = raw as { deviceId?: unknown; nonce?: unknown }
  if (typeof ctx.deviceId !== 'string' || ctx.deviceId === '') return null
  if (typeof ctx.nonce !== 'string' || ctx.nonce === '') return null
  return { deviceId: ctx.deviceId, nonce: ctx.nonce }
}

/** 读响应签 v3 accept 头：`X-Response-Sign-Version: 3` → `'3'`；其它 / 缺失 → null。 */
export function readResponseSignAcceptVersion(request: {
  headers?: Record<string, unknown>
}): '3' | null {
  const value = request.headers?.['x-response-sign-version']
  if (typeof value === 'string' && value.trim() === RESPONSE_SIGN_ACCEPT_HEADER_VERSION) return '3'
  if (Array.isArray(value)) {
    const first = value.find(
      (item): item is string =>
        typeof item === 'string' && item.trim() === RESPONSE_SIGN_ACCEPT_HEADER_VERSION,
    )
    if (first !== undefined) return '3'
  }
  return null
}

/** 服务端响应签名总开关：`RESPONSE_SIGN_ENABLED`（默认开；`0/false/off/no` 显式关闭，回滚用）。 */
type ResponseSignEnv = Readonly<Record<string, string | undefined>>

export function isResponseSignEnabled(env: ResponseSignEnv = getProcessEnv()): boolean {
  const value = (env.RESPONSE_SIGN_ENABLED ?? '').trim().toLowerCase()
  if (value === '') return true
  return !['0', 'false', 'off', 'no'].includes(value)
}

/**
 * 追加白名单（`RESPONSE_SIGN_EXTRA_PATHS`，逗号分隔的**路径前缀**，如 `/system/dept,/system/menu`）。
 * 只影响服务端签发；客户端对任何带头响应都会验签，未列入共享表白名单的追加端点不强制缺头。
 */
export function readResponseSignExtraPrefixes(
  env: ResponseSignEnv = getProcessEnv(),
): readonly string[] {
  return (env.RESPONSE_SIGN_EXTRA_PATHS ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.startsWith('/'))
    .map((item) => normalizeResponseSignPath(item))
}

/** 服务端是否应对该业务路径（已剥 API 前缀）的 v2 dual-factor 成功响应签发。 */
export function isResponseSignTargetPath(
  method: string | undefined,
  businessPath: string,
  env: ResponseSignEnv = getProcessEnv(),
): boolean {
  if (isResponseSignRequired(method, businessPath)) return true
  const normalized = normalizeResponseSignPath(businessPath)
  return readResponseSignExtraPrefixes(env).some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  )
}

/** 调试 / 日志用：命中的白名单规则 id（含 extra 前缀）。 */
export function findResponseSignTargetId(
  method: string | undefined,
  businessPath: string,
  env: ResponseSignEnv = getProcessEnv(),
): string | undefined {
  const rule = findResponseSignRule(method, businessPath)
  if (rule !== undefined) return rule.id
  const normalized = normalizeResponseSignPath(businessPath)
  const extra = readResponseSignExtraPrefixes(env).find(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  )
  return extra === undefined ? undefined : `extra:${extra}`
}

/**
 * 服务端 kResp 派生：`HKDF-SHA256(ikm=authSessionKeyHash, salt=UTF8(aesKey),
 * info="walnut-reqsign-v2:resp:"+epoch, 32)`。
 * NOTE(sign-v2)：与 `@walnut-server/security` 的 `deriveSignV2ResponseKey` 同公式；合并后可换用
 * 后者作为单一真源（本 helper 只服务响应签名拦截器，不导出到公共 barrel 之外）。
 */
export function deriveResponseSignKey(input: {
  authSessionKeyHash: Buffer
  aesKey: string
  epoch: number
}): Buffer {
  if (input.authSessionKeyHash.length === 0 || input.aesKey === '') {
    throw new Error('[response-sign] authSessionKeyHash / aesKey is required')
  }
  if (!Number.isSafeInteger(input.epoch) || input.epoch < 0) {
    throw new Error('[response-sign] invalid epoch')
  }
  return Buffer.from(
    hkdfSync(
      'sha256',
      input.authSessionKeyHash,
      Buffer.from(input.aesKey, 'utf8'),
      Buffer.from(`${RESPONSE_SIGN_HKDF_INFO_PREFIX}${input.epoch}`, 'utf8'),
      32,
    ),
  )
}

/**
 * R4 设备绑定响应签 key（kRespDevice）：`HKDF-SHA256(ikm=SHA256(UTF8(aesKey)), salt=UTF8(aesKey),
 * info="walnut-reqsign-v2:anon:resp:"+epoch, 32)`。与 anon kReq 域镜像，与 kResp 域分离。
 */
export function deriveResponseSignDeviceKey(input: { aesKey: string; epoch: number }): Buffer {
  if (typeof input.aesKey !== 'string' || input.aesKey === '') {
    throw new Error('[response-sign] aesKey is required for device response key')
  }
  if (!Number.isSafeInteger(input.epoch) || input.epoch < 0) {
    throw new Error('[response-sign] invalid epoch')
  }
  const aesKeyBytes = Buffer.from(input.aesKey, 'utf8')
  const ikm = createHash('sha256').update(aesKeyBytes).digest()
  return Buffer.from(
    hkdfSync(
      'sha256',
      ikm,
      aesKeyBytes,
      Buffer.from(`${RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX}${input.epoch}`, 'utf8'),
      32,
    ),
  )
}

const utf8Length = (value: string) => Buffer.byteLength(value, 'utf8')

/** 响应签名原文（与客户端 `buildResponseSignRaw` 逐字节一致）。 */
export function buildResponseSignRaw(input: {
  requestNonce: string
  status: number | string
  bodySha256Hex: string
}): string {
  const nonce = String(input.requestNonce)
  const status = String(input.status)
  const bodyHash = String(input.bodySha256Hex)
  return (
    `${RESPONSE_SIGN_RAW_PREFIX}\n` +
    `${utf8Length(nonce)}:${nonce}\n` +
    `${utf8Length(status)}:${status}\n` +
    `${utf8Length(bodyHash)}:${bodyHash}\n`
  )
}

/** SHA-256 hex of the exact response body bytes (UTF-8 wire text). */
export function sha256HexOfResponseBytes(body: Buffer | string): string {
  return createHash('sha256').update(body).digest('hex')
}

/**
 * 对**最终响应体文本**签名，返回 `X-Response-Sign` 头值：`v2.<kid>.<hmacHex>`。
 * 该函数不读日志、不缓存密钥；调用方只在发送点调用一次。
 */
export function signResponseBody(input: {
  key: Buffer
  kid: string
  requestNonce: string
  status: number
  bodyText: string
}): string {
  const bodySha256Hex = sha256HexOfResponseBytes(input.bodyText)
  const raw = buildResponseSignRaw({
    requestNonce: input.requestNonce,
    status: input.status,
    bodySha256Hex,
  })
  const hmac = createHmac('sha256', input.key).update(raw, 'utf8').digest('hex')
  return `v2.${input.kid}.${hmac}`
}

/**
 * v3 响应签：对最终响应体文本签 `v3.<kid>.<hmacHex>`，raw 绑定
 * METHOD + 归一化路径 + 请求 nonce + status + bodySha256Hex（与 contract `buildResponseSignRawV3` 同源）。
 */
export function signResponseBodyV3(input: {
  key: Buffer
  kid: string
  method: string
  path: string
  requestNonce: string
  status: number
  bodyText: string
}): string {
  const bodySha256Hex = sha256HexOfResponseBytes(input.bodyText)
  const raw = buildResponseSignRawV3({
    method: normalizeResponseSignMethod(input.method),
    path: input.path,
    requestNonce: input.requestNonce,
    status: input.status,
    bodySha256Hex,
  })
  const hmac = createHmac('sha256', input.key).update(raw, 'utf8').digest('hex')
  return `v3.${input.kid}.${hmac}`
}

/**
 * R2 错误壳安全闸：只允许「4xxxx 整数码 + data===null + msg 字符串 + 无内部诊断字段」的壳被签。
 * `_devMsg`（开发环境）/ stack / trace 任一存在 → 不签；5xxxx / 非对象 / 非 4xxxx → 不签。
 */
export function isSignableErrorShell(body: unknown): boolean {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return false
  const record = body as Record<string, unknown>
  const code = record.code
  if (typeof code !== 'number' || !Number.isInteger(code)) return false
  if (code < 40000 || code >= 50000) return false
  if (record.data !== null) return false
  if (typeof record.msg !== 'string') return false
  if (Object.hasOwn(record, '_devMsg')) return false
  if (Object.hasOwn(record, 'stack')) return false
  if (Object.hasOwn(record, 'trace')) return false
  return true
}

export { ResponseHeaders }

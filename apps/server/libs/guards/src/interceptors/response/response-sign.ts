/**
 * 服务端高价值响应签名（`X-Response-Sign`）v3-only 纯 helper：上下文读取 / kResp 派生 / 原文 / 发送点签名。
 *
 * 响应签**只有 v3**：`X-Response-Sign: v3.<e-kid>.<hmac>`；raw = `resp-v3` + METHOD + 归一化业务 path +
 * request nonce + status + bodySha256Hex。v2 信封 / raw / 校验路径已删除。
 * 上下文：已登录 v3 会话（`req.walnutSignV2`，factor=`session-key`）→ kResp；
 * v3-pre（`req.walnutSignV3Pre`，未登录 / MFA-pending）→ 仅匿名 / sign-free 白名单 + policy 开关 → kRespDevice。
 * body hash 取发送点最终写出的响应体文本（字段加密之后）。
 * LINK: apps/docs/src/zh-CN/content/shared/sign.md §1.3
 */
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import {
  buildResponseSignRawV3 as buildResponseSignRawV3Shared,
  normalizeResponseSignMethod,
  ResponseHeaders,
} from '@walnut/contract/response-sign'

/** 响应密钥 HKDF info 前缀：`walnut-reqsign-v2:resp:<epoch>`（域名字，沿用历史命名，非版本）。 */
export const RESPONSE_SIGN_HKDF_INFO_PREFIX = 'walnut-reqsign-v2:resp:'
/** 设备绑定响应签（匿名 / sign-free）的 kRespDevice HKDF info 前缀（域名字）。 */
export const RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX = 'walnut-reqsign-v2:anon:resp:'

/** 响应签 v3 原文（与 contract / 客户端共用同一纯函数，避免三处漂移）。 */
export const buildResponseSignRawV3 = buildResponseSignRawV3Shared

/**
 * SignGuard v3 写入 `req.walnutSignV2` 的会话上下文（字段名沿用既有 `walnutSignV2`，v3 唯一写方）。
 * `factor` 若存在只可能是 `'session-key'`；v2 dual-factor 上下文已随 v2 请求签删除。
 */
export interface ResponseSignSessionRequestContext {
  readonly version?: number
  /** 响应 kid `e<epoch>`（不是 v3 的 `sk1-…` kid）。 */
  readonly kid: string
  readonly epoch: number
  readonly factor?: string
  readonly ticketId?: string
  readonly aesKey: string
  readonly sessionKeyHash: Buffer | null
  readonly nonce?: string
}

/**
 * `authSessionKeyHash` 经 Redis JSON 往返后是 `{ type: 'Buffer', data: number[] }`（不是真正的
 * Uint8Array）；SignGuard v3 从 `getAuthSessionKeyHash` 拿到的就是这个形状。两种都接受并归一为 Buffer。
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

/**
 * 从 express request 读取会话 v3 响应上下文（`walnutSignV2`，SignGuard v3 写入；结构校验，不完整 → null，不抛）。
 * 不读 `factor` 之外的任何 v2 语义：只接受 `factor` 缺省或 `'session-key'`。
 */
export function readResponseSignSessionContext(request: {
  walnutSignV2?: unknown
}): ResponseSignSessionRequestContext | null {
  const raw = request.walnutSignV2
  if (raw === null || raw === undefined || typeof raw !== 'object') return null
  const ctx = raw as Partial<ResponseSignSessionRequestContext>
  const sessionKeyHash = normalizeSessionKeyHash(ctx.sessionKeyHash)
  if (
    typeof ctx.kid !== 'string' ||
    ctx.kid === '' ||
    typeof ctx.epoch !== 'number' ||
    !Number.isSafeInteger(ctx.epoch) ||
    ctx.epoch < 0 ||
    (ctx.factor !== undefined && ctx.factor !== 'session-key') ||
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
    factor: 'session-key',
    aesKey: ctx.aesKey,
    sessionKeyHash,
    ...(typeof ctx.nonce === 'string' && ctx.nonce !== '' ? { nonce: ctx.nonce } : {}),
    ...(typeof ctx.ticketId === 'string' ? { ticketId: ctx.ticketId } : {}),
    ...(ctx.version === undefined ? {} : { version: ctx.version }),
  }
}

/**
 * sign-free / v3-pre 设备上下文（`walnutSignV3Pre`）：只有已验签的 deviceId + nonce，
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

/**
 * 服务端 kResp 派生：`HKDF-SHA256(ikm=SHA256(base64decode(sessionKey)), salt=UTF8(aesKey),
 * info="walnut-reqsign-v2:resp:"+epoch, 32)`。与 `@walnut/sign-sdk/response` 同公式（域名字含 v2 是历史命名）。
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
 * 设备绑定响应签 key（kRespDevice）：`HKDF-SHA256(ikm=SHA256(UTF8(aesKey)), salt=UTF8(aesKey),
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

/** SHA-256 hex of the exact response body bytes (UTF-8 wire text). */
export function sha256HexOfResponseBytes(body: Buffer | string): string {
  return createHash('sha256').update(body).digest('hex')
}

/**
 * v3 响应签：对最终响应体文本签 `v3.<kid>.<hmac>`，raw 绑定
 * METHOD + 归一化路径 + 请求 nonce + status + bodySha256Hex（与 contract `buildResponseSignRawV3` 同源）。
 * 该函数不读日志、不缓存密钥；调用方只在发送点调用一次。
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

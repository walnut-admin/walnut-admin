/**
 * `@walnut/sign-sdk/protocol` — Sign v3（每会话 P-256 / ES256）+ v3-pre + 共享 canonical 的**纯函数**入口。
 * - 已登录：`v3` canonical（`sid`）、`sk1-` kid、session-key PoP（`walnut-session-key-pop-v1` + 12 字段）。
 * - 未登录：`v3-pre` canonical（`deviceId`）、`pk1-` kid、pre-auth PoP（`walnut-preauth-key-pop-v1` + 9 字段）。
 * 信封同为 `X-Sign: v3.<kid>.<signature>`；kid 前缀 + canonical 首行 + 请求主体三重分域。
 * 无 IO / 无密钥 / 无 ECDSA / 无 WebCrypto（验签走 `@walnut/crypto-sdk`）。
 * v2 canonical 真源仍在 `@walnut/utils/sign-raw`（经 `./v2-protocol` 零逻辑转发）；`MINIAPP_SIGN_UA`、nonce、
 * `normalizeRequestTarget` 同在此处。v3 常量真源在 `@walnut/contract/sign-v3`。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */

import type { SignableRequest } from './types'
import { RequestHeaders } from '@walnut/contract/http'
import * as SignV3Contract from '@walnut/contract/sign-v3'
import { base64ToBytesFlexible, bytesToBase64Url, sha256Bytes, utf8Bytes } from '@walnut/crypto-sdk'
import {
  normalizeRequestTarget,
  normalizeSignV2ContentType,
  resolveSignV2WireBody,
  utf8ByteLength,
} from './v2-protocol'

/* -------------------------------------------------------------------------- */
/* v3 协议常量：真源 = @walnut/contract/sign-v3；显式重声明以保持 .d.ts 自包含    */
/* -------------------------------------------------------------------------- */

export const SIGN_V3_VERSION: '3' = SignV3Contract.SIGN_V3_VERSION
export const SIGN_V3_ALG: 'ES256' = SignV3Contract.SIGN_V3_ALG
export const SIGN_V3_ENVELOPE_PREFIX: 'v3.' = SignV3Contract.SIGN_V3_ENVELOPE_PREFIX
export const SIGN_V3_CANONICAL_PREFIX: 'v3' = SignV3Contract.SIGN_V3_CANONICAL_PREFIX
export const SIGN_V3_CANONICAL_FIELDS: readonly [
  'method',
  'path',
  'query',
  'contentType',
  'bodySha256Hex',
  'timestamp',
  'nonce',
  'kid',
  'sid',
  'ticketId',
  'ua',
] = SignV3Contract.SIGN_V3_CANONICAL_FIELDS
export const SIGN_V3_KID_PREFIX: 'sk1-' = SignV3Contract.SIGN_V3_KID_PREFIX
export const SIGN_V3_KID_BYTES: number = SignV3Contract.SIGN_V3_KID_BYTES
export const SIGN_V3_SIGNATURE_BYTES: number = SignV3Contract.SIGN_V3_SIGNATURE_BYTES
export const SIGN_V3_KID_PATTERN: RegExp = SignV3Contract.SIGN_V3_KID_PATTERN
export const SIGN_V3_SIGNATURE_PATTERN: RegExp = SignV3Contract.SIGN_V3_SIGNATURE_PATTERN
export const SIGN_V3_ENVELOPE_PATTERN: RegExp = SignV3Contract.SIGN_V3_ENVELOPE_PATTERN
export const SIGN_V3_NONCE_PATTERN: RegExp = SignV3Contract.SIGN_V3_NONCE_PATTERN
export const SIGN_V3_SID_PATTERN: RegExp = SignV3Contract.SIGN_V3_SID_PATTERN
export const SIGN_V3_SHA256_HEX_PATTERN: RegExp = SignV3Contract.SIGN_V3_SHA256_HEX_PATTERN
export const SIGN_V3_BODY_SHA256_PATTERN: RegExp = SignV3Contract.SIGN_V3_BODY_SHA256_PATTERN
export const SIGN_V3_KID_REGEX: RegExp = SIGN_V3_KID_PATTERN
export const SIGN_V3_SIGNATURE_REGEX: RegExp = SIGN_V3_SIGNATURE_PATTERN
export const SIGN_V3_ENVELOPE_REGEX: RegExp = SIGN_V3_ENVELOPE_PATTERN
export const SIGN_V3_NONCE_REGEX: RegExp = SIGN_V3_NONCE_PATTERN
export const SIGN_V3_SID_REGEX: RegExp = SIGN_V3_SID_PATTERN
export const SIGN_V3_PAST_SKEW_MS: number = SignV3Contract.SIGN_V3_PAST_SKEW_MS
export const SIGN_V3_FUTURE_SKEW_MS: number = SignV3Contract.SIGN_V3_FUTURE_SKEW_MS
export const SIGN_V3_NONCE_TTL_SECONDS: number = SignV3Contract.SIGN_V3_NONCE_TTL_SECONDS
export const SIGN_V3_CHALLENGE_TTL_MS: number = SignV3Contract.SIGN_V3_CHALLENGE_TTL_MS
export const SIGN_V3_REGISTER_FRESH_MS: number = SignV3Contract.SIGN_V3_REGISTER_FRESH_MS
export const SIGN_V3_ROTATE_GRACE_MS: number = SignV3Contract.SIGN_V3_ROTATE_GRACE_MS
export const SESSION_KEY_POP_DOMAIN: 'walnut-session-key-pop-v1' =
  SignV3Contract.SESSION_KEY_POP_DOMAIN
export const SESSION_KEY_POP_FIELDS: readonly [
  'purpose',
  'sid',
  'userId',
  'deviceId',
  'kid',
  'alg',
  'spkiSha256Hex',
  'previousKid',
  'challengeId',
  'challenge',
  'issuedAt',
  'expiresAt',
] = SignV3Contract.SESSION_KEY_POP_FIELDS

/** Pre-auth（未登录 · 设备级 `pk1-` / `v3-pre`；B2）常量：值来自 contract 真源，显式重声明保持 d.ts 自包含。 */
export const SIGN_V3_PREAUTH_KID_PREFIX: 'pk1-' = SignV3Contract.SIGN_V3_PREAUTH_KID_PREFIX
export const SIGN_V3_PREAUTH_KID_PATTERN: RegExp = SignV3Contract.SIGN_V3_PREAUTH_KID_PATTERN
export const SIGN_V3_PREAUTH_KID_REGEX: RegExp = SIGN_V3_PREAUTH_KID_PATTERN
export const SIGN_V3_PREAUTH_ENVELOPE_PATTERN: RegExp =
  SignV3Contract.SIGN_V3_PREAUTH_ENVELOPE_PATTERN
export const SIGN_V3_PREAUTH_ENVELOPE_REGEX: RegExp = SIGN_V3_PREAUTH_ENVELOPE_PATTERN
export const SIGN_V3_PREAUTH_CANONICAL_PREFIX: 'v3-pre' =
  SignV3Contract.SIGN_V3_PREAUTH_CANONICAL_PREFIX
export const SIGN_V3_PREAUTH_CANONICAL_FIELDS: readonly [
  'method',
  'path',
  'query',
  'contentType',
  'bodySha256Hex',
  'timestamp',
  'nonce',
  'kid',
  'deviceId',
  'ticketId',
  'ua',
] = SignV3Contract.SIGN_V3_PREAUTH_CANONICAL_FIELDS
export const SIGN_V3_PREAUTH_POP_DOMAIN: 'walnut-preauth-key-pop-v1' =
  SignV3Contract.SIGN_V3_PREAUTH_POP_DOMAIN
export const SIGN_V3_PREAUTH_POP_FIELDS: readonly [
  'purpose',
  'deviceId',
  'kid',
  'alg',
  'spkiSha256Hex',
  'challengeId',
  'nonce',
  'issuedAt',
  'expiresAt',
] = SignV3Contract.SIGN_V3_PREAUTH_POP_FIELDS

export type SignV3CanonicalField = (typeof SIGN_V3_CANONICAL_FIELDS)[number]
export type SignV3PreAuthCanonicalField = (typeof SIGN_V3_PREAUTH_CANONICAL_FIELDS)[number]
export type PreAuthKeyPopField = (typeof SIGN_V3_PREAUTH_POP_FIELDS)[number]
export type SessionKeyPopField = (typeof SESSION_KEY_POP_FIELDS)[number]
export type SignV3Alg = typeof SIGN_V3_ALG

/* -------------------------------------------------------------------------- */
/* 基础工具（纯 JS；不依赖 TextEncoder / Buffer / atob）                        */
/* -------------------------------------------------------------------------- */

/** LF 以运行期归约生成：避免打包器把 `\n` 常量折叠成真实换行（sign-sdk IIFE 单行约束）。 */
const LF = [10].reduce((acc, code) => acc + String.fromCharCode(code), '')

function bytesToHex(bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
  return hex
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/* -------------------------------------------------------------------------- */
/* 格式断言（供 server / client 共用；返回 boolean，不抛错）                    */
/* -------------------------------------------------------------------------- */

/** `kid` = `sk1-<16 b64url>`（与 `SIGN_V3_KID_PATTERN` 同源）。 */
export function isSignV3Kid(value: unknown): value is string {
  return typeof value === 'string' && SIGN_V3_KID_PATTERN.test(value)
}

/** 设备级 pre-auth `kid` = `pk1-<16 b64url>`（与 `SIGN_V3_PREAUTH_KID_PATTERN` 同源）。 */
export function isSignV3PreAuthKid(value: unknown): value is string {
  return typeof value === 'string' && SIGN_V3_PREAUTH_KID_PATTERN.test(value)
}

/** `signature` = base64url(64B `r||s`) 无 padding，86 字符。 */
export function isSignV3Signature(value: unknown): value is string {
  return typeof value === 'string' && SIGN_V3_SIGNATURE_PATTERN.test(value)
}

/** `X-Nonce` / canonical nonce：32 位小写 hex（16B CSPRNG）。 */
export function isSignV3Nonce(value: unknown): value is string {
  return typeof value === 'string' && SIGN_V3_NONCE_PATTERN.test(value)
}

/** `sid`：AT 的 sid 原值，32 位小写 hex。 */
export function isSignV3Sid(value: unknown): value is string {
  return typeof value === 'string' && SIGN_V3_SID_PATTERN.test(value)
}

/**
 * 解析 `X-Timestamp` 原始头（严格十进制毫秒）：拒绝空白 / 符号 / 小数 / 前导零 / 非安全整数。
 * 返回 null 时由调用方决定错误码（格式错 ≠ 越窗）。
 */
export function parseSignV3Timestamp(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) return null
  const timestamp = Number(value)
  if (!Number.isSafeInteger(timestamp)) return null
  return timestamp
}

/**
 * v3 时间窗：`now - ts <= 120_000` 且 `ts - now <= 60_000`（边界含等号）。
 * 非安全整数 / NaN 返回 false。
 */
export function isSignV3TimestampInWindow(
  timestampMs: number,
  nowMs: number,
  pastSkewMs: number = SIGN_V3_PAST_SKEW_MS,
  futureSkewMs: number = SIGN_V3_FUTURE_SKEW_MS,
): boolean {
  if (!Number.isSafeInteger(timestampMs) || !Number.isSafeInteger(nowMs)) return false
  const age = nowMs - timestampMs
  return age <= pastSkewMs && age >= -futureSkewMs
}

/** canonical 的 `timestamp` 字段：number（安全非负整数）或严格十进制字符串 → 规范字符串。 */
function normalizeSignV3Timestamp(value: number | string): string {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`[sign-v3] invalid timestamp: ${value}`)
    }
    return String(value)
  }
  const parsed = parseSignV3Timestamp(value)
  if (parsed === null) throw new RangeError(`[sign-v3] invalid timestamp: ${String(value)}`)
  return String(parsed)
}

/* -------------------------------------------------------------------------- */
/* 大小写不敏感读 header（接受 Node `string[]` 重复头）                          */
/* -------------------------------------------------------------------------- */

/** 请求头映射（兼容 `Record<string, string>`、`IncomingHttpHeaders` 的 `string[]` 重复头）。 */
export type SignHeaderMap = Record<string, string | string[] | undefined>

/**
 * 大小写不敏感读单个 header（取首个匹配的 string 值）；不存在 / 值为空数组返回 undefined。
 * 与 v2 `readSignV2Header` 口径一致，额外容忍 `string[]` 重复头。
 */
export function readSignHeader(
  headers: SignHeaderMap | undefined | null,
  name: string,
): string | undefined {
  if (headers === undefined || headers === null) return undefined
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== lower) continue
    if (typeof value === 'string') return value
    if (Array.isArray(value)) {
      for (const item of value) if (typeof item === 'string') return item
      return undefined
    }
  }
  return undefined
}

/* -------------------------------------------------------------------------- */
/* Sign v3 canonical / envelope                                               */
/* -------------------------------------------------------------------------- */

/**
 * v3 canonical 入参（对齐 `SignV2RawParts` + `sid`；字段顺序见 `SIGN_V3_CANONICAL_FIELDS`）。
 * - `query` / `ticketId`：无则省略或空串，产出相同；`contentType` 经与 v2 同源的归一化。
 * - `bodySha256Hex`：**实际 wire body 字节**的 SHA-256 小写 hex（无 body = 空字节串 hash）。
 * - `timestamp`：毫秒，与 `X-Timestamp` 一致（接受 number 或严格十进制字符串）。
 * - `sid`：AT 的 sid 原值（32 位小写 hex，非空）；`kid` 与 `X-Sign` 信封一致。
 */
export interface SignV3RawParts {
  method: string
  /** 已剥离 API 前缀、不含 query 的业务路径（空回退 `/`） */
  path: string
  /** 已序列化、与真实 wire 逐字节一致的 query 原文（无则省略 / 空串） */
  query?: string
  /** 实际发送的 Content-Type（未归一；无 body 时忽略，写空串） */
  contentType?: string
  /** 实际发送的 body 原始字节 SHA-256（小写 hex；无 body = 空字节串 hash） */
  bodySha256Hex: string
  /** 毫秒时间戳（number 或与 X-Timestamp 一致的十进制字符串） */
  timestamp: number | string
  /** 32 位小写 hex nonce（与 X-Nonce 一致） */
  nonce: string
  /** `sk1-...`（与 X-Sign 信封一致） */
  kid: string
  /** AT 的 `sid` 原值（32 位小写 hex；v3 新增字段，必须非空） */
  sid: string
  /** `X-Sign-Ticket` 原值；无票省略 / 空串 */
  ticketId?: string
  /** 进入 canonical 的 UA：admin/desktop 实际 UA；native 固定 `MINIAPP_SIGN_UA` */
  ua: string
}

/**
 * canonical v3 唯一实现（client signer / server verifier 同源）：
 * 首行 `v3`，随后每字段一行 `<utf8长度>:<原文>`，末尾 LF；
 * 顺序 METHOD, path, query, content-type, bodySha256Hex, timestamp, nonce, kid, sid, ticketId, ua。
 * 与 v2 一样只以实际 wire body 字节的 SHA-256 表示 body；长度前缀消除分隔符歧义。
 */
export function buildSignV3Raw(parts: SignV3RawParts): string {
  if (!SIGN_V3_BODY_SHA256_PATTERN.test(parts.bodySha256Hex)) {
    throw new RangeError('[sign-v3] bodySha256Hex must be a 64-char lowercase hex SHA-256')
  }
  if (!isSignV3Kid(parts.kid)) throw new RangeError(`[sign-v3] invalid kid: ${String(parts.kid)}`)
  if (!isSignV3Sid(parts.sid)) {
    throw new RangeError('[sign-v3] sid must be 32 lowercase hex chars')
  }
  if (!isSignV3Nonce(parts.nonce)) {
    throw new RangeError('[sign-v3] nonce must be 32 lowercase hex chars')
  }
  const timestamp = normalizeSignV3Timestamp(parts.timestamp)

  const fields: readonly string[] = [
    parts.method.toUpperCase(),
    parts.path || '/',
    parts.query ?? '',
    normalizeSignV2ContentType(parts.contentType),
    parts.bodySha256Hex,
    timestamp,
    parts.nonce,
    parts.kid,
    parts.sid,
    parts.ticketId ?? '',
    parts.ua,
  ]

  const lines: string[] = ['v3']
  for (const field of fields) lines.push(`${utf8ByteLength(field)}:${field}`)
  return lines.join(LF) + LF
}

/** 解析后的 v3 信封（`kid` 已按严格正则校验；`signature` 为 base64url 64B `r||s`）。 */
export interface ParsedSignV3Envelope {
  kid: string
  signature: string
}

/**
 * 解析 `X-Sign: v3.<kid>.<signature>`；任何偏差（v2 前缀、padding、空白、多段、错长度、
 * 非 base64url 字符）返回 null。版本头与信封的一致性由调用方（SignGuard）按 40126 校验。
 */
export function parseSignV3Envelope(value: string): ParsedSignV3Envelope | null {
  if (typeof value !== 'string') return null
  const match = SIGN_V3_ENVELOPE_PATTERN.exec(value)
  if (match === null) return null
  return { kid: match[1]!, signature: match[2]! }
}

/** 组装 v3 `X-Sign` 信封（校验 kid / signature 严格形态；非法抛 RangeError）。 */
export function formatSignV3Envelope(kid: string, signature: string): string {
  if (!isSignV3Kid(kid)) throw new RangeError(`[sign-v3] invalid kid: ${String(kid)}`)
  if (!isSignV3Signature(signature)) {
    throw new RangeError('[sign-v3] signature must be a 86-char base64url (64B r||s) string')
  }
  return `${SIGN_V3_ENVELOPE_PREFIX}${kid}.${signature}`
}

/* -------------------------------------------------------------------------- */
/* prepare（client signer 与 server verifier 共用的请求 → canonical 归一）      */
/* -------------------------------------------------------------------------- */

/**
 * v3 待签请求（与 `SignableRequestV2` 同形）：可带已归一好的「实际 wire body 文本」与真实头。
 * `wireBody` 为 `undefined` 时按 `body` 现场归一（直调 / 单测）；`null` = 无 body。
 */
export interface SignableRequestV3 extends SignableRequest {
  wireBody?: string | null
  /** 实际发送的请求头（大小写不敏感读取 `content-type` 与 `x-sign-ticket`）。 */
  headers?: SignHeaderMap
}

/** v3 签名上下文：每次签 / 重签都必须生成新的 timestamp + nonce（不得复用旧签名头）。 */
export interface SignV3RequestContext {
  timestamp: number
  nonce: string
  /** 当前会话 active kid（`sk1-...`） */
  kid: string
  /** AT 的 sid（32 位小写 hex）；服务端必须用 `req.user.sid` 而非客户端传值 */
  sid: string
}

/** v3 基础头（签名前即可确定；`X-Sign` 在签名后由 `buildSignV3RequestHeaders` 追加）。 */
export interface SignV3BaseHeaders {
  'X-Sign-Version': '3'
  'X-Timestamp': string
  'X-Nonce': string
}

export interface SignV3RequestHeaders extends SignV3BaseHeaders {
  'X-Sign': string
}

/** `prepareSignV3Request` 的产物：canonical + 归一后的请求事实 + 3 个基础头（尚未签名）。 */
export interface PreparedSignV3Request {
  raw: string
  target: { path: string; query?: string }
  contentType: string
  bodySha256Hex: string
  ticketId: string
  timestamp: number
  nonce: string
  kid: string
  sid: string
  /** `X-Sign-Version: 3` / `X-Timestamp` / `X-Nonce`（不含 `X-Sign`）。 */
  headers: SignV3BaseHeaders
}

interface PreparedSignV3Common {
  target: { path: string; query?: string }
  contentType: string
  bodySha256Hex: string
  ticketId: string
}

/** v3 / v3-pre 共用归一：target / body / content-type / ticketId 与 v2 同源。 */
function prepareSignV3Common(
  request: SignableRequestV3,
  timestamp: number,
  versionLabel: 'v3' | 'v3-pre',
): PreparedSignV3Common {
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new RangeError(`[sign-v3] invalid timestamp: ${String(timestamp)}`)
  }
  const target = normalizeRequestTarget(request)
  const headerContentType = readSignHeader(request.headers, 'content-type')

  let bodyText: string | null
  let contentType: string

  if (request.wireBody !== undefined) {
    bodyText = request.wireBody === '' ? null : request.wireBody
    if (bodyText === null) {
      contentType = ''
    } else {
      const declared = normalizeSignV2ContentType(headerContentType)
      if (declared !== '' && declared !== 'application/json') {
        throw new Error(
          `[sign-sdk] request signing ${versionLabel} only supports application/json bodies (got ${declared})`,
        )
      }
      contentType = 'application/json'
    }
  } else {
    const resolved = resolveSignV2WireBody(request.body, headerContentType)
    if (!resolved.ok) throw new Error(`[sign-sdk] ${resolved.reason}`)
    bodyText = resolved.body.text
    contentType = resolved.body.contentType
  }

  const bodySha256Hex = bytesToHex(sha256Bytes(utf8Bytes(bodyText ?? '')))
  const ticketId = readSignHeader(request.headers, RequestHeaders.SIGN_TICKET) ?? ''
  return { target, contentType, bodySha256Hex, ticketId }
}

/**
 * 按与 v2 同源口径归一请求并构造 v3 canonical（**不签名**）：target/body/content-type/ticketId 复用
 * v2 归一化（`wireBody` 优先，否则 `resolveSignV2WireBody`）；bodySha256Hex 取最终 wire 文本 UTF-8 字节。
 * 服务端用 `req.user.sid` 作为 `sid` 重建后对 `raw` 验签；**不要解析客户端传来的 raw**。
 */
export function prepareSignV3Request(
  request: SignableRequestV3,
  context: SignV3RequestContext,
  ua: string,
): PreparedSignV3Request {
  const common = prepareSignV3Common(request, context.timestamp, 'v3')
  const raw = buildSignV3Raw({
    method: request.method,
    path: common.target.path,
    ...(common.target.query === undefined ? {} : { query: common.target.query }),
    ...(common.contentType === '' ? {} : { contentType: common.contentType }),
    bodySha256Hex: common.bodySha256Hex,
    timestamp: context.timestamp,
    nonce: context.nonce,
    kid: context.kid,
    sid: context.sid,
    ...(common.ticketId === '' ? {} : { ticketId: common.ticketId }),
    ua,
  })

  const headers: SignV3BaseHeaders = {
    'X-Sign-Version': SIGN_V3_VERSION,
    'X-Timestamp': String(context.timestamp),
    'X-Nonce': context.nonce,
  }

  return {
    raw,
    target: common.target,
    contentType: common.contentType,
    bodySha256Hex: common.bodySha256Hex,
    ticketId: common.ticketId,
    timestamp: context.timestamp,
    nonce: context.nonce,
    kid: context.kid,
    sid: context.sid,
    headers,
  }
}

/**
 * 签名完成后组装 4 个 v3 请求头（`X-Sign-Version` / `X-Sign` / `X-Timestamp` / `X-Nonce`）。
 * `X-Sign-Ticket` 由请求层在签名前写入 `request.headers`（ticket 先入头、再签名）。
 */
export function buildSignV3RequestHeaders(
  prepared: PreparedSignV3Request,
  signature: string,
): SignV3RequestHeaders {
  return {
    'X-Sign-Version': SIGN_V3_VERSION,
    'X-Sign': formatSignV3Envelope(prepared.kid, signature),
    'X-Timestamp': String(prepared.timestamp),
    'X-Nonce': prepared.nonce,
  }
}

/* -------------------------------------------------------------------------- */
/* Pre-auth：设备级 pk1- / v3-pre canonical / envelope / prepare（未登录）       */
/* -------------------------------------------------------------------------- */

/** pre-auth canonical 入参（11 字段；`deviceId` 代 v3 的 `sid`）。 */
export interface SignV3PreRawParts {
  method: string
  path: string
  query?: string
  contentType?: string
  bodySha256Hex: string
  timestamp: number | string
  nonce: string
  /** `pk1-...`（与 X-Sign 信封一致） */
  kid: string
  /** 服务端 `resolveSignDeviceSource` 取得的 deviceId（浏览器 = 签名 DEVICE_ID cookie 原值） */
  deviceId: string
  ticketId?: string
  ua: string
}

/**
 * canonical v3-pre 唯一实现（未登录请求）：首行 `v3-pre` + 11 个长度前缀字段，末尾 LF；
 * 字段口径与 v3 相同，仅把 `sid` 换成 `deviceId`、kid 限定 `pk1-`。
 * 与 `v3`（`sk1-` + `sid`）域分隔、不可互换。
 */
export function buildSignV3PreRaw(parts: SignV3PreRawParts): string {
  if (!SIGN_V3_BODY_SHA256_PATTERN.test(parts.bodySha256Hex)) {
    throw new RangeError('[sign-v3-pre] bodySha256Hex must be a 64-char lowercase hex SHA-256')
  }
  if (!isSignV3PreAuthKid(parts.kid)) {
    throw new RangeError(`[sign-v3-pre] invalid pk1 kid: ${String(parts.kid)}`)
  }
  if (!isNonEmptyString(parts.deviceId)) {
    throw new RangeError('[sign-v3-pre] deviceId must not be empty')
  }
  if (!isSignV3Nonce(parts.nonce)) {
    throw new RangeError('[sign-v3-pre] nonce must be 32 lowercase hex chars')
  }
  const timestamp = normalizeSignV3Timestamp(parts.timestamp)

  const fields: readonly string[] = [
    parts.method.toUpperCase(),
    parts.path || '/',
    parts.query ?? '',
    normalizeSignV2ContentType(parts.contentType),
    parts.bodySha256Hex,
    timestamp,
    parts.nonce,
    parts.kid,
    parts.deviceId,
    parts.ticketId ?? '',
    parts.ua,
  ]

  const lines: string[] = ['v3-pre']
  for (const field of fields) lines.push(`${utf8ByteLength(field)}:${field}`)
  return lines.join(LF) + LF
}

/** 解析后的 pre-auth 信封（`kid` 为 `pk1-`；`signature` 为 base64url 64B `r||s`）。 */
export interface ParsedSignV3PreEnvelope {
  kid: string
  signature: string
}

/**
 * 解析 pre-auth 信封 `X-Sign: v3.<pk1-kid>.<signature>`；sk1 信封 / padding / 空白 / 多段 /
 * 错长度 / 非 base64url 字符全部返回 null（已登录 v3 与 pre-auth 严格分域）。
 */
export function parseSignV3PreEnvelope(value: string): ParsedSignV3PreEnvelope | null {
  if (typeof value !== 'string') return null
  const match = SIGN_V3_PREAUTH_ENVELOPE_PATTERN.exec(value)
  if (match === null) return null
  return { kid: match[1]!, signature: match[2]! }
}

/** 组装 pre-auth `X-Sign` 信封（kid 必须 `pk1-`；signature 86 字符；非法抛 RangeError）。 */
export function formatSignV3PreEnvelope(kid: string, signature: string): string {
  if (!isSignV3PreAuthKid(kid)) {
    throw new RangeError(`[sign-v3-pre] invalid pk1 kid: ${String(kid)}`)
  }
  if (!isSignV3Signature(signature)) {
    throw new RangeError('[sign-v3-pre] signature must be a 86-char base64url (64B r||s) string')
  }
  return `${SIGN_V3_ENVELOPE_PREFIX}${kid}.${signature}`
}

/** pre-auth 签名上下文：每次签 / 重签都必须生成新的 timestamp + nonce（不得复用旧签名头）。 */
export interface SignV3PreRequestContext {
  timestamp: number
  nonce: string
  /** 当前设备 active pre-auth kid（`pk1-...`） */
  kid: string
  /** 服务端 `resolveSignDeviceSource` 取到的 deviceId；客户端传自己当前的 deviceId */
  deviceId: string
}

/** pre-auth 待签请求形状与 v3 相同。 */
export type SignableRequestV3Pre = SignableRequestV3

export interface SignV3PreRequestHeaders extends SignV3BaseHeaders {
  'X-Sign': string
}

/** `prepareSignV3PreRequest` 的产物：canonical + 归一后的请求事实 + 3 个基础头（尚未签名）。 */
export interface PreparedSignV3PreRequest {
  raw: string
  target: { path: string; query?: string }
  contentType: string
  bodySha256Hex: string
  ticketId: string
  timestamp: number
  nonce: string
  kid: string
  deviceId: string
  /** `X-Sign-Version: 3` / `X-Timestamp` / `X-Nonce`（不含 `X-Sign`）。 */
  headers: SignV3BaseHeaders
}

/**
 * 构造 pre-auth canonical（**不签名**）：与 v3 共用 v2 同源归一化（target / body / content-type /
 * ticketId）。服务端用 `resolveSignDeviceSource` 得到的 `deviceId` 重建后对 `raw` 验签；
 * 未登录请求必须用 `pk1-`，**不得**用 `sid` / `sk1-`。
 */
export function prepareSignV3PreRequest(
  request: SignableRequestV3,
  context: SignV3PreRequestContext,
  ua: string,
): PreparedSignV3PreRequest {
  const common = prepareSignV3Common(request, context.timestamp, 'v3-pre')
  const raw = buildSignV3PreRaw({
    method: request.method,
    path: common.target.path,
    ...(common.target.query === undefined ? {} : { query: common.target.query }),
    ...(common.contentType === '' ? {} : { contentType: common.contentType }),
    bodySha256Hex: common.bodySha256Hex,
    timestamp: context.timestamp,
    nonce: context.nonce,
    kid: context.kid,
    deviceId: context.deviceId,
    ...(common.ticketId === '' ? {} : { ticketId: common.ticketId }),
    ua,
  })

  const headers: SignV3BaseHeaders = {
    'X-Sign-Version': SIGN_V3_VERSION,
    'X-Timestamp': String(context.timestamp),
    'X-Nonce': context.nonce,
  }

  return {
    raw,
    target: common.target,
    contentType: common.contentType,
    bodySha256Hex: common.bodySha256Hex,
    ticketId: common.ticketId,
    timestamp: context.timestamp,
    nonce: context.nonce,
    kid: context.kid,
    deviceId: context.deviceId,
    headers,
  }
}

/**
 * 签名完成后组装 4 个 pre-auth 请求头（`X-Sign-Version` / `X-Sign: v3.<pk1-kid>.<sig>` /
 * `X-Timestamp` / `X-Nonce`）。`X-Sign-Ticket` 仍由请求层在签名前写入 `request.headers`。
 */
export function buildSignV3PreRequestHeaders(
  prepared: PreparedSignV3PreRequest,
  signature: string,
): SignV3PreRequestHeaders {
  return {
    'X-Sign-Version': SIGN_V3_VERSION,
    'X-Sign': formatSignV3PreEnvelope(prepared.kid, signature),
    'X-Timestamp': String(prepared.timestamp),
    'X-Nonce': prepared.nonce,
  }
}

/* -------------------------------------------------------------------------- */
/* 会话 key 指纹 / kid（与 @walnut/crypto-sdk/p256 的 p256Fingerprint 同口径）  */
/* -------------------------------------------------------------------------- */

/**
 * 指纹输入：SPKI DER 字节，或 SPKI DER 的 base64url 文本（无 padding；兼容标准 base64）。
 * 这里只做 SHA-256；SPKI 的 DER / P-256 曲线合法性由 `@walnut/crypto-sdk` 严格解析校验。
 */
export type SessionKeySpkiInput = string | Uint8Array

function resolveSpkiBytes(spki: SessionKeySpkiInput): Uint8Array {
  if (typeof spki === 'string') {
    if (spki.length === 0) throw new RangeError('[sign-v3] spki must not be empty')
    return base64ToBytesFlexible(spki)
  }
  if (!(spki instanceof Uint8Array)) {
    throw new TypeError('[sign-v3] spki must be a base64url string or Uint8Array')
  }
  if (spki.length === 0) throw new RangeError('[sign-v3] spki must not be empty')
  return spki
}

/** `fp = hex(SHA-256(SPKI DER))`（64 位小写 hex；与 `@walnut/crypto-sdk/p256` 的 `p256Fingerprint().fp` 同值）。 */
export function sessionKeyFingerprint(spki: SessionKeySpkiInput): string {
  return bytesToHex(sha256Bytes(resolveSpkiBytes(spki)))
}

/**
 * `kid = 'sk1-' + base64url(SHA-256(SPKI DER)[0..12])`（12B → 16 字符，总长 20）。
 * 确定性公钥指纹前缀（非秘密）；服务端登记时由 SPKI 重算并校验客户端提交的 kid。
 */
export function sessionKeyKidForSpki(spki: SessionKeySpkiInput): string {
  return `sk1-${bytesToBase64Url(sha256Bytes(resolveSpkiBytes(spki)).slice(0, 12))}`
}

/** 设备 pre-auth key 公钥指纹（与 `sessionKeyFingerprint` 同一算法；独立命名避免与 sk1 混用）。 */
export function preAuthKeyFingerprint(spki: SessionKeySpkiInput): string {
  return sessionKeyFingerprint(spki)
}

/**
 * `kid = 'pk1-' + base64url(SHA-256(SPKI DER)[0..12])`（12B → 16 字符，总长 20）。
 * 设备级 pre-auth key 的确定性公钥指纹前缀（非秘密）；与 `sk1-` 会话 key 分域、不互换。
 */
export function preAuthKeyKidForSpki(spki: SessionKeySpkiInput): string {
  return `${SIGN_V3_PREAUTH_KID_PREFIX}${bytesToBase64Url(sha256Bytes(resolveSpkiBytes(spki)).slice(0, 12))}`
}

/* -------------------------------------------------------------------------- */
/* 会话 key PoP 原文（register / rotate；与 v3 canonical 域分离）                */
/* -------------------------------------------------------------------------- */

export type SessionKeyPopPurpose = 'register' | 'rotate'

/**
 * PoP 原文入参（12 字段，顺序见 `SESSION_KEY_POP_FIELDS`）：
 * `purpose, sid, userId, deviceId, kid, alg, spkiSha256Hex, previousKid, challengeId, challenge,
 *  issuedAt, expiresAt`；首行 domain `walnut-session-key-pop-v1`。
 *
 * - `purpose` 绑定进原文：register 签名不能用于 rotate，反之亦然。
 * - `previousKid`：register 必须空串 / 省略；rotate 必须是当前 activeKid 且 ≠ 新 `kid`。
 * - `spkiSha256Hex` = `sessionKeyFingerprint(spki)`（SPKI DER 的 SHA-256；kid 也由同一 hash 派生）。
 * - `challengeId` / `challenge` / `issuedAt` / `expiresAt` 由服务端 challenge 响应给出（TTL 120s）。
 */
export interface SessionKeyPopRawParts {
  purpose: SessionKeyPopPurpose
  sid: string
  userId: string
  deviceId: string
  kid: string
  /** 目前只允许 `ES256`（运行时校验；不参与算法协商）。 */
  alg: string
  spkiSha256Hex: string
  /** register 省略 / `''`；rotate 传当前 activeKid */
  previousKid?: string
  challengeId: string
  challenge: string
  issuedAt: number
  expiresAt: number
}

function popPreviousKidIsValid(
  purpose: SessionKeyPopPurpose,
  previousKid: string,
  kid: string,
): boolean {
  if (purpose === 'register') return previousKid === ''
  return isSignV3Kid(previousKid) && previousKid !== kid
}

/**
 * 构造会话 P-256 PoP 原文：首行 domain `walnut-session-key-pop-v1`，随后 12 个
 * `<utf8字节长度>:<原文>` 字段行，末尾 LF（与 v2/v3 canonical 同风格）。
 * 只用于登记 / 轮换，不可当业务请求签名；v3 canonical 也不可用于 PoP。
 */
export function buildSessionKeyPopRaw(parts: SessionKeyPopRawParts): string {
  if (parts.purpose !== 'register' && parts.purpose !== 'rotate') {
    throw new RangeError(`[session-key-pop] invalid purpose: ${String(parts.purpose)}`)
  }
  if (!isSignV3Sid(parts.sid)) {
    throw new RangeError('[session-key-pop] sid must be 32 lowercase hex chars')
  }
  if (!isNonEmptyString(parts.userId)) {
    throw new RangeError('[session-key-pop] userId must not be empty')
  }
  if (!isNonEmptyString(parts.deviceId)) {
    throw new RangeError('[session-key-pop] deviceId must not be empty')
  }
  if (!isSignV3Kid(parts.kid)) {
    throw new RangeError(`[session-key-pop] invalid kid: ${String(parts.kid)}`)
  }
  if (parts.alg !== SIGN_V3_ALG) {
    throw new RangeError(`[session-key-pop] alg must be ${SIGN_V3_ALG}`)
  }
  if (!SIGN_V3_BODY_SHA256_PATTERN.test(parts.spkiSha256Hex)) {
    throw new RangeError('[session-key-pop] spkiSha256Hex must be a 64-char lowercase hex SHA-256')
  }
  const previousKid = parts.previousKid ?? ''
  if (!popPreviousKidIsValid(parts.purpose, previousKid, parts.kid)) {
    throw new RangeError(
      parts.purpose === 'register'
        ? '[session-key-pop] register must not carry previousKid'
        : '[session-key-pop] rotate requires a valid previousKid different from kid',
    )
  }
  if (!isNonEmptyString(parts.challengeId)) {
    throw new RangeError('[session-key-pop] challengeId must not be empty')
  }
  if (!isNonEmptyString(parts.challenge)) {
    throw new RangeError('[session-key-pop] challenge must not be empty')
  }
  const issuedAt = normalizeSignV3Timestamp(parts.issuedAt)
  const expiresAt = normalizeSignV3Timestamp(parts.expiresAt)

  const fields: readonly string[] = [
    parts.purpose,
    parts.sid,
    parts.userId,
    parts.deviceId,
    parts.kid,
    parts.alg,
    parts.spkiSha256Hex,
    previousKid,
    parts.challengeId,
    parts.challenge,
    issuedAt,
    expiresAt,
  ]

  const lines: string[] = [SESSION_KEY_POP_DOMAIN]
  for (const field of fields) lines.push(`${utf8ByteLength(field)}:${field}`)
  return lines.join(LF) + LF
}

interface PopCursor {
  index: number
}

/** 读取一个 UTF-16 码元（或代理对）对应的 UTF-8 字节数与消耗的码元数（与 `utf8ByteLength` 同口径）。 */
function utf8UnitSpan(value: string, index: number): { bytes: number; units: number } {
  const code = value.charCodeAt(index)
  if (code < 0x80) return { bytes: 1, units: 1 }
  if (code < 0x800) return { bytes: 2, units: 1 }
  if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
    const next = value.charCodeAt(index + 1)
    if (next >= 0xdc00 && next <= 0xdfff) return { bytes: 4, units: 2 }
  }
  return { bytes: 3, units: 1 }
}

/** 按 `<len>:<value>\n` 严格读取一个字段：len 必须是规范十进制 UTF-8 字节数，且值后必须紧跟 LF。 */
function readPopField(raw: string, cursor: PopCursor): string | null {
  const colon = raw.indexOf(':', cursor.index)
  if (colon <= cursor.index) return null
  const digits = raw.slice(cursor.index, colon)
  if (!/^(0|[1-9]\d{0,8})$/.test(digits)) return null

  const expectedBytes = Number(digits)
  let index = colon + 1
  let bytes = 0
  while (bytes < expectedBytes) {
    if (index >= raw.length) return null
    const span = utf8UnitSpan(raw, index)
    bytes += span.bytes
    index += span.units
    if (bytes > expectedBytes) return null
  }
  if (raw[index] !== LF) return null

  const value = raw.slice(colon + 1, index)
  cursor.index = index + 1
  return value
}

/**
 * 严格解析 PoP 原文 → 结构化 parts（与服务端重建原文后逐字节对拍；**不要**以解析结果替代
 * 从服务端存储的 challenge / 会话事实重建原文）。任何偏差（domain、长度前缀、字段数、
 * 多余尾巴、purpose / previousKid / alg / 格式规则）返回 null。
 */
export function parseSessionKeyPopRaw(raw: string): SessionKeyPopRawParts | null {
  if (typeof raw !== 'string' || !raw.startsWith(`${SESSION_KEY_POP_DOMAIN}${LF}`)) return null
  const cursor: PopCursor = { index: SESSION_KEY_POP_DOMAIN.length + 1 }
  const values: string[] = []
  for (let index = 0; index < 12; index += 1) {
    const value = readPopField(raw, cursor)
    if (value === null) return null
    values.push(value)
  }
  if (cursor.index !== raw.length) return null

  const [
    purpose,
    sid,
    userId,
    deviceId,
    kid,
    alg,
    spkiSha256Hex,
    previousKid,
    challengeId,
    challenge,
    issuedAtRaw,
    expiresAtRaw,
  ] = values as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ]

  if (purpose !== 'register' && purpose !== 'rotate') return null
  if (!isSignV3Sid(sid)) return null
  if (!isNonEmptyString(userId) || !isNonEmptyString(deviceId)) return null
  if (!isSignV3Kid(kid)) return null
  if (alg !== SIGN_V3_ALG) return null
  if (!SIGN_V3_BODY_SHA256_PATTERN.test(spkiSha256Hex)) return null
  if (!popPreviousKidIsValid(purpose, previousKid, kid)) return null
  if (!isNonEmptyString(challengeId) || !isNonEmptyString(challenge)) return null
  const issuedAt = parseSignV3Timestamp(issuedAtRaw)
  const expiresAt = parseSignV3Timestamp(expiresAtRaw)
  if (issuedAt === null || expiresAt === null) return null

  return {
    purpose,
    sid,
    userId,
    deviceId,
    kid,
    alg,
    spkiSha256Hex,
    previousKid,
    challengeId,
    challenge,
    issuedAt,
    expiresAt,
  }
}

/* -------------------------------------------------------------------------- */
/* 设备 pre-auth key PoP 原文（仅 register；与 session-key PoP / v3 域分离）      */
/* -------------------------------------------------------------------------- */

export type PreAuthKeyPopPurpose = 'register'

/**
 * 设备 pre-auth key PoP 入参（9 字段，顺序见 `SIGN_V3_PREAUTH_POP_FIELDS`）：
 * `purpose, deviceId, kid, alg, spkiSha256Hex, challengeId, nonce, issuedAt, expiresAt`；
 * 首行 domain `walnut-preauth-key-pop-v1`。
 *
 * - `purpose` 仅 `register`（本轮不做独立 rotate；RSA 换钥 / reset 后重新登记）。
 * - `deviceId` 来自服务端 `resolveSignDeviceSource`（浏览器签名 DEVICE_ID cookie）。
 * - `nonce` 是设备 RSA challenge 解出的明文（base64url 43 字符），证明同时持有设备 RSA 私钥。
 * - `challengeId` / `issuedAt` / `expiresAt` 来自 `/security/sign/challenge` 响应（TTL 120s）。
 */
export interface PreAuthKeyPopRawParts {
  purpose: PreAuthKeyPopPurpose
  deviceId: string
  kid: string
  alg: string
  spkiSha256Hex: string
  challengeId: string
  nonce: string
  issuedAt: number
  expiresAt: number
}

/**
 * 构造设备 pre-auth key PoP 原文：首行 domain `walnut-preauth-key-pop-v1` + 9 个长度前缀字段 + 末尾 LF。
 * 只用于（复用设备 RSA PoP 的）登记流程，不可当请求签名；v3 / v3-pre canonical 也不可用于 PoP。
 */
export function buildPreAuthKeyPopRaw(parts: PreAuthKeyPopRawParts): string {
  if (parts.purpose !== 'register') {
    throw new RangeError(`[preauth-key-pop] invalid purpose: ${String(parts.purpose)}`)
  }
  if (!isNonEmptyString(parts.deviceId)) {
    throw new RangeError('[preauth-key-pop] deviceId must not be empty')
  }
  if (!isSignV3PreAuthKid(parts.kid)) {
    throw new RangeError(`[preauth-key-pop] invalid pk1 kid: ${String(parts.kid)}`)
  }
  if (parts.alg !== SIGN_V3_ALG) {
    throw new RangeError(`[preauth-key-pop] alg must be ${SIGN_V3_ALG}`)
  }
  if (!SIGN_V3_BODY_SHA256_PATTERN.test(parts.spkiSha256Hex)) {
    throw new RangeError('[preauth-key-pop] spkiSha256Hex must be a 64-char lowercase hex SHA-256')
  }
  if (!isNonEmptyString(parts.challengeId)) {
    throw new RangeError('[preauth-key-pop] challengeId must not be empty')
  }
  if (!isNonEmptyString(parts.nonce)) {
    throw new RangeError('[preauth-key-pop] nonce must not be empty')
  }
  const issuedAt = normalizeSignV3Timestamp(parts.issuedAt)
  const expiresAt = normalizeSignV3Timestamp(parts.expiresAt)

  const fields: readonly string[] = [
    parts.purpose,
    parts.deviceId,
    parts.kid,
    parts.alg,
    parts.spkiSha256Hex,
    parts.challengeId,
    parts.nonce,
    issuedAt,
    expiresAt,
  ]

  const lines: string[] = [SIGN_V3_PREAUTH_POP_DOMAIN]
  for (const field of fields) lines.push(`${utf8ByteLength(field)}:${field}`)
  return lines.join(LF) + LF
}

/**
 * 严格解析 pre-auth key PoP 原文 → parts；任何偏差（domain、长度前缀、字段数、多余尾巴、
 * purpose / kid / alg / 格式规则）返回 null。服务端应以存储的 challenge + 请求事实重建原文，
 * 不要以解析结果替代重建。
 */
export function parsePreAuthKeyPopRaw(raw: string): PreAuthKeyPopRawParts | null {
  if (typeof raw !== 'string' || !raw.startsWith(`${SIGN_V3_PREAUTH_POP_DOMAIN}${LF}`)) return null
  const cursor: PopCursor = { index: SIGN_V3_PREAUTH_POP_DOMAIN.length + 1 }
  const values: string[] = []
  for (let index = 0; index < 9; index += 1) {
    const value = readPopField(raw, cursor)
    if (value === null) return null
    values.push(value)
  }
  if (cursor.index !== raw.length) return null

  const [
    purpose,
    deviceId,
    kid,
    alg,
    spkiSha256Hex,
    challengeId,
    nonce,
    issuedAtRaw,
    expiresAtRaw,
  ] = values as [string, string, string, string, string, string, string, string, string]

  if (purpose !== 'register') return null
  if (!isNonEmptyString(deviceId)) return null
  if (!isSignV3PreAuthKid(kid)) return null
  if (alg !== SIGN_V3_ALG) return null
  if (!SIGN_V3_BODY_SHA256_PATTERN.test(spkiSha256Hex)) return null
  if (!isNonEmptyString(challengeId) || !isNonEmptyString(nonce)) return null
  const issuedAt = parseSignV3Timestamp(issuedAtRaw)
  const expiresAt = parseSignV3Timestamp(expiresAtRaw)
  if (issuedAt === null || expiresAt === null) return null

  return {
    purpose,
    deviceId,
    kid,
    alg,
    spkiSha256Hex,
    challengeId,
    nonce,
    issuedAt,
    expiresAt,
  }
}

/* -------------------------------------------------------------------------- */
/* v2 canonical / epoch / envelope（真源 = @walnut/utils/sign-raw；v2-protocol 转发） */
/* -------------------------------------------------------------------------- */

export type { SignableRequest } from './types'
export {
  buildSignV2Info,
  buildSignV2Raw,
  formatSignV2Envelope,
  MINIAPP_SIGN_UA,
  normalizeRequestTarget,
  normalizeSignV2ContentType,
  parseSignV2Envelope,
  resolveSignV2WireBody,
  SIGN_V2_EPOCH_MS,
  SIGN_V2_FUTURE_SKEW_MS,
  SIGN_V2_NONCE_TTL_SECONDS,
  SIGN_V2_PAST_SKEW_MS,
  SIGN_V2_VERSION,
  signV2EpochForKid,
  signV2EpochForTimestamp,
  signV2EpochsForVerification,
  signV2KidForEpoch,
  utf8ByteLength,
} from './v2-protocol'
export type {
  ParsedSignV2Envelope,
  SignV2Purpose,
  SignV2RawParts,
  SignV2WireBody,
  SignV2WireBodyResolution,
} from './v2-protocol'

/* -------------------------------------------------------------------------- */
/* nonce（32 位小写十六进制；两种既有口径并存，不合并）                          */
/* -------------------------------------------------------------------------- */

/**
 * 请求签名 nonce（32 位小写十六进制，服务端 `NONCE_REGEX` 要求）。
 * - `generateSignNonce(now)`：mobile-app 会话签名 = 16 hex 时间戳 + 16 hex 随机；
 * - `generateNonce()`：admin 浏览器签名 = 16 字节随机。
 * nonce 不是秘密，只要求每次请求唯一；防重放由服务端 Redis 原子写入保证。
 */

/** 服务端 `SignGuard` 的 nonce 形态：32 位十六进制（大小写不敏感）。 */
export const SIGN_NONCE_PATTERN = /^[0-9a-f]{32}$/i

/** 生成 16 位十六进制随机段（8 字节）；无 WebCrypto 时用两次 32 位随机拼接，避免超安全整数。 */
function randomHex16(): string {
  const cryptoApi = globalThis.crypto

  if (cryptoApi !== undefined && typeof cryptoApi.getRandomValues === 'function') {
    const bytes = new Uint8Array(8)
    cryptoApi.getRandomValues(bytes)
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  }

  // 非安全上下文 / 老 WebView：两次 32 位随机各 8 hex，拼成 16 hex。
  const high = Math.floor(Math.random() * 0x1_0000_0000) >>> 0
  const low = Math.floor(Math.random() * 0x1_0000_0000) >>> 0
  return `${high.toString(16).padStart(8, '0')}${low.toString(16).padStart(8, '0')}`
}

/** native 会话签名 nonce：16 hex 时间戳 + 16 hex 随机（32 位十六进制）。 */
export function generateSignNonce(now = Date.now()): string {
  const timePart = Math.floor(now).toString(16).padStart(16, '0').slice(-16)
  return `${timePart}${randomHex16()}`
}

/** 浏览器（admin）签名 nonce：16 字节随机 → 32 位十六进制（与 `@walnut/utils/nonce` 同形）。 */
export function generateNonce(): string {
  const cryptoApi = globalThis.crypto

  if (cryptoApi !== undefined && typeof cryptoApi.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    cryptoApi.getRandomValues(bytes)
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  }

  let hex = ''
  for (let index = 0; index < 4; index += 1) {
    hex += (Math.floor(Math.random() * 0x1_0000_0000) >>> 0).toString(16).padStart(8, '0')
  }
  return hex
}

/** 判断字符串是否符合服务端 nonce 形态（32 位十六进制）。 */
export function isValidSignNonce(value: string): boolean {
  return SIGN_NONCE_PATTERN.test(value)
}

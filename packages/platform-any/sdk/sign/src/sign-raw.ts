import type { SignableRequest } from './types'
/**
 * 签名原文规范化。
 *
 * `buildSignRaw` / `splitPathAndQuery` / `stripApiPrefix` / `MINIAPP_SIGN_UA` 直接复用
 * `@walnut/utils/sign-raw` —— 它与服务端 `SignGuard` 消费同一份源码（ADR 0026），
 * 本包不复制一份「看起来一样」的实现，只在其上补签名封装与宿主端口。
 * 构建时该依赖会被内联进产物（见 `tsdown.config.ts`），dist 无外部 import。
 */
import {
  MINIAPP_SIGN_UA as CANONICAL_MINIAPP_SIGN_UA,
  SIGN_V2_EPOCH_MS as CANONICAL_SIGN_V2_EPOCH_MS,
  SIGN_V2_FUTURE_SKEW_MS as CANONICAL_SIGN_V2_FUTURE_SKEW_MS,
  SIGN_V2_NONCE_TTL_SECONDS as CANONICAL_SIGN_V2_NONCE_TTL_SECONDS,
  SIGN_V2_PAST_SKEW_MS as CANONICAL_SIGN_V2_PAST_SKEW_MS,
  SIGN_V2_VERSION as CANONICAL_SIGN_V2_VERSION,
  buildSignRaw as canonicalBuildSignRaw,
  buildSignV2Info as canonicalBuildSignV2Info,
  buildSignV2Raw as canonicalBuildSignV2Raw,
  formatSignV2Envelope as canonicalFormatSignV2Envelope,
  normalizeSignV2ContentType as canonicalNormalizeSignV2ContentType,
  parseSignV2Envelope as canonicalParseSignV2Envelope,
  resolveSignV2WireBody as canonicalResolveSignV2WireBody,
  signV2EpochForKid as canonicalSignV2EpochForKid,
  signV2EpochForTimestamp as canonicalSignV2EpochForTimestamp,
  signV2EpochsForVerification as canonicalSignV2EpochsForVerification,
  signV2KidForEpoch as canonicalSignV2KidForEpoch,
  splitPathAndQuery as canonicalSplitPathAndQuery,
  stripApiPrefix as canonicalStripApiPrefix,
} from '@walnut/utils/sign-raw'
/**
 * 与 `@walnut/utils/sign-raw` 的 v2 公共类型逐字段一致；显式重声明使 dist 的 `.d.ts`
 * 自包含、不引用 workspace 包类型（与上面的 `SignRawParts` 同口径）。
 */
export interface ParsedSignV2Envelope {
  kid: string
  epoch: number
  hmac: string
}

export type SignV2Purpose = 'request' | 'anonymous-request' | 'response' | 'ticket'

export interface SignV2RawParts {
  method: string
  path: string
  query?: string
  contentType?: string
  bodySha256Hex: string
  timestamp: number
  nonce: string
  kid: string
  ticketId?: string
  ua: string
}

export interface SignV2WireBody {
  text: string | null
  contentType: string
}

export type SignV2WireBodyResolution =
  | { ok: true; body: SignV2WireBody }
  | { ok: false; reason: string }

/**
 * 签名原文的 parts（与 `@walnut/utils/sign-raw` 的 `SignRawParts` 逐字段一致）。
 * 这里显式重声明接口派生自的公共类型，是为了让 dist 的 `.d.ts` 自包含、不引用 workspace 包类型。
 */
export interface SignRawParts {
  method: string
  path: string
  query?: string
  body?: unknown
  timestamp: number
  nonce: string
  ua: string
}

/** native 通道固定 UA（值来自 `@walnut/utils/sign-raw` 的唯一真源）。 */
export const MINIAPP_SIGN_UA: string = CANONICAL_MINIAPP_SIGN_UA

/** 构造签名原文：直接委托 `@walnut/utils/sign-raw`（与服务端 SignGuard 同源，不是复制实现）。 */
export function buildSignRaw(parts: SignRawParts): string {
  return canonicalBuildSignRaw(parts)
}

/** 拆分 `url` 为 path + query 原文（不做解码/重新编码）。 */
export function splitPathAndQuery(url: string): { path: string; query?: string } {
  return canonicalSplitPathAndQuery(url)
}

/** 剥离 `/{apiPrefix}/v{apiVersion}` 前缀（与 service 端旧实现同正则）。 */
export function stripApiPrefix(
  path: string,
  apiPrefix: string,
  apiVersion: string | number,
): string {
  return canonicalStripApiPrefix(path, apiPrefix, apiVersion)
}

/** JSON 体（普通对象 / 数组）才做 wire 归一；类实例 / FormData 等维持原样。 */
function isJsonContainer(value: unknown): value is object {
  if (Array.isArray(value)) return true
  if (value === null || typeof value !== 'object') return false

  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * 按真实 wire 的 `JSON.stringify` 归一请求体（对齐服务端 `express.json()` 后的 `req.body`）：
 * 字符串先尝试 JSON 解析（失败保留原串）；普通对象 / 数组做 JSON 往返——`undefined` 丢弃、
 * `NaN`→`null`、`Date`→ISO、`toJSON` 生效，否则这些值会被签进 raw 而服务端看不到（40112）；
 * 其他值（类实例 / FormData 等非 JSON 体）原样返回。
 */
export function normalizeSignBody(body: unknown): unknown {
  if (typeof body === 'string') {
    try {
      return JSON.parse(body) as unknown
    } catch {
      return body
    }
  }

  if (!isJsonContainer(body)) return body

  try {
    return JSON.parse(JSON.stringify(body)) as unknown
  } catch {
    // BigInt / 循环引用等无法 JSON 序列化的体：保持原值（由宿主 / 传输层处理）。
    return body
  }
}

/**
 * 统一 path / query：path 自带 `?query` 先拆开；显式 query 按 `&` 合并；空 path 回落 `/`；
 * 无 query 返回 undefined（raw 不出现 `?`）；query 原文按字节保留，不做解码 / 重编码。
 */
export function normalizeRequestTarget(request: Pick<SignableRequest, 'path' | 'query'>): {
  path: string
  query?: string
} {
  const split = splitPathAndQuery(request.path || '/')
  const path = split.path || '/'
  const parts = [split.query, request.query].filter((part): part is string => part !== undefined)

  if (parts.length === 0) return { path }

  return { path, query: parts.join('&') }
}

/* -------------------------------------------------------------------------- */
/* Sign v2 协议 helper（与服务端 / `@walnut/utils/sign-raw` 同一份真源）        */
/* -------------------------------------------------------------------------- */

export const SIGN_V2_VERSION: string = CANONICAL_SIGN_V2_VERSION
export const SIGN_V2_EPOCH_MS: number = CANONICAL_SIGN_V2_EPOCH_MS
export const SIGN_V2_PAST_SKEW_MS: number = CANONICAL_SIGN_V2_PAST_SKEW_MS
export const SIGN_V2_FUTURE_SKEW_MS: number = CANONICAL_SIGN_V2_FUTURE_SKEW_MS
export const SIGN_V2_NONCE_TTL_SECONDS: number = CANONICAL_SIGN_V2_NONCE_TTL_SECONDS

export function buildSignV2Info(purpose: SignV2Purpose, epoch: number): string {
  return canonicalBuildSignV2Info(purpose, epoch)
}

export function buildSignV2Raw(parts: SignV2RawParts): string {
  return canonicalBuildSignV2Raw(parts)
}

export function normalizeSignV2ContentType(value: string | undefined | null): string {
  return canonicalNormalizeSignV2ContentType(value)
}

export function resolveSignV2WireBody(
  body: unknown,
  headerContentType?: string | null,
): SignV2WireBodyResolution {
  return canonicalResolveSignV2WireBody(body, headerContentType)
}

export function signV2EpochForTimestamp(timestampMs: number): number {
  return canonicalSignV2EpochForTimestamp(timestampMs)
}

export function signV2KidForEpoch(epoch: number): string {
  return canonicalSignV2KidForEpoch(epoch)
}

export function signV2EpochForKid(kid: string): number | null {
  return canonicalSignV2EpochForKid(kid)
}

export function signV2EpochsForVerification(nowMs: number, timestampMs: number): number[] {
  return canonicalSignV2EpochsForVerification(nowMs, timestampMs)
}

export function parseSignV2Envelope(value: string): ParsedSignV2Envelope | null {
  return canonicalParseSignV2Envelope(value)
}

export function formatSignV2Envelope(kid: string, hmac: string): string {
  return canonicalFormatSignV2Envelope(kid, hmac)
}

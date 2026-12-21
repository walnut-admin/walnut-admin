/**
 * Sign v2 协议 helper 的**唯一转发层**：真源在 `@walnut/utils/sign-raw`（server SignGuard 与客户端
 * 消费同一份源码，ADR 0026），本包不复制实现，只做零逻辑委托 + 显式重声明类型（让 dist 的 `.d.ts`
 * 自包含、不引用 workspace 包类型）。由 `@walnut/sign-sdk/protocol` re-export。
 */
import type { SignableRequest } from './types'
import {
  MINIAPP_SIGN_UA as CANONICAL_MINIAPP_SIGN_UA,
  SIGN_V2_EPOCH_MS as CANONICAL_SIGN_V2_EPOCH_MS,
  SIGN_V2_FUTURE_SKEW_MS as CANONICAL_SIGN_V2_FUTURE_SKEW_MS,
  SIGN_V2_NONCE_TTL_SECONDS as CANONICAL_SIGN_V2_NONCE_TTL_SECONDS,
  SIGN_V2_PAST_SKEW_MS as CANONICAL_SIGN_V2_PAST_SKEW_MS,
  SIGN_V2_VERSION as CANONICAL_SIGN_V2_VERSION,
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
  utf8ByteLength as canonicalUtf8ByteLength,
} from '@walnut/utils/sign-raw'

/** 与 `@walnut/utils/sign-raw` 的 v2 公共类型逐字段一致（显式重声明使 d.ts 自包含）。 */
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

/** native 通道固定 UA（值来自 `@walnut/utils/sign-raw` 的唯一真源）。 */
export const MINIAPP_SIGN_UA: string = CANONICAL_MINIAPP_SIGN_UA

export const SIGN_V2_VERSION: string = CANONICAL_SIGN_V2_VERSION
export const SIGN_V2_EPOCH_MS: number = CANONICAL_SIGN_V2_EPOCH_MS
export const SIGN_V2_PAST_SKEW_MS: number = CANONICAL_SIGN_V2_PAST_SKEW_MS
export const SIGN_V2_FUTURE_SKEW_MS: number = CANONICAL_SIGN_V2_FUTURE_SKEW_MS
export const SIGN_V2_NONCE_TTL_SECONDS: number = CANONICAL_SIGN_V2_NONCE_TTL_SECONDS

export function utf8ByteLength(value: string): number {
  return canonicalUtf8ByteLength(value)
}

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

/**
 * 统一 path / query：path 自带 `?query` 先拆开；显式 query 按 `&` 合并；空 path 回落 `/`；
 * 无 query 返回 undefined（raw 不出现 `?`）；query 原文按字节保留，不做解码 / 重编码。
 */
export function normalizeRequestTarget(request: Pick<SignableRequest, 'path' | 'query'>): {
  path: string
  query?: string
} {
  const split = canonicalSplitPathAndQuery(request.path || '/')
  const path = split.path || '/'
  const parts = [split.query, request.query].filter((part): part is string => part !== undefined)

  if (parts.length === 0) return { path }

  return { path, query: parts.join('&') }
}

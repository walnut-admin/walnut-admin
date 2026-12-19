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
  buildSignRaw as canonicalBuildSignRaw,
  splitPathAndQuery as canonicalSplitPathAndQuery,
  stripApiPrefix as canonicalStripApiPrefix,
} from '@walnut/utils/sign-raw'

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

/**
 * 把请求体归一成「服务端 `express.json()` 解析后」的形态：
 * 字符串先尝试按 JSON 解析，解析失败则保留原字符串（例如非 JSON 的原始体）。
 */
export function normalizeSignBody(body: unknown): unknown {
  if (typeof body !== 'string') return body

  try {
    return JSON.parse(body) as unknown
  } catch {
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

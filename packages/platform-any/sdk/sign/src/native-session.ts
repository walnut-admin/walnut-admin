/**
 * native 会话签名（服务端 `SignGuard` 的 `mode === 'session'` 分支；miniapp / mobile-app 共用）。
 * raw = METHOD|业务path?query|扁平 body 排序串|timestamp=…|nonce=…|ua=walnut-miniapp；
 * 默认输出最小三头：`X-Sign: v1.<kid>.<hmac>` / `X-Nonce`（32 hex）/ `X-Timestamp`（epoch ms，±5 分钟）；
 * `kid` = 原 `X-Sign-Key-Id`（signKeyId），`hmac` = `hex(HMAC-SHA256(raw, signKey))`；不再发 Mode / KeyId。
 * 旧头常量与 legacy 构造器仅保留给兼容窗口 / 迁移测试；path 用业务路由，不含 baseURL / /api/v1。
 * signKey / signKeyId 由调用方注入（单飞签发与存储仍由各端 ensureSignKey 负责）；
 * wire 格式/解析与 `@walnut/utils/sign-header`、服务端 `SignGuard` 同源。
 * LINK: apps/docs/src/zh-CN/content/shared/sign-sdk.md
 */
import type { SignableRequest, SignedRequest, Signer } from './types'
import { RequestHeaders } from '@walnut/contract/http'
import {
  NATIVE_SIGN_FORMAT_VERSION as CANONICAL_NATIVE_SIGN_FORMAT_VERSION,
  NATIVE_SIGN_HMAC_PATTERN as CANONICAL_NATIVE_SIGN_HMAC_PATTERN,
  NATIVE_SIGN_KID_PATTERN as CANONICAL_NATIVE_SIGN_KID_PATTERN,
  NATIVE_SIGN_V1_PREFIX as CANONICAL_NATIVE_SIGN_V1_PREFIX,
  formatNativeSignHeaderValue as canonicalFormatNativeSignHeaderValue,
  isNativeSignV1Value as canonicalIsNativeSignV1Value,
  parseNativeSignHeaderValue as canonicalParseNativeSignHeaderValue,
} from '@walnut/utils/sign-header'
import { hmacSha256Hex, signHmacSha256Hex } from './hmac-sha256'
import { generateSignNonce } from './nonce'
import { buildRequestRaw } from './request-signer'
import { MINIAPP_SIGN_UA } from './sign-raw'

export { signHmacSha256Hex } from './hmac-sha256'
export { generateSignNonce } from './nonce'
export type { SignableRequest } from './types'

/**
 * 以下 v1 wire 常量 / 类型 / 解析函数是 `@walnut/utils/sign-header` 的薄转发（真源在 utils，
 * 客户端 `sign-sdk` 与服务端 `SignGuard` 各算各的必然漂移）。这里显式重声明类型并委托，
 * 与 `sign-raw.ts` 同因：dist 的 `.d.ts` 要自包含、不引用 workspace 包类型。
 */
export const NATIVE_SIGN_V1_PREFIX: string = CANONICAL_NATIVE_SIGN_V1_PREFIX
export const NATIVE_SIGN_FORMAT_VERSION: 'v1' = CANONICAL_NATIVE_SIGN_FORMAT_VERSION
export const NATIVE_SIGN_KID_PATTERN: RegExp = CANONICAL_NATIVE_SIGN_KID_PATTERN
export const NATIVE_SIGN_HMAC_PATTERN: RegExp = CANONICAL_NATIVE_SIGN_HMAC_PATTERN

export type NativeSignHeaderFormat = 'v1' | 'legacy'
export interface NativeSignEnvelope {
  format: 'v1'
  kid: string
  hmac: string
}
export interface NativeSignLegacyHeader {
  format: 'legacy'
  hmac: string
}
export type NativeSignHeaderInvalidReason =
  | 'malformed-envelope'
  | 'invalid-kid'
  | 'invalid-hmac'
  | 'invalid-legacy-signature'
export type NativeSignHeaderParseResult =
  | NativeSignEnvelope
  | NativeSignLegacyHeader
  | { format: 'invalid'; reason: NativeSignHeaderInvalidReason }

/** `X-Sign` 是否为新版 v1 信封（仅看前缀；完整合法性由 `parseNativeSignHeaderValue` 判定）。 */
export function isNativeSignV1Value(value: string): boolean {
  return canonicalIsNativeSignV1Value(value)
}

/** 构造 v1 `X-Sign` 值：`v1.<kid>.<hmac>`（非法 kid / hmac 抛 RangeError，不发送畸形头）。 */
export function formatNativeSignHeaderValue(input: { kid: string; hmac: string }): string {
  return canonicalFormatNativeSignHeaderValue(input)
}

/** 解析 `X-Sign` 头值（v1 信封 / 旧裸 hex 双解析；不在这里做 HMAC 校验）。 */
export function parseNativeSignHeaderValue(value: string): NativeSignHeaderParseResult {
  return canonicalParseNativeSignHeaderValue(value)
}

/** `X-Sign-Mode` 旧版头名（兼容窗口内旧客户端仍发；默认 v1 不再发送）。 */
export const NATIVE_SIGN_MODE_HEADER = RequestHeaders.SIGN_MODE
/** `X-Sign-Key-Id` 旧版头名（兼容窗口内旧客户端仍发；v1 已折叠进 `X-Sign: v1.<kid>.<hmac>`）。 */
export const NATIVE_SIGN_KEY_ID_HEADER = RequestHeaders.SIGN_KEY_ID
/** mobile-app 旧版模式值（仅 legacy 构造器使用）。 */
export const NATIVE_SIGN_MODE_VALUE = 'native' as const
/** 小程序旧版模式值（服务端兼容别名；仅 legacy 构造器使用）。 */
export const MINIAPP_SIGN_MODE_VALUE = 'miniapp' as const

export type NativeSignMode = typeof NATIVE_SIGN_MODE_VALUE | typeof MINIAPP_SIGN_MODE_VALUE

/** native 通道的默认最小头集合（v1）：`X-Sign` 信封 + nonce + timestamp。 */
export interface NativeSignHeaders {
  'X-Sign': string
  'X-Nonce': string
  'X-Timestamp': string
}

/** 旧五头格式（兼容窗口 / 迁移测试用）：额外 `X-Sign-Mode` 与 `X-Sign-Key-Id`。 */
export interface NativeSignHeadersLegacy extends NativeSignHeaders {
  'X-Sign-Mode': NativeSignMode
  'X-Sign-Key-Id': string
}

export interface BuildNativeSignHeadersInput extends SignableRequest {
  /** 当前会话的 signKey；由宿主从安全存储 / `ensureSignKey` 取得。 */
  signKey: string
  /** 当前会话的 signKeyId；v1 下嵌入 `X-Sign: v1.<kid>.<hmac>`（不合法会抛 RangeError）。 */
  signKeyId: string
  /** 通道固定 UA；缺省 `MINIAPP_SIGN_UA`（不要把网络 UA 传进来）。 */
  ua?: string
  /**
   * 旧版 `X-Sign-Mode` 头值；**仅 legacy 构造器使用**（v1 默认头里没有这个字段）。
   * @deprecated 新代码不要传；通道由服务端按 AT `ct` 决定。
   */
  mode?: NativeSignMode
  /** 单测注入固定值；运行期省略 = `Date.now()`。 */
  timestamp?: number
  /** 单测注入固定值；运行期省略 = `generateSignNonce(timestamp)`。 */
  nonce?: string
}

export interface NativeSessionCredentials {
  signKey: string
  signKeyId: string
}

export interface NativeSessionSignOptions {
  /** 输出格式：`'v1'`（默认，三头最小集）| `'legacy'`（旧五头，仅兼容 / 迁移）。 */
  format?: NativeSignHeaderFormat
  /** 仅 legacy 格式使用的模式值；缺省 `native`。 */
  mode?: NativeSignMode
  ua?: string
  timestamp?: number
  nonce?: string
  /** 算法端口；缺省 = HMAC-SHA256 hex（WebCrypto 优先，纯 JS 回退）。 */
  signer?: Signer<string>
}

export interface NativeSignResult extends SignedRequest {
  keyId: string
  /** 诊断用（v1 不再上 wire）。 */
  mode: NativeSignMode
  format: NativeSignHeaderFormat
  headers: NativeSignHeaders
}

export interface NativeSessionSignerOptions {
  /** 密钥端口：按请求解析当前 `{ signKey, signKeyId }`；SDK 不缓存、不打印。 */
  keyProvider: (
    request: SignableRequest,
  ) => NativeSessionCredentials | Promise<NativeSessionCredentials>
  /** 输出格式：`'v1'`（默认）| `'legacy'`（旧五头）。 */
  format?: NativeSignHeaderFormat
  /** 仅 legacy 格式使用的模式值；缺省 `native`。 */
  mode?: NativeSignMode
  ua?: string
  now?: () => number
  nonce?: (timestamp: number) => string
  signer?: Signer<string>
}

export interface NativeSessionSigner {
  /** 只产出 headers（挂到请求上即可）。 */
  sign: (request: SignableRequest) => Promise<NativeSignHeaders>
  /** 产出 headers + 签名明细（timestamp / nonce / raw / signature）。 */
  signDetailed: (request: SignableRequest) => Promise<NativeSignResult>
}

/**
 * 构造 native / miniapp 签名原文（纯函数）：path 自带 query 与显式 query 按 `&` 合并，
 * 不丢 mobile fetch-client 先拆后传的 query；raw 与服务端 `req.url` 同口径。
 */
export function buildNativeSignRaw(
  request: SignableRequest,
  timestamp: number,
  nonce: string,
  ua: string = MINIAPP_SIGN_UA,
): string {
  return buildRequestRaw(request, { timestamp, nonce }, ua)
}

function resolveTimestampAndNonce(input: { timestamp?: number; nonce?: string }): {
  timestamp: number
  nonce: string
} {
  const timestamp = input.timestamp ?? Date.now()
  return { timestamp, nonce: input.nonce ?? generateSignNonce(timestamp) }
}

/** v1 最小头：`X-Sign: v1.<kid>.<hmac>` + nonce + timestamp。 */
function toNativeHeaders(
  keyId: string,
  timestamp: number,
  nonce: string,
  signature: string,
): NativeSignHeaders {
  return {
    [RequestHeaders.SIGN]: formatNativeSignHeaderValue({ kid: keyId, hmac: signature }),
    [RequestHeaders.NONCE]: nonce,
    [RequestHeaders.TIMESTAMP]: String(timestamp),
  }
}

/** 旧五头（兼容窗口 / 迁移测试）：裸 hex `X-Sign` + `X-Sign-Key-Id` + `X-Sign-Mode`。 */
function toLegacyNativeHeaders(
  mode: NativeSignMode,
  keyId: string,
  timestamp: number,
  nonce: string,
  signature: string,
): NativeSignHeadersLegacy {
  return {
    [NATIVE_SIGN_MODE_HEADER]: mode,
    [NATIVE_SIGN_KEY_ID_HEADER]: keyId,
    [RequestHeaders.SIGN]: signature,
    [RequestHeaders.NONCE]: nonce,
    [RequestHeaders.TIMESTAMP]: String(timestamp),
  }
}

/**
 * 同步版签名（纯 JS HMAC）：小程序 axios 请求拦截器必须同步返回 headers，沿用此入口。
 * 默认 v1 最小头；签名结果与异步版逐字节一致。
 */
export function buildNativeSignHeadersSync(input: BuildNativeSignHeadersInput): NativeSignHeaders {
  const { timestamp, nonce } = resolveTimestampAndNonce(input)
  const raw = buildNativeSignRaw(input, timestamp, nonce, input.ua ?? MINIAPP_SIGN_UA)

  return toNativeHeaders(input.signKeyId, timestamp, nonce, hmacSha256Hex(raw, input.signKey))
}

/** 为单笔请求生成 native 签名头（默认 v1；WebCrypto 优先，非安全上下文回落纯 JS）。 */
export async function buildNativeSignHeaders(
  input: BuildNativeSignHeadersInput,
): Promise<NativeSignHeaders> {
  const { timestamp, nonce } = resolveTimestampAndNonce(input)
  const raw = buildNativeSignRaw(input, timestamp, nonce, input.ua ?? MINIAPP_SIGN_UA)
  const signature = await signHmacSha256Hex(raw, input.signKey)

  return toNativeHeaders(input.signKeyId, timestamp, nonce, signature)
}

/**
 * 旧五头格式构造器（**仅兼容窗口 / 迁移测试**）：新代码请用 `buildNativeSignHeaders`。
 * 旧客户端（`X-Sign` 裸 hex + `X-Sign-Key-Id` + `X-Sign-Mode`）在服务端退场前仍被接受。
 */
export async function buildNativeSignHeadersLegacy(
  input: BuildNativeSignHeadersInput,
): Promise<NativeSignHeadersLegacy> {
  const mode = input.mode ?? NATIVE_SIGN_MODE_VALUE
  const { timestamp, nonce } = resolveTimestampAndNonce(input)
  const raw = buildNativeSignRaw(input, timestamp, nonce, input.ua ?? MINIAPP_SIGN_UA)
  const signature = await signHmacSha256Hex(raw, input.signKey)

  return toLegacyNativeHeaders(mode, input.signKeyId, timestamp, nonce, signature)
}

/** 旧五头格式同步构造器（**仅兼容窗口 / 迁移测试**）；与异步 legacy 版逐字节一致。 */
export function buildNativeSignHeadersLegacySync(
  input: BuildNativeSignHeadersInput,
): NativeSignHeadersLegacy {
  const mode = input.mode ?? NATIVE_SIGN_MODE_VALUE
  const { timestamp, nonce } = resolveTimestampAndNonce(input)
  const raw = buildNativeSignRaw(input, timestamp, nonce, input.ua ?? MINIAPP_SIGN_UA)

  return toLegacyNativeHeaders(
    mode,
    input.signKeyId,
    timestamp,
    nonce,
    hmacSha256Hex(raw, input.signKey),
  )
}

/** 直接用显式凭据签一笔请求，返回 headers 与签名明细（默认 v1 最小头；`format: 'legacy'` 旧五头）。 */
export async function signNativeSession(
  request: SignableRequest,
  credentials: NativeSessionCredentials,
  options: NativeSessionSignOptions = {},
): Promise<NativeSignResult> {
  const format = options.format ?? NATIVE_SIGN_FORMAT_VERSION
  const mode = options.mode ?? NATIVE_SIGN_MODE_VALUE
  const { timestamp, nonce } = resolveTimestampAndNonce(options)
  const raw = buildNativeSignRaw(request, timestamp, nonce, options.ua ?? MINIAPP_SIGN_UA)
  const signer = options.signer ?? signHmacSha256Hex
  const signature = await signer(raw, credentials.signKey)

  return {
    raw,
    signature,
    timestamp,
    nonce,
    keyId: credentials.signKeyId,
    mode,
    format,
    headers:
      format === 'legacy'
        ? toLegacyNativeHeaders(mode, credentials.signKeyId, timestamp, nonce, signature)
        : toNativeHeaders(credentials.signKeyId, timestamp, nonce, signature),
  }
}

/**
 * 端口版 native 签名器：宿主用 `keyProvider` 注入当前凭据（可异步读存储 / 单飞签发），
 * 签名头由 SDK 统一组装（默认 v1 最小头；`format: 'legacy'` 旧五头）。
 * `sign` / `signDetailed` 每次调用都会重新取 key（40112 重签后自动用新 key）。
 */
export function createNativeSessionSigner(
  options: NativeSessionSignerOptions,
): NativeSessionSigner {
  const format = options.format ?? NATIVE_SIGN_FORMAT_VERSION
  const mode = options.mode ?? NATIVE_SIGN_MODE_VALUE
  const ua = options.ua ?? MINIAPP_SIGN_UA
  const now = options.now ?? Date.now
  const nonceFor = options.nonce ?? generateSignNonce
  const signer = options.signer ?? signHmacSha256Hex

  const signDetailed = async (request: SignableRequest): Promise<NativeSignResult> => {
    const timestamp = now()
    const nonce = nonceFor(timestamp)
    const raw = buildNativeSignRaw(request, timestamp, nonce, ua)
    const credentials = await options.keyProvider(request)
    const signature = await signer(raw, credentials.signKey)

    return {
      raw,
      signature,
      timestamp,
      nonce,
      keyId: credentials.signKeyId,
      mode,
      format,
      headers:
        format === 'legacy'
          ? toLegacyNativeHeaders(mode, credentials.signKeyId, timestamp, nonce, signature)
          : toNativeHeaders(credentials.signKeyId, timestamp, nonce, signature),
    }
  }

  return {
    signDetailed,
    sign: async (request: SignableRequest) => (await signDetailed(request)).headers,
  }
}

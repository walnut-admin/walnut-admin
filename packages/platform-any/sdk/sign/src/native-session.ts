/**
 * native 会话签名（服务端 `SignGuard` 的 `mode === 'session'` 分支；miniapp / mobile-app 共用）。
 * raw = METHOD|业务path?query|扁平 body 排序串|timestamp=…|nonce=…|ua=walnut-miniapp；
 * X-Sign = hex(HMAC-SHA256(raw, signKey))；headers = X-Sign-Mode（native / miniapp 别名）/
 * X-Sign-Key-Id / X-Sign / X-Nonce（32 hex）/ X-Timestamp（epoch ms，±5 分钟）。
 * path 用业务路由（不含 /api/v1），baseURL 不参与签名；密钥与签发策略不在本文件：
 * signKey / signKeyId 由调用方注入（单飞签发与存储仍由各端 ensureSignKey 负责）。
 * LINK: apps/docs/src/zh-CN/content/shared/sign-sdk.md
 */
import type { SignableRequest, SignedRequest, Signer } from './types'
import { RequestHeaders } from '@walnut/contract/http'
import { hmacSha256Hex, signHmacSha256Hex } from './hmac-sha256'
import { generateSignNonce } from './nonce'
import { buildRequestRaw } from './request-signer'
import { MINIAPP_SIGN_UA } from './sign-raw'

export { signHmacSha256Hex } from './hmac-sha256'
export { generateSignNonce } from './nonce'
export type { SignableRequest } from './types'

/** `X-Sign-Mode` 头名。 */
export const NATIVE_SIGN_MODE_HEADER = RequestHeaders.SIGN_MODE
/** `X-Sign-Key-Id` 头名。 */
export const NATIVE_SIGN_KEY_ID_HEADER = RequestHeaders.SIGN_KEY_ID
/** mobile-app 现行的模式值。 */
export const NATIVE_SIGN_MODE_VALUE = 'native' as const
/** 小程序现行的模式值（服务端兼容别名，语义同为 native 会话签名）。 */
export const MINIAPP_SIGN_MODE_VALUE = 'miniapp' as const

export type NativeSignMode = typeof NATIVE_SIGN_MODE_VALUE | typeof MINIAPP_SIGN_MODE_VALUE

/** native 通道要求的五个头（大小写按现行发送口径；HTTP 头本身不区分大小写）。 */
export interface NativeSignHeaders {
  'X-Sign-Mode': NativeSignMode
  'X-Sign-Key-Id': string
  'X-Sign': string
  'X-Nonce': string
  'X-Timestamp': string
}

export interface BuildNativeSignHeadersInput extends SignableRequest {
  /** 当前会话的 signKey；由宿主从安全存储 / `ensureSignKey` 取得。 */
  signKey: string
  /** 当前会话的 `X-Sign-Key-Id`。 */
  signKeyId: string
  /** 通道固定 UA；缺省 `MINIAPP_SIGN_UA`（不要把网络 UA 传进来）。 */
  ua?: string
  /** 默认 `native`（mobile-app）；小程序传 `miniapp` 以保持既有头值。 */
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
  mode?: NativeSignMode
  ua?: string
  timestamp?: number
  nonce?: string
  /** 算法端口；缺省 = HMAC-SHA256 hex（WebCrypto 优先，纯 JS 回退）。 */
  signer?: Signer<string>
}

export interface NativeSignResult extends SignedRequest {
  keyId: string
  mode: NativeSignMode
  headers: NativeSignHeaders
}

export interface NativeSessionSignerOptions {
  /** 密钥端口：按请求解析当前 `{ signKey, signKeyId }`；SDK 不缓存、不打印。 */
  keyProvider: (
    request: SignableRequest,
  ) => NativeSessionCredentials | Promise<NativeSessionCredentials>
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

function toNativeHeaders(
  mode: NativeSignMode,
  keyId: string,
  timestamp: number,
  nonce: string,
  signature: string,
): NativeSignHeaders {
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
 * 签名结果与异步版逐字节一致。
 */
export function buildNativeSignHeadersSync(input: BuildNativeSignHeadersInput): NativeSignHeaders {
  const mode = input.mode ?? NATIVE_SIGN_MODE_VALUE
  const timestamp = input.timestamp ?? Date.now()
  const nonce = input.nonce ?? generateSignNonce(timestamp)
  const raw = buildNativeSignRaw(input, timestamp, nonce, input.ua ?? MINIAPP_SIGN_UA)

  return toNativeHeaders(mode, input.signKeyId, timestamp, nonce, hmacSha256Hex(raw, input.signKey))
}

/** 为单笔请求生成 native 签名头（WebCrypto 优先，非安全上下文回落纯 JS）。 */
export async function buildNativeSignHeaders(
  input: BuildNativeSignHeadersInput,
): Promise<NativeSignHeaders> {
  const mode = input.mode ?? NATIVE_SIGN_MODE_VALUE
  const timestamp = input.timestamp ?? Date.now()
  const nonce = input.nonce ?? generateSignNonce(timestamp)
  const raw = buildNativeSignRaw(input, timestamp, nonce, input.ua ?? MINIAPP_SIGN_UA)
  const signature = await signHmacSha256Hex(raw, input.signKey)

  return toNativeHeaders(mode, input.signKeyId, timestamp, nonce, signature)
}

/** 直接用显式凭据签一笔请求，返回 headers 与签名明细。 */
export async function signNativeSession(
  request: SignableRequest,
  credentials: NativeSessionCredentials,
  options: NativeSessionSignOptions = {},
): Promise<NativeSignResult> {
  const mode = options.mode ?? NATIVE_SIGN_MODE_VALUE
  const timestamp = options.timestamp ?? Date.now()
  const nonce = options.nonce ?? generateSignNonce(timestamp)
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
    headers: toNativeHeaders(mode, credentials.signKeyId, timestamp, nonce, signature),
  }
}

/**
 * 端口版 native 签名器：宿主用 `keyProvider` 注入当前凭据（可异步读存储 / 单飞签发），
 * 签名头由 SDK 统一组装。`sign` / `signDetailed` 每次调用都会重新取 key（40112 重签后自动用新 key）。
 */
export function createNativeSessionSigner(
  options: NativeSessionSignerOptions,
): NativeSessionSigner {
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
      headers: toNativeHeaders(mode, credentials.signKeyId, timestamp, nonce, signature),
    }
  }

  return {
    signDetailed,
    sign: async (request: SignableRequest) => (await signDetailed(request)).headers,
  }
}

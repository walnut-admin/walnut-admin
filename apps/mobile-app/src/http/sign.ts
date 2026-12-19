import type { SignRawParts } from '@walnut/utils/sign-raw'
import { RequestHeaders } from '@walnut/contract'
import { buildSignRaw, splitPathAndQuery } from '@walnut/utils/sign-raw'
import { hmacSha256Hex } from '@/utils/hmac-sha256'

/**
 * native per-session 签名（服务端 SignGuard 的 mode === 'session' 分支）。
 *
 * raw 用 @walnut/utils/sign-raw 的 buildSignRaw（UA 固定为 mobile-app 与 miniapp 共用通道常量）；X-Sign =
 * hex(HMAC-SHA256(raw, signKey))；头为 X-Sign-Mode: native / X-Sign-Key-Id / X-Sign /
 * X-Nonce（32 hex）/ X-Timestamp（epoch ms，±5 分钟）。
 * 签名 path 用业务路由（不含 /api 或 /w/v1），baseURL 不参与签名。
 *
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md §5.2
 */
// 头名唯一真源是 @walnut/contract 的 RequestHeaders：服务端 CORS allowHeader 由
// Object.values(RequestHeaders) 生成，写死字面量会让预检再次漏头（F1）。
export const NATIVE_SIGN_MODE_HEADER = RequestHeaders.SIGN_MODE
export const NATIVE_SIGN_KEY_ID_HEADER = RequestHeaders.SIGN_KEY_ID
export const NATIVE_SIGN_MODE_VALUE = 'native'

export interface SignableRequest {
  method: string
  path: string
  /** 已序列化的 query（不含前导 `?`）；由调用方用 `splitPathAndQuery` 拆出 */
  query?: string
  body?: unknown
}

export interface BuildNativeSignHeadersInput extends SignableRequest {
  signKey: string
  signKeyId: string
  /** 通道固定 UA（mobile-app / miniapp 共用 `MINIAPP_SIGN_UA`） */
  ua: string
  /** 单测注入固定值；运行期省略 = Date.now() */
  timestamp?: number
  /** 单测注入固定值；运行期省略 = generateSignNonce() */
  nonce?: string
}

/** 16 位十六进制随机段（8 字节）；无 WebCrypto 时用两次 32 位随机拼接，避免超安全整数。 */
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

/** 32 位十六进制 nonce（服务端 `NONCE_REGEX` 要求）：16 hex 时间戳 + 16 hex 随机段。 */
export function generateSignNonce(now = Date.now()): string {
  const timePart = Math.floor(now).toString(16).padStart(16, '0').slice(-16)
  return `${timePart}${randomHex16()}`
}

function normalizeBody(body: unknown): unknown {
  // fetch 的 body 是 JSON 字符串；服务端 express.json() 解析后是对象 —— 签名必须对对象算。
  if (typeof body !== 'string') {
    return body
  }

  try {
    return JSON.parse(body) as unknown
  } catch {
    return body
  }
}

export function buildNativeSignRaw(
  request: SignableRequest,
  timestamp: number,
  nonce: string,
  ua: string,
): string {
  const { path, query } = splitPathAndQuery(request.path)
  const parts: SignRawParts = {
    method: request.method,
    path: path || '/',
    body: normalizeBody(request.body),
    timestamp,
    nonce,
    ua,
  }

  if (query !== undefined) {
    parts.query = query
  }

  return buildSignRaw(parts)
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function hmacWithWebCrypto(message: string, key: string): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle
  if (subtle === undefined) {
    return null
  }

  try {
    const encoder = new TextEncoder()
    const cryptoKey = await subtle.importKey(
      'raw',
      encoder.encode(key),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    const signature = await subtle.sign('HMAC', cryptoKey, encoder.encode(message))
    return toHex(new Uint8Array(signature))
  } catch {
    // 非安全上下文（live reload 的 http LAN 地址）会抛；交给纯 JS 兜底。
    return null
  }
}

/** HMAC-SHA256 hex（WebCrypto 优先，非安全上下文回落纯 JS）。 */
export async function signHmacSha256Hex(message: string, key: string): Promise<string> {
  const webCryptoResult = await hmacWithWebCrypto(message, key)
  return webCryptoResult ?? hmacSha256Hex(message, key)
}

/** 为单笔请求生成签名头（纯输入输出，不碰存储）。 */
export async function buildNativeSignHeaders(
  input: BuildNativeSignHeadersInput,
): Promise<Record<string, string>> {
  const timestamp = input.timestamp ?? Date.now()
  const nonce = input.nonce ?? generateSignNonce(timestamp)
  const raw = buildNativeSignRaw(input, timestamp, nonce, input.ua)
  const signature = await signHmacSha256Hex(raw, input.signKey)

  return {
    [NATIVE_SIGN_MODE_HEADER]: NATIVE_SIGN_MODE_VALUE,
    [NATIVE_SIGN_KEY_ID_HEADER]: input.signKeyId,
    [RequestHeaders.SIGN]: signature,
    [RequestHeaders.NONCE]: nonce,
    [RequestHeaders.TIMESTAMP]: String(timestamp),
  }
}

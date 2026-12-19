import type { BrowserSignHeaders } from '@walnut/sign-sdk/browser'
import { buildRequestRaw } from '@walnut/sign-sdk'
import { buildBrowserSignHeaders } from '@walnut/sign-sdk/browser'
import { hmacSha256Hex } from '@walnut/sign-sdk/hmac'
import { MINIAPP_SIGN_UA } from '@walnut/sign-sdk/sign-raw'
import { fillDeviceRandomBytes } from '@/utils/device-rsa'

/**
 * 小程序浏览器式请求签名（R6 四端统一；替换旧 per-session signKey）：
 * raw = buildRequestRaw({method,path,query?,body?}, {timestamp,nonce}, MINIAPP_SIGN_UA)；
 * 双因子 key = HKDF-SHA256(SHA256(base64decode(sessionKey)), UTF8(aesKey), UTF8(hkdfInfo))；
 * `X-Sign` 裸 64 hex + `X-Timestamp` + `X-Nonce`（无 X-Sign-Mode / X-Sign-Key-Id）。
 * raw UA 固定 `MINIAPP_SIGN_UA`；deviceId 走 `x-device-id` header（env 端口）。
 * 纯 JS：`@walnut/sign-sdk` 纯 JS HMAC（显式注入，不依赖 `crypto.subtle`）；nonce 来自 wx
 * 随机池 16B。本模块只产 raw / 头/ 因子；不发请求、不读写存储、不缓存密钥。
 */

export type MiniAppSignHeaders = BrowserSignHeaders

/** 服务端 `X-Sign` 头口径：裸 64 位小写 hex。 */
export const MINIAPP_SIGN_HEX_PATTERN = /^[0-9a-f]{64}$/

export interface SignableMiniAppRequest {
  method?: string
  /** 业务路由（可自带 ?query）或 axios url；不含 API 前缀。 */
  url?: string
  /** 显式 query（通常 `serializeMiniAppQuery(params)` 的 wire 结果，与真实请求同一份）。 */
  query?: string
  data?: unknown
}

export interface BuildMiniAppSignHeadersInput extends SignableMiniAppRequest {
  /** 设备握手得到的 AES key（明文，仅内存；单因子已不再用于 miniapp 业务请求）。 */
  aesKey: string
  /** 登录响应下发的签名根 sessionKey（base64，已落加密存储）。 */
  sessionKey: string
  /** 服务端 `/sign/aes-key` 下发的 HKDF info；缺省用 SDK 的 `walnut-admin-api-sign-v1`。 */
  hkdfInfo?: string
  /** 单测注入固定值；运行期省略 = `Date.now()`。 */
  timestamp?: number
  /** 单测注入固定值；运行期省略 = wx 随机池 16B（32 hex）。 */
  nonce?: string
}

/** 32 位 hex nonce（16B），来自 wx 随机池（CSPRNG）；池不可用 fail-closed 抛错。 */
export async function generateMiniAppSignNonce(): Promise<string> {
  const bytes = await fillDeviceRandomBytes(16)
  let hex = ''
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

/** 构造浏览器式签名原文（含 `MINIAPP_SIGN_UA`）；与 server `buildSignRaw` 同源。 */
export function buildMiniAppSignRaw(
  request: SignableMiniAppRequest,
  timestamp: number,
  nonce: string,
  ua: string = MINIAPP_SIGN_UA,
): string {
  return buildRequestRaw(
    {
      method: request.method ?? 'GET',
      path: request.url ?? '/',
      ...(request.query === undefined ? {} : { query: request.query }),
      ...(request.data === undefined ? {} : { body: request.data }),
    },
    { timestamp, nonce },
    ua,
  )
}

/**
 * 为单笔请求生成浏览器式签名头（纯输入输出，不碰存储）。
 * `input.query` 必须是 axios 真实 wire 的 query 序列化结果（见 `http/params.ts`）。
 */
export async function buildMiniAppSignHeaders(
  input: BuildMiniAppSignHeadersInput,
): Promise<MiniAppSignHeaders> {
  if (input.aesKey === '' || input.sessionKey === '') {
    throw new Error('[miniapp] browser signer requires both aesKey and sessionKey')
  }
  const timestamp = input.timestamp ?? Date.now()
  const nonce = input.nonce ?? (await generateMiniAppSignNonce())
  return buildBrowserSignHeaders(
    {
      method: input.method ?? 'GET',
      path: input.url ?? '/',
      ...(input.query === undefined ? {} : { query: input.query }),
      ...(input.data === undefined ? {} : { body: input.data }),
    },
    {
      aesKey: input.aesKey,
      sessionKey: input.sessionKey,
      ...(input.hkdfInfo === undefined ? {} : { hkdfInfo: input.hkdfInfo }),
    },
    {
      ua: MINIAPP_SIGN_UA,
      timestamp,
      nonce,
      // miniapp 无 crypto.subtle：显式纯 JS HMAC（不走 signHmacSha256Hex 的 WebCrypto 优先分支）。
      signer: hmacSha256Hex,
    },
  )
}

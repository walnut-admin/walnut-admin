import type { BrowserSignV2Headers, SignableRequestV2 } from '@walnut/sign-sdk/request'
import { hmacSha256Hex } from '@walnut/crypto-sdk'
import { MINIAPP_SIGN_UA } from '@walnut/sign-sdk/protocol'
import { buildBrowserSignHeadersV2 } from '@walnut/sign-sdk/request'
import { fillDeviceRandomBytes } from '@/utils/device-rsa'

/**
 * 小程序请求签名（Sign v2）：`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>` +
 * `X-Timestamp` + `X-Nonce`。canonical = 长度前缀字段序列，body 只以实际 wire 字节 SHA-256
 * 出现（消息层已归一 wireBody）；双因子 key = HKDF(SHA256(sessionKey), aesKey, req:epoch)，
 * 匿名 = anon:req 域。raw UA 固定 `MINIAPP_SIGN_UA`；纯 JS HMAC（显式注入 HMAC 原语）、
 * nonce 来自 wx 随机池 16B。只产 raw / 头 / 因子，不发请求、不读写存储、不缓存密钥。
 * v1 扁平化 raw / 旧常量已删除（v1 不再存在）。
 */

export type MiniAppSignHeaders = BrowserSignV2Headers

export interface SignableMiniAppRequest {
  method?: string
  /** 业务路由（可自带 ?query）或 axios url；不含 API 前缀。 */
  url?: string
  /** 显式 query（通常 `serializeMiniAppQuery(params)` 的 wire 结果，与真实请求同一份）。 */
  query?: string
  data?: unknown
  /** 请求层已归一的实际 wire body 文本（`null` = 无 body；省略 = 从 data 自行归一）。 */
  wireBody?: string | null
  /** 实际发送的请求头（content-type / X-Sign-Ticket）。 */
  headers?: Record<string, string>
}

export interface BuildMiniAppSignHeadersInput extends SignableMiniAppRequest {
  /** 设备握手得到的 AES key（明文，仅内存）。 */
  aesKey: string
  /** 登录响应下发的签名根 sessionKey（base64，已落加密存储）。 */
  sessionKey: string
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

/**
 * 为单笔请求生成 Sign v2 签名头（纯输入输出，不碰存储）。
 * `input.wireBody` 必须是请求层已归一的实际发送 body 文本（或 null = 无 body）；
 * `input.query` 必须是真实 wire 的 query 序列化结果（见 `http/params.ts`）。
 */
export async function buildMiniAppSignHeaders(
  input: BuildMiniAppSignHeadersInput,
): Promise<MiniAppSignHeaders> {
  if (input.aesKey === '' || input.sessionKey === '') {
    throw new Error('[miniapp] browser signer requires both aesKey and sessionKey')
  }
  const timestamp = input.timestamp ?? Date.now()
  const nonce = input.nonce ?? (await generateMiniAppSignNonce())

  const request: SignableRequestV2 = {
    method: input.method ?? 'GET',
    path: input.url ?? '/',
    ...(input.query === undefined ? {} : { query: input.query }),
    ...(input.wireBody === undefined
      ? input.data === undefined
        ? {}
        : { body: input.data }
      : { wireBody: input.wireBody }),
    ...(input.headers === undefined ? {} : { headers: input.headers }),
  }

  return buildBrowserSignHeadersV2(
    request,
    { aesKey: input.aesKey, sessionKey: input.sessionKey },
    {
      ua: MINIAPP_SIGN_UA,
      timestamp,
      nonce,
      // miniapp 无 crypto.subtle：显式纯 JS HMAC（不走 signHmacSha256Hex 的 WebCrypto 优先分支）。
      signer: hmacSha256Hex,
    },
  )
}

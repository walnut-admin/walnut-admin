import type { BrowserSignV2Headers, SignableRequestV2 } from '@walnut/sign-sdk/browser'
import { buildRequestRaw } from '@walnut/sign-sdk'
import { buildBrowserSignHeadersV2 } from '@walnut/sign-sdk/browser'
import { hmacSha256Hex } from '@walnut/sign-sdk/hmac'
import { MINIAPP_SIGN_UA } from '@walnut/sign-sdk/sign-raw'
import { fillDeviceRandomBytes } from '@/utils/device-rsa'

/**
 * 小程序请求签名（Sign v2）：`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>` +
 * `X-Timestamp` + `X-Nonce`。canonical = 长度前缀字段序列，body 只以实际 wire 字节 SHA-256
 * 出现（消息层已归一 wireBody）；双因子 key = HKDF(SHA256(sessionKey), aesKey, req:epoch)，
 * 匿名 = anon:req 域（不降级 v1）。raw UA 固定 `MINIAPP_SIGN_UA`；纯 JS HMAC（显式注入）、
 * nonce 来自 wx 随机池 16B。只产 raw / 头 / 因子，不发请求、不读写存储、不缓存密钥。
 * 旧 v1 裸 hex 只在 `buildMiniAppSignRaw`（legacy 对比用）保留，线上 signer 不再调用。
 */

export type MiniAppSignHeaders = BrowserSignV2Headers

/** v1 旧口径（裸 64 位小写 hex）——仅 legacy / 回滚对拍用。 */
export const MINIAPP_SIGN_HEX_PATTERN = /^[0-9a-f]{64}$/

/** v2 信封：`v2.<kid>.<hmac64hex>`。 */
export const MINIAPP_SIGN_V2_ENVELOPE_PATTERN = /^v2\.e\d+\.[0-9a-f]{64}$/

export const MINIAPP_SIGN_VERSION = '2'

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
  /** 旧 v1 HKDF info（v2 不消费；保留入参只为宿主兼容）。 */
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

/**
 * v1 canonical（扁平化 body + `|` 拼接）legacy 导出：只为 v1 兼容窗口对拍 / 旧测试保留。
 * 线上 miniapp signer 已全部走 v2（`buildMiniAppSignHeaders` → `buildBrowserSignHeadersV2`）。
 */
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

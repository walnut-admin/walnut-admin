import type { MobileCryptoMode } from './webcrypto'
import { RequestHeaders } from '@walnut/contract'
import {
  base64ToBytes,
  buildRequestRaw,
  deriveAdminSignKey,
  hmacSha256Hex,
  MINIAPP_SIGN_UA,
  utf8Bytes,
} from '@walnut/sign-sdk'

/**
 * 浏览器式请求签名（四端统一口径，mobile-app）：
 * `raw = buildRequestRaw(..., ua=MINIAPP_SIGN_UA)`；`X-Sign = hex(HMAC-SHA256(raw, key))` +
 * X-Timestamp + X-Nonce；**无** X-Sign-Mode / X-Sign-Key-Id，也不再使用 signKey。
 * 已登录：key = HKDF(SHA-256(base64decode(sessionKey)), UTF8(aesKey), UTF8(hkdfInfo), 32)；
 * 未登录：HMAC(raw, aesKey)（mobile 登录前请求免签，不触发）。
 * 模式由 `probeMobileWebCrypto` 启动时一次选定；webcrypto 任一步失败直接抛错（fail-closed，
 * 绝不回落）；pure-js 用 sign-sdk 的 deriveAdminSignKey / hmacSha256Hex，与 Node 向量逐字节一致。
 */

export interface BrowserSignMaterial {
  /** 设备握手 `/sign/aes-key` 解出的明文 AES key（base64url 字符串；UTF-8 作为 HKDF salt / 单因子 key）。 */
  aesKey: string
  /** 服务端随 aesKey 下发的 HKDF info（缺省 `walnut-admin-api-sign-v1`）。 */
  hkdfInfo: string
}

function toHex(bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
  return hex
}

interface SubtleLike {
  digest: (algorithm: string, data: Uint8Array) => Promise<ArrayBuffer>
  importKey: (
    format: string,
    keyData: Uint8Array,
    algorithm: string | Record<string, unknown>,
    extractable: boolean,
    keyUsages: string[],
  ) => Promise<unknown>
  deriveBits: (
    algorithm: Record<string, unknown>,
    baseKey: unknown,
    length: number,
  ) => Promise<ArrayBuffer>
  sign: (algorithm: string, key: unknown, data: Uint8Array) => Promise<ArrayBuffer>
}

function subtleOf(): SubtleLike {
  const subtle = globalThis.crypto?.subtle as unknown as SubtleLike | undefined
  if (subtle === undefined || subtle === null) {
    throw new Error('[mobile-app] WebCrypto subtle is unavailable in webcrypto signing mode')
  }
  return subtle
}

/** WebCrypto 双因子派生：与 `deriveAdminSignKey`（纯 JS）逐字节一致。 */
export async function deriveBrowserSignKeyWebCrypto(
  sessionKey: string,
  aesKey: string,
  hkdfInfo: string,
): Promise<Uint8Array> {
  const subtle = subtleOf()
  const sessionKeyHash = new Uint8Array(await subtle.digest('SHA-256', base64ToBytes(sessionKey)))
  const hkdfKey = await subtle.importKey('raw', sessionKeyHash, 'HKDF', false, ['deriveBits'])
  const derived = await subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: utf8Bytes(aesKey),
      info: utf8Bytes(hkdfInfo),
    },
    hkdfKey,
    256,
  )
  return new Uint8Array(derived)
}

async function signHmacWebCrypto(raw: string, key: Uint8Array): Promise<string> {
  const subtle = subtleOf()
  const cryptoKey = await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ])
  const signature = await subtle.sign('HMAC', cryptoKey, utf8Bytes(raw))
  return toHex(new Uint8Array(signature))
}

/**
 * 计算浏览器式 HMAC 签名（64 位小写 hex）。
 * `sessionKey` 非空 → 双因子 HKDF；空 / null → 单因子（直接用 aesKey，mobile 仅登录前理论路径）。
 */
export async function computeBrowserSignature(
  mode: MobileCryptoMode,
  raw: string,
  sessionKey: string | null | undefined,
  material: BrowserSignMaterial,
): Promise<string> {
  if (typeof material.aesKey !== 'string' || material.aesKey === '') {
    throw new Error('[mobile-app] aesKey is unavailable for request signing')
  }
  const dual = typeof sessionKey === 'string' && sessionKey !== ''

  if (mode === 'webcrypto') {
    const key = dual
      ? await deriveBrowserSignKeyWebCrypto(sessionKey, material.aesKey, material.hkdfInfo)
      : utf8Bytes(material.aesKey)
    return signHmacWebCrypto(raw, key)
  }

  // pure-js：固定走纯 JS 实现（即使运行期后来出现 subtle 也不切换，保持单模式 fail-closed）。
  const key = dual
    ? deriveAdminSignKey(sessionKey, material.aesKey, material.hkdfInfo)
    : material.aesKey
  return hmacSha256Hex(raw, key)
}

export interface BrowserSignHeaderInput {
  mode: MobileCryptoMode
  method: string
  path: string
  query?: string
  body?: unknown
  /** 当前会话的 sessionKey（登录响应一次性下发）；登录后的业务请求恒为双因子。 */
  sessionKey: string | null
  material: BrowserSignMaterial
  timestamp: number
  nonce: string
  /** 进入 raw 的 UA：native 固定 `MINIAPP_SIGN_UA`（不是 HTTP User-Agent 头）。 */
  ua?: string
}

/** 产浏览器式签名三头（不含任何 `X-Sign-Mode` / `X-Sign-Key-Id`）。 */
export async function buildBrowserSignHeaders(
  input: BrowserSignHeaderInput,
): Promise<Record<string, string>> {
  const raw = buildRequestRaw(
    {
      method: input.method,
      path: input.path,
      ...(input.query === undefined ? {} : { query: input.query }),
      ...(input.body === undefined ? {} : { body: input.body }),
    },
    { timestamp: input.timestamp, nonce: input.nonce },
    input.ua ?? MINIAPP_SIGN_UA,
  )
  const signature = await computeBrowserSignature(input.mode, raw, input.sessionKey, input.material)
  return {
    [RequestHeaders.SIGN]: signature,
    [RequestHeaders.TIMESTAMP]: String(input.timestamp),
    [RequestHeaders.NONCE]: input.nonce,
  }
}

export { MINIAPP_SIGN_UA as MOBILE_BROWSER_SIGN_UA }

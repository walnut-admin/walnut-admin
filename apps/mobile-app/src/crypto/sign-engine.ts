import type { MobileCryptoMode } from './webcrypto'
import { RequestHeaders } from '@walnut/contract'
import { base64ToBytesFlexible, hmacSha256Hex, utf8Bytes } from '@walnut/crypto-sdk'
import { buildSignV2Info, formatSignV2Envelope, MINIAPP_SIGN_UA } from '@walnut/sign-sdk/protocol'
import {
  deriveSignV2AnonymousRequestKey,
  deriveSignV2RequestKey,
  prepareSignV2Request,
} from '@walnut/sign-sdk/request'

/**
 * mobile-app 请求签名（Sign v2，浏览器式 canonical）：`X-Sign-Version: 2` +
 * `X-Sign: v2.<kid>.<hmac>` + `X-Timestamp` + `X-Nonce`；canonical / 信封 / 四头来自
 * `@walnut/sign-sdk/{protocol,request}`，原语来自 `@walnut/crypto-sdk`。
 * - 已登录双因子：`HKDF(SHA-256(base64decode(sessionKey)), UTF8(aesKey), "walnut-reqsign-v2:req:<epoch>")`
 * - 未登录单因子：`HKDF(SHA-256(UTF8(aesKey)), UTF8(aesKey), "walnut-reqsign-v2:anon:req:<epoch>")`
 * 模式由 `probeMobileWebCrypto` 启动时一次选定；webcrypto 任一步失败直接抛错（fail-closed，
 * 绝不回落）；pure-js 用 crypto-sdk 的纯 JS HKDF/HMAC，与 Node 向量逐字节一致。
 * v1 `computeBrowserSignature` / `deriveBrowserSignKeyWebCrypto` / `MOBILE_BROWSER_SIGN_UA` 已删除。
 */

export interface BrowserSignMaterial {
  /** 设备握手 `/sign/aes-key` 解出的明文 AES key（base64url 字符串；UTF-8 作为 HKDF salt / ikm 源）。 */
  aesKey: string
  /** 握手响应里的历史字段（v2 不消费；保留可选仅为既有材料对象兼容）。 */
  hkdfInfo?: string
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

async function signHmacWebCrypto(raw: string, key: Uint8Array): Promise<string> {
  const subtle = subtleOf()
  const cryptoKey = await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ])
  const signature = await subtle.sign('HMAC', cryptoKey, utf8Bytes(raw))
  return toHex(new Uint8Array(signature))
}

/* -------------------------------------------------------------------------- */
/* Sign v2：production mobile signer 走这里（v1 原语已删除）                     */
/* -------------------------------------------------------------------------- */

/** WebCrypto v2 HKDF：双因子 info=req:<epoch>；单因子 info=anon:req:<epoch>（ikm=sha256(aesKey)）。 */
export async function deriveSignV2KeyWebCrypto(
  sessionKey: string | null | undefined,
  aesKey: string,
  epoch: number,
): Promise<Uint8Array> {
  const subtle = subtleOf()
  const dual = typeof sessionKey === 'string' && sessionKey !== ''
  const ikm = dual
    ? new Uint8Array(await subtle.digest('SHA-256', base64ToBytesFlexible(sessionKey)))
    : new Uint8Array(await subtle.digest('SHA-256', utf8Bytes(aesKey)))
  const hkdfKey = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  const info = buildSignV2Info(dual ? 'request' : 'anonymous-request', epoch)
  const derived = await subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: utf8Bytes(aesKey),
      info: utf8Bytes(info),
    },
    hkdfKey,
    256,
  )
  return new Uint8Array(derived)
}

/**
 * Sign v2 HMAC（与 Node crypto / pure JS 逐字节一致）：
 * - 已登录双因子：HKDF(ikm=sha256(sessionKeyBytes), salt=aesKey, info=req:<epoch>)
 * - 未登录单因子：HKDF(ikm=sha256(UTF8(aesKey)), salt=aesKey, info=anon:req:<epoch>)
 * webcrypto 模式任一步失败直接抛错（fail-closed，不回落 pure-js）。
 */
export async function computeBrowserSignatureV2(
  mode: MobileCryptoMode,
  raw: string,
  sessionKey: string | null | undefined,
  material: BrowserSignMaterial,
  epoch: number,
): Promise<string> {
  if (typeof material.aesKey !== 'string' || material.aesKey === '') {
    throw new Error('[mobile-app] aesKey is unavailable for request signing v2')
  }
  const dual = typeof sessionKey === 'string' && sessionKey !== ''

  if (mode === 'webcrypto') {
    const key = await deriveSignV2KeyWebCrypto(sessionKey, material.aesKey, epoch)
    return signHmacWebCrypto(raw, key)
  }

  const key = dual
    ? deriveSignV2RequestKey(sessionKey, material.aesKey, epoch)
    : deriveSignV2AnonymousRequestKey(material.aesKey, epoch)
  return hmacSha256Hex(raw, key)
}

export interface BrowserSignHeaderInput {
  mode: MobileCryptoMode
  method: string
  path: string
  query?: string
  body?: unknown
  /** 请求层已归一的实际 wire body 文本（`null` = 无 body；省略 = 从 body 自行归一）。 */
  wireBody?: string | null
  /** 实际发送的请求头（content-type / X-Sign-Ticket）。 */
  headers?: Record<string, string>
  /** 当前会话的 sessionKey（登录响应一次性下发）；登录后的业务请求恒为双因子。 */
  sessionKey: string | null
  material: BrowserSignMaterial
  timestamp: number
  nonce: string
  /** 进入 canonical 的 UA：native 固定 `MINIAPP_SIGN_UA`（不是 HTTP User-Agent 头）。 */
  ua?: string
}

/** 产 Sign v2 四头（`X-Sign-Version` + `v2.<kid>.<hmac>`；无旧 `X-Sign-Mode` / `X-Sign-Key-Id`）。 */
export async function buildBrowserSignHeaders(
  input: BrowserSignHeaderInput,
): Promise<Record<string, string>> {
  const prepared = prepareSignV2Request(
    {
      method: input.method,
      path: input.path,
      ...(input.query === undefined ? {} : { query: input.query }),
      ...(input.wireBody === undefined
        ? input.body === undefined
          ? {}
          : { body: input.body }
        : { wireBody: input.wireBody }),
      ...(input.headers === undefined ? {} : { headers: input.headers }),
    },
    { timestamp: input.timestamp, nonce: input.nonce },
    input.ua ?? MINIAPP_SIGN_UA,
  )
  const signature = await computeBrowserSignatureV2(
    input.mode,
    prepared.raw,
    input.sessionKey,
    input.material,
    prepared.epoch,
  )
  return {
    [RequestHeaders.SIGN_VERSION]: '2',
    [RequestHeaders.SIGN]: formatSignV2Envelope(prepared.kid, signature),
    [RequestHeaders.TIMESTAMP]: String(input.timestamp),
    [RequestHeaders.NONCE]: input.nonce,
  }
}

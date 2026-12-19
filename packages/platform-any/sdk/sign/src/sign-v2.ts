/**
 * 请求签名 v2 客户端实现（纯 JS / WebCrypto 通用），与 server SignGuard v2 /
 * `@walnut/utils/sign-raw` 的 `buildSignV2Raw` 同源：
 * - `X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`；`kid = e<floor(timestampMs / 12h)>`
 * - canonical = 长度前缀字段序列；body 只以**实际 wire 字节 SHA-256** 出现
 * - 已登录：`HKDF(sha256(sessionKeyBytes), salt=aesKey, info=req:<epoch>)`
 * - 未登录：`HKDF(sha256(UTF8(aesKey)), salt=aesKey, info=anon:req:<epoch>)`
 * - 时间窗 / kid 白名单 / nonce 命名空间由服务端校验；本文件不读存储 / 网络、不缓存密钥、不打印敏感值。
 */
import type { SignableRequest, SignedRequest, Signer } from './types'
import { RequestHeaders } from '@walnut/contract/http'
import {
  buildSignV2Info,
  buildSignV2Raw,
  formatSignV2Envelope,
  normalizeSignV2ContentType,
  resolveSignV2WireBody,
  signV2EpochForTimestamp,
  signV2KidForEpoch,
} from '@walnut/utils/sign-raw'
import { hmacSha256Hex, sha256Bytes, signHmacSha256Hex, utf8Bytes } from './hmac-sha256'
import { base64ToBytes, hkdfSha256 } from './kdf'
import { generateNonce } from './nonce'
import { normalizeRequestTarget } from './sign-raw'

export type SignV2Factor = 'single-factor' | 'dual-factor'

/** v2 请求：可带「实际 wire body 文本」与真实请求头（content-type / X-Sign-Ticket）。 */
export interface SignableRequestV2 extends SignableRequest {
  /**
   * 请求层已按 `resolveSignV2WireBody` 归一好的实际发送 body 文本：
   * `null` = 无 body；`undefined` = 未归一（SDK 按 `body` 自行归一，供直调 / 单测）。
   */
  wireBody?: string | null
  /** 实际发送的请求头（大小写不敏感读取 `content-type` 与 `x-sign-ticket`）。 */
  headers?: Record<string, string>
}

export interface BrowserSignV2Credentials {
  /** 设备握手得到的 AES key：双因子时作为 HKDF salt；单因子匿名时作为 ikm 源 / salt。 */
  aesKey: string
  /** 已登录会话密钥（Base64）；空 / 缺省 = 未登录单因子匿名 v2。 */
  sessionKey?: string
}

export interface BrowserSignV2Headers {
  'X-Sign': string
  'X-Sign-Version': string
  'X-Nonce': string
  'X-Timestamp': string
}

export interface PreparedSignV2Request {
  raw: string
  target: { path: string; query?: string }
  contentType: string
  bodySha256Hex: string
  ticketId: string
  timestamp: number
  nonce: string
  epoch: number
  kid: string
}

export interface SignV2RequestContext {
  timestamp: number
  nonce: string
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
  return hex
}

/** 大小写不敏感读 header（取首个匹配）。 */
export function readSignV2Header(
  headers: Record<string, string> | undefined,
  name: string,
): string | undefined {
  if (headers === undefined) return undefined
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value
  }
  return undefined
}

/**
 * 解析本次请求的 body / content-type / ticketId / epoch / kid 并构造 canonical v2。
 * 不派生密钥、不算 HMAC；供各端 signer（含 mobile WebCrypto 路径）复用同一份原文。
 */
export function prepareSignV2Request(
  request: SignableRequestV2,
  context: SignV2RequestContext,
  ua: string,
): PreparedSignV2Request {
  const target = normalizeRequestTarget(request)
  const headerContentType = readSignV2Header(request.headers, 'content-type')

  let bodyText: string | null
  let contentType: string

  if (request.wireBody !== undefined) {
    bodyText = request.wireBody === '' ? null : request.wireBody
    if (bodyText === null) {
      contentType = ''
    } else {
      const declared = normalizeSignV2ContentType(headerContentType)
      if (declared !== '' && declared !== 'application/json') {
        throw new Error(
          `[sign-sdk] request signing v2 only supports application/json bodies (got ${declared})`,
        )
      }
      contentType = 'application/json'
    }
  } else {
    const resolved = resolveSignV2WireBody(request.body, headerContentType)
    if (!resolved.ok) throw new Error(`[sign-sdk] ${resolved.reason}`)
    bodyText = resolved.body.text
    contentType = resolved.body.contentType
  }

  const bodySha256Hex = bytesToHex(sha256Bytes(utf8Bytes(bodyText ?? '')))
  const epoch = signV2EpochForTimestamp(context.timestamp)
  const kid = signV2KidForEpoch(epoch)
  const ticketId = readSignV2Header(request.headers, RequestHeaders.SIGN_TICKET) ?? ''

  const raw = buildSignV2Raw({
    method: request.method,
    path: target.path,
    ...(target.query === undefined ? {} : { query: target.query }),
    ...(contentType === '' ? {} : { contentType }),
    bodySha256Hex,
    timestamp: context.timestamp,
    nonce: context.nonce,
    kid,
    ...(ticketId === '' ? {} : { ticketId }),
    ua,
  })

  return {
    raw,
    target,
    contentType,
    bodySha256Hex,
    ticketId,
    timestamp: context.timestamp,
    nonce: context.nonce,
    epoch,
    kid,
  }
}

/**
 * 双因子（已登录）请求签名 key：`HKDF-SHA256(ikm=sha256(base64decode(sessionKey)),
 * salt=UTF8(aesKey), info="walnut-reqsign-v2:req:<epoch>", 32)`。
 */
export function deriveSignV2RequestKey(
  sessionKey: string,
  aesKey: string,
  epoch: number,
): Uint8Array {
  const sessionKeyHash = sha256Bytes(base64ToBytes(sessionKey))
  return hkdfSha256(
    sessionKeyHash,
    utf8Bytes(aesKey),
    utf8Bytes(buildSignV2Info('request', epoch)),
    32,
  )
}

/**
 * 单因子匿名（未登录）请求签名 key：`HKDF-SHA256(ikm=sha256(UTF8(aesKey)), salt=UTF8(aesKey),
 * info="walnut-reqsign-v2:anon:req:<epoch>", 32)`。与 v1 的 `HMAC(raw, aesKey)` 域隔离。
 */
export function deriveSignV2AnonymousRequestKey(aesKey: string, epoch: number): Uint8Array {
  const aesKeyBytes = utf8Bytes(aesKey)
  return hkdfSha256(
    sha256Bytes(aesKeyBytes),
    aesKeyBytes,
    utf8Bytes(buildSignV2Info('anonymous-request', epoch)),
    32,
  )
}

/**
 * 响应签名 key（kResp）：`HKDF-SHA256(sha256(sessionKeyBytes), salt=UTF8(aesKey),
 * info="walnut-reqsign-v2:resp:<epoch>", 32)`。只用于成功 JSON 响应签名（见 response-sign 任务）。
 */
export function deriveSignV2ResponseKey(
  sessionKey: string,
  aesKey: string,
  epoch: number,
): Uint8Array {
  const sessionKeyHash = sha256Bytes(base64ToBytes(sessionKey))
  return hkdfSha256(
    sessionKeyHash,
    utf8Bytes(aesKey),
    utf8Bytes(buildSignV2Info('response', epoch)),
    32,
  )
}

/** 按凭据选择因子并派生本次请求 key（与 prepareSignV2Request 的 epoch 对齐）。 */
export function resolveSignV2Key(
  credentials: BrowserSignV2Credentials,
  epoch: number,
): { factor: SignV2Factor; key: Uint8Array; info: string } {
  if (credentials.sessionKey !== undefined && credentials.sessionKey !== '') {
    return {
      factor: 'dual-factor',
      key: deriveSignV2RequestKey(credentials.sessionKey, credentials.aesKey, epoch),
      info: buildSignV2Info('request', epoch),
    }
  }

  return {
    factor: 'single-factor',
    key: deriveSignV2AnonymousRequestKey(credentials.aesKey, epoch),
    info: buildSignV2Info('anonymous-request', epoch),
  }
}

function toV2Headers(
  timestamp: number,
  nonce: string,
  kid: string,
  signature: string,
): BrowserSignV2Headers {
  return {
    [RequestHeaders.SIGN_VERSION]: '2',
    [RequestHeaders.SIGN]: formatSignV2Envelope(kid, signature),
    [RequestHeaders.NONCE]: nonce,
    [RequestHeaders.TIMESTAMP]: String(timestamp),
  }
}

export interface BrowserSignV2Options {
  /** 进入 canonical 的 UA：admin/desktop = 实际 navigator.userAgent；native = 固定 MINIAPP_SIGN_UA。 */
  ua: string
  /** 单测注入；运行期省略 = Date.now()。 */
  timestamp?: number
  /** 单测注入；运行期省略 = generateNonce()（16B 随机 → 32 hex）。 */
  nonce?: string
  /** 算法端口；缺省 = HMAC-SHA256 hex（WebCrypto 优先，纯 JS 回退）。 */
  signer?: Signer<string | Uint8Array>
}

export interface BrowserSignV2Result extends SignedRequest {
  factor: SignV2Factor
  kid: string
  epoch: number
  headers: BrowserSignV2Headers
  bodySha256Hex: string
  contentType: string
  ticketId: string
}

/** 用显式密钥材料签一笔 v2 浏览器请求：返回原文、签名、kid/epoch、因子与 4 个头。 */
export async function signBrowserSessionV2(
  request: SignableRequestV2,
  credentials: BrowserSignV2Credentials,
  options: BrowserSignV2Options,
): Promise<BrowserSignV2Result> {
  if (credentials.aesKey === '') {
    throw new Error('[sign-sdk] v2 signing requires aesKey')
  }
  const timestamp = options.timestamp ?? Date.now()
  const nonce = options.nonce ?? generateNonce()
  const prepared = prepareSignV2Request(request, { timestamp, nonce }, options.ua)
  const { factor, key } = resolveSignV2Key(credentials, prepared.epoch)
  const signer = options.signer ?? signHmacSha256Hex
  const signature = await signer(prepared.raw, key)

  return {
    raw: prepared.raw,
    signature,
    timestamp,
    nonce,
    factor,
    kid: prepared.kid,
    epoch: prepared.epoch,
    bodySha256Hex: prepared.bodySha256Hex,
    contentType: prepared.contentType,
    ticketId: prepared.ticketId,
    headers: toV2Headers(timestamp, nonce, prepared.kid, signature),
  }
}

/** `signBrowserSessionV2` 的 headers-only 版本。 */
export async function buildBrowserSignHeadersV2(
  request: SignableRequestV2,
  credentials: BrowserSignV2Credentials,
  options: BrowserSignV2Options,
): Promise<BrowserSignV2Headers> {
  return (await signBrowserSessionV2(request, credentials, options)).headers
}

export interface BrowserSessionSignerV2Options<
  TCredentials extends BrowserSignV2Credentials = BrowserSignV2Credentials,
> {
  /** 密钥端口：按请求解析当前 AES / sessionKey；SDK 不缓存、不打印。 */
  keyProvider: (request: SignableRequestV2) => TCredentials | Promise<TCredentials>
  /** 进入 canonical 的 UA；函数形式可每请求读取 navigator.userAgent。 */
  ua: string | ((request: SignableRequestV2) => string)
  now?: () => number
  nonce?: () => string
  signer?: Signer<string | Uint8Array>
}

export interface BrowserSessionSignerV2 {
  sign: (request: SignableRequestV2) => Promise<BrowserSignV2Headers>
  signDetailed: (request: SignableRequestV2) => Promise<BrowserSignV2Result>
}

/** 端口版 v2 浏览器签名器：每次 sign 重新取密钥 / 时间 / nonce（40113 重签自动换 epoch）。 */
export function createBrowserSessionSignerV2<
  TCredentials extends BrowserSignV2Credentials = BrowserSignV2Credentials,
>(options: BrowserSessionSignerV2Options<TCredentials>): BrowserSessionSignerV2 {
  const now = options.now ?? Date.now
  const nonceFor = options.nonce ?? generateNonce
  const signer = options.signer ?? signHmacSha256Hex

  const signDetailed = async (request: SignableRequestV2): Promise<BrowserSignV2Result> => {
    const timestamp = now()
    const nonce = nonceFor()
    const ua = typeof options.ua === 'function' ? options.ua(request) : options.ua
    const prepared = prepareSignV2Request(request, { timestamp, nonce }, ua)
    const credentials = await options.keyProvider(request)
    if (credentials.aesKey === '') {
      throw new Error('[sign-sdk] v2 signing requires aesKey')
    }
    const { factor, key } = resolveSignV2Key(credentials, prepared.epoch)
    const signature = await signer(prepared.raw, key)

    return {
      raw: prepared.raw,
      signature,
      timestamp,
      nonce,
      factor,
      kid: prepared.kid,
      epoch: prepared.epoch,
      bodySha256Hex: prepared.bodySha256Hex,
      contentType: prepared.contentType,
      ticketId: prepared.ticketId,
      headers: toV2Headers(timestamp, nonce, prepared.kid, signature),
    }
  }

  return {
    signDetailed,
    sign: async (request) => (await signDetailed(request)).headers,
  }
}

/** 纯 JS HMAC 别名：native（无 crypto.subtle）signer 显式注入用。 */
export const signV2HmacSha256Hex = hmacSha256Hex

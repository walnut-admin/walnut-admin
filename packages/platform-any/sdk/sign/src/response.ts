/**
 * `@walnut/sign-sdk/response` — 响应签名（`X-Response-Sign`）纯协议层：kResp / kRespDevice 派生、
 * resp-v2 raw、resp-v3 raw（委托 contract）、`v2|v3.<e-kid>.<64hex>` envelope 解析、epoch、nonce、HMAC 比对。
 * 不读存储 / 不发 HTTP / 不含白名单与失败策略：白名单在 `@walnut/contract/response-sign`，
 * 验签编排 / 失败原因 / 重试策略在 `@walnut/request`；原语来自 `@walnut/crypto-sdk`。
 * LINK: apps/docs/src/zh-CN/content/shared/sign.md
 */
import {
  RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX as CANONICAL_RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX,
  RESPONSE_SIGN_HKDF_INFO_PREFIX as CANONICAL_RESPONSE_SIGN_HKDF_INFO_PREFIX,
  RESPONSE_SIGN_RAW_PREFIX as CANONICAL_RESPONSE_SIGN_RAW_PREFIX,
  RESPONSE_SIGN_V3_RAW_PREFIX as CANONICAL_RESPONSE_SIGN_V3_RAW_PREFIX,
  RESPONSE_SIGN_V3_VERSION as CANONICAL_RESPONSE_SIGN_V3_VERSION,
  RESPONSE_SIGN_VERSION as CANONICAL_RESPONSE_SIGN_VERSION,
  buildResponseSignRawV3 as canonicalBuildResponseSignRawV3,
} from '@walnut/contract/response-sign'
import {
  base64ToBytesFlexible,
  hkdfSha256,
  hmacSha256Bytes,
  sha256Bytes,
  utf8Bytes,
} from '@walnut/crypto-sdk'
import { generateNonce, utf8ByteLength as protocolUtf8ByteLength } from './protocol'

/*
 * 常量与 v3 raw 显式重声明 / 零逻辑委托：真源在 `@walnut/contract/response-sign`
 * （server / request 共用），这样 dist 的 `.d.ts` 自包含、不引用 workspace 包类型。
 */
export const RESPONSE_SIGN_VERSION: 'v2' = CANONICAL_RESPONSE_SIGN_VERSION
export const RESPONSE_SIGN_RAW_PREFIX: string = CANONICAL_RESPONSE_SIGN_RAW_PREFIX
export const RESPONSE_SIGN_HKDF_INFO_PREFIX: string = CANONICAL_RESPONSE_SIGN_HKDF_INFO_PREFIX
export const RESPONSE_SIGN_V3_VERSION: 'v3' = CANONICAL_RESPONSE_SIGN_V3_VERSION
export const RESPONSE_SIGN_V3_RAW_PREFIX: string = CANONICAL_RESPONSE_SIGN_V3_RAW_PREFIX
export const RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX: string =
  CANONICAL_RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX

/** `buildResponseSignRawV3` 入参（与 contract 同形；显式重声明使 d.ts 自包含）。 */
export interface ResponseSignRawV3Input {
  method: string | undefined
  path: string
  requestNonce: string
  status: number | string
  bodySha256Hex: string
}

/** `resp-v3` raw：委托 `@walnut/contract/response-sign` 的唯一实现（不复制）。 */
export function buildResponseSignRawV3(input: ResponseSignRawV3Input): string {
  return canonicalBuildResponseSignRawV3(input)
}

/** 单个 epoch 的长度（12 小时，毫秒；与 v2 请求 kid 同源）。 */
export const RESPONSE_SIGN_EPOCH_MS = 12 * 60 * 60 * 1000

/** 允许的 kid epoch 偏差（相邻 epoch 内接受；与 v2 时间窗 + 跨边界语义一致）。 */
export const RESPONSE_SIGN_EPOCH_TOLERANCE = 1

/** UTF-8 字节长度（与服务端 `Buffer.byteLength(..., 'utf8')` 同口径；委托 protocol 的共享 helper）。 */
export function utf8ByteLength(value: string): number {
  return protocolUtf8ByteLength(value)
}

const EPOCH_KID_PATTERN = /^e(\d+)$/
const RESPONSE_SIGN_ENVELOPE_PATTERN = /^v(2|3)\.(e\d+)\.([0-9a-f]{64})$/

/** 响应签协商用 `X-Nonce`（32 位小写 hex）；sign-free 请求没有签名器时由请求层补齐。 */
export function generateResponseSignNonce(): string {
  return generateNonce()
}

/** epoch（毫秒时间戳 → 12h 时间片）。 */
export function responseSignEpoch(nowMs: number): number {
  return Math.floor(nowMs / RESPONSE_SIGN_EPOCH_MS)
}

/** kid（`e<epoch>`）→ epoch；非法返回 null。 */
export function responseSignEpochForKid(kid: string): number | null {
  const matched = EPOCH_KID_PATTERN.exec(kid)
  if (!matched) return null
  const epoch = Number(matched[1])
  return Number.isSafeInteger(epoch) ? epoch : null
}

/** 按请求 `X-Timestamp` 推导响应 kid（`e<floor(ts / 12h)>`）；非安全整数 / 负值 → null。 */
export function responseSignKidForTimestamp(timestampMs: number): string | null {
  if (!Number.isSafeInteger(timestampMs) || timestampMs < 0) return null
  return `e${Math.floor(timestampMs / RESPONSE_SIGN_EPOCH_MS)}`
}

export interface ResponseSignEnvelope {
  readonly version: 'v2' | 'v3'
  readonly kid: string
  readonly epoch: number
  readonly hmac: string
}

/** 解析 `X-Response-Sign`：`v2|v3.<e-kid>.<64hex>`；非法返回 null。 */
export function parseResponseSignHeader(
  value: string | undefined | null,
): ResponseSignEnvelope | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  const matched = RESPONSE_SIGN_ENVELOPE_PATTERN.exec(trimmed)
  if (!matched) return null
  const version = matched[1] === '3' ? 'v3' : 'v2'
  const kid = matched[2]!
  const epoch = responseSignEpochForKid(kid)
  if (epoch === null) return null
  return { version, kid, epoch, hmac: matched[3]! }
}

function hexOf(bytes: Uint8Array): string {
  let out = ''
  for (let index = 0; index < bytes.length; index += 1) {
    out += bytes[index]!.toString(16).padStart(2, '0')
  }
  return out
}

/** 字符串 UTF-8 字节的 SHA-256 小写 hex（响应体哈希）。 */
export function sha256HexOfText(text: string): string {
  return hexOf(sha256Bytes(utf8Bytes(text)))
}

/**
 * 响应签名原文（v2；与 server / 历史 sign-v2 逐字节一致）：
 * `resp-v2\n<len>:<nonce>\n<len>:<status>\n<len>:<bodySha256Hex>\n`。
 */
export function buildResponseSignRaw(input: {
  requestNonce: string
  status: number | string
  bodySha256Hex: string
}): string {
  const nonce = String(input.requestNonce)
  const status = String(input.status)
  const bodyHash = String(input.bodySha256Hex)
  return (
    `${RESPONSE_SIGN_RAW_PREFIX}\n` +
    `${utf8ByteLength(nonce)}:${nonce}\n` +
    `${utf8ByteLength(status)}:${status}\n` +
    `${utf8ByteLength(bodyHash)}:${bodyHash}\n`
  )
}

/**
 * 派生响应签名 key kResp（32 字节）：
 * `HKDF-SHA256(SHA256(base64decode(sessionKey)), UTF8(aesKey), "walnut-reqsign-v2:resp:"+epoch, 32)`。
 */
export function deriveSignV2ResponseKey(
  sessionKey: string,
  aesKey: string,
  epoch: number,
): Uint8Array {
  if (sessionKey === '' || aesKey === '') {
    throw new Error('[sign-sdk] response signing requires sessionKey / aesKey')
  }
  if (!Number.isSafeInteger(epoch) || epoch < 0) {
    throw new Error('[sign-sdk] invalid response epoch')
  }
  const sessionKeyBytes = base64ToBytesFlexible(sessionKey)
  if (sessionKeyBytes.length === 0) {
    throw new Error('[sign-sdk] sessionKey is not valid base64')
  }
  const ikm = sha256Bytes(sessionKeyBytes)
  return hkdfSha256(
    ikm,
    utf8Bytes(aesKey),
    utf8Bytes(`${RESPONSE_SIGN_HKDF_INFO_PREFIX}${epoch}`),
    32,
  )
}

/** `deriveSignV2ResponseKey` 的协议侧别名（request 层历史命名）。 */
export const deriveResponseSignKey = deriveSignV2ResponseKey

/**
 * R4 设备绑定响应签 key（kRespDevice，32 字节）：
 * `HKDF-SHA256(ikm=SHA256(UTF8(aesKey)), salt=UTF8(aesKey), info="walnut-reqsign-v2:anon:resp:"+epoch)`。
 * 与 anon kReq `walnut-reqsign-v2:anon:req:` 镜像；与 kResp 域分离（匿名 / sign-free 无 sessionKey）。
 */
export function deriveResponseSignDeviceKey(aesKey: string, epoch: number): Uint8Array {
  if (typeof aesKey !== 'string' || aesKey === '') {
    throw new Error('[sign-sdk] aesKey is required for device response key')
  }
  if (!Number.isSafeInteger(epoch) || epoch < 0) {
    throw new Error('[sign-sdk] invalid response epoch')
  }
  const aesKeyBytes = utf8Bytes(aesKey)
  const ikm = sha256Bytes(aesKeyBytes)
  return hkdfSha256(
    ikm,
    aesKeyBytes,
    utf8Bytes(`${RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX}${epoch}`),
    32,
  )
}

/** 响应签 HMAC 固定为 64 位小写 hex。 */
export function isResponseSignHmacHex(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value)
}

/** 计算响应签 HMAC（raw + key → 64 位小写 hex）；供签发与验签共用同一公式。 */
export function responseSignHmacHex(raw: string, key: Uint8Array): string {
  return hexOf(hmacSha256Bytes(raw, key))
}

/** 常数时间比较两块字节（仅用于 HMAC 结果；长度不同直接 false）。 */
function timingSafeEqualBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  let diff = 0
  for (let index = 0; index < left.length; index += 1) {
    diff |= left[index]! ^ right[index]!
  }
  return diff === 0
}

/**
 * 验签用的常数时间 HMAC 比对：`expectedHmacHex` 必须是 64 位小写 hex（否则 false）；
 * 不抛错（try/catch 由调用方按 `verifier-error` 处理）。
 */
export function responseSignHmacMatches(
  raw: string,
  key: Uint8Array,
  expectedHmacHex: string,
): boolean {
  if (!isResponseSignHmacHex(expectedHmacHex)) return false
  const expected = new Uint8Array(32)
  for (let index = 0; index < 32; index += 1) {
    expected[index] = Number.parseInt(expectedHmacHex.slice(index * 2, index * 2 + 2), 16)
  }
  return timingSafeEqualBytes(hmacSha256Bytes(raw, key), expected)
}

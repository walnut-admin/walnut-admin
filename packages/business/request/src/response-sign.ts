/**
 * 高价值响应签名（`X-Response-Sign`）客户端校验：协议原文、kResp 派生、验签与端适配 helper。
 * 头 `v2.<kid>.<hmac>`；raw = `resp-v2\n<len>:<nonce>\n<len>:<status>\n<len>:<bodySha256Hex>\n`；
 * kResp = HKDF-SHA256(SHA256(base64decode(sessionKey)), UTF8(aesKey), "walnut-reqsign-v2:resp:"+epoch)。
 * 只验 v2 dual-factor 成功响应（错误壳不签），由 runtime 在成功信封解出后、`afterSuccess` 字段解密前调用。
 * 白名单端点（共享 `@walnut/contract/response-sign`）缺头 / 验签失败 → fail-closed；带头端点始终验签。
 * body hash 只用 transport 交出的**原始文本**（axios 捕获 transformResponse 入参；fetch 用 `response.text()`）。
 * 不自动重试、不 refresh / 清态：响应被篡改不会因重发变可信；错误 kind `response-signature` + 业务码 40099。
 * LINK: apps/docs/src/zh-CN/content/plans/request-signing-hardening-plan.md §3.3.5
 */
import type {
  ResponseSignAcceptMode,
  ResponseSignCheck,
  ResponseSignFactor,
  ResponseSignOutcome,
  ResponseSignPort,
} from './types'
import { SIGN_V3_ENVELOPE_PATTERN, SIGN_V3_PREAUTH_ENVELOPE_PATTERN } from '@walnut/contract'
import {
  buildResponseSignRawV3,
  isResponseSignAnonymousRequired,
  isResponseSignRequired,
  isResponseSignSignFreeRequired,
  ResponseHeaders,
} from '@walnut/contract/response-sign'
import {
  base64ToBytes,
  hkdfSha256,
  hmacSha256Bytes,
  sha256Bytes,
  utf8Bytes,
} from '@walnut/sign-sdk'

/** 响应签名 `raw` 前缀（与 `@walnut/contract/response-sign` / sign-v2 对齐）。 */
export const RESPONSE_SIGN_RAW_PREFIX = 'resp-v2'

/** kResp HKDF info 前缀（`walnut-reqsign-v2:resp:<epoch>`）。 */
export const RESPONSE_SIGN_HKDF_INFO_PREFIX = 'walnut-reqsign-v2:resp:'

/** 响应签名信封前缀。 */
export const RESPONSE_SIGN_VERSION = 'v2'

/** 响应签 v3 信封前缀 / raw 前缀 / 设备绑定 kRespDevice HKDF info 前缀。 */
export const RESPONSE_SIGN_V3_VERSION = 'v3'
export const RESPONSE_SIGN_V3_RAW_PREFIX = 'resp-v3'
export const RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX = 'walnut-reqsign-v2:anon:resp:'

export { buildResponseSignRawV3 }

/**
 * 响应签 v3 协商用的请求 `X-Nonce`（32 位小写 hex）：sign-free 请求没有签名器可产 nonce，
 * 由 runtime 在 accept-v3 时补齐（已签名请求仍由 signer 覆盖为签名 nonce）。
 * 与 `@walnut/sign-sdk` 的 generateNonce 同形（本文件是 request 内 sign-sdk 唯一允许消费点）。
 */
export function generateResponseSignNonce(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi !== undefined && typeof cryptoApi.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    cryptoApi.getRandomValues(bytes)
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  }
  let hex = ''
  for (let index = 0; index < 4; index += 1) {
    hex += (Math.floor(Math.random() * 0x1_0000_0000) >>> 0).toString(16).padStart(8, '0')
  }
  return hex
}

/** 单个 epoch 的长度（12 小时，毫秒）。 */
export const RESPONSE_SIGN_EPOCH_MS = 12 * 60 * 60 * 1000

/** 允许的 kid epoch 偏差（相邻 epoch 内接受；与 v2 时间窗 + 跨边界语义一致）。 */
export const RESPONSE_SIGN_EPOCH_TOLERANCE = 1

/** 客户端侧失败原因（可进日志 / telemetry；不含 body / 密钥 / 签名原文）。 */
export type ResponseSignFailureReason =
  | 'malformed'
  | 'missing'
  | 'raw-body-missing'
  | 'request-nonce-missing'
  | 'kid-mismatch'
  | 'epoch-out-of-window'
  | 'credentials-unavailable'
  | 'bad-signature'
  | 'verifier-error'
  /** `required` 模式收到 v2 头（只能接受 v3）。 */
  | 'version-downgrade'
  /** accept 未开（off）却收到 v3 头。 */
  | 'unexpected-version'

const EPOCH_KID_PATTERN = /^e(\d+)$/
const RESPONSE_SIGN_ENVELOPE_PATTERN = /^v(2|3)\.(e\d+)\.([0-9a-f]{64})$/

export interface ResponseSignCredentials {
  /** 当前会话签名根（base64；登录响应 / auth-sdk 持有）。 */
  readonly sessionKey: string
  /** 设备握手得到的 aesKey（HKDF salt；仅内存）。 */
  readonly aesKey: string
}

export interface ResponseSignVerifyInput extends ResponseSignCheck {
  readonly rawBody?: string
}

export interface ResponseSignVerifierOptions {
  /** 读取「本次请求时」的会话材料（aesKey + sessionKey）；缺失即 fail-closed。 */
  getCredentials: () => ResponseSignCredentials | null | Promise<ResponseSignCredentials | null>
  /**
   * R4：设备响应签密钥材料（只 aesKey；派生 `kRespDevice`）。缺省 = 不允许设备绑定验签
   * （匿名 / sign-free 响应若带 v3 头会 credentials-unavailable → fail-closed）。
   */
  getDeviceKey?: () => string | null | Promise<string | null>
  /**
   * `enforce`（默认）= 白名单 v2 请求缺头即失败；`off` = 显式回滚开关（不验签，**不静默降级**：
   * 需要与服务端响应签名开关同步关闭，文档 / 报告登记）。
   */
  mode?: 'enforce' | 'off'
  /**
   * 响应签 v3 协商模式（组合根与 runtime `responseSignAccept` 用同一常量）：
   * `off`（默认）= 只按现状验 v2；`prefer` = 有 v3 验 v3、无则 v2；`required` = 只接受 v3
   * （v2 头 → version-downgrade；匿名/sign-free 白名单缺头 fail-closed）。
   */
  accept?: ResponseSignAcceptMode
  /** 单测注入时钟；运行期 `Date.now`。 */
  now?: () => number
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

/** UTF-8 字节长度（与服务端 Buffer.byteLength(..., 'utf8') 同口径）。 */
export function utf8ByteLength(value: string): number {
  return utf8Bytes(value).length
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
 * 响应签名原文（与 sign-v2 / 服务端逐字节一致）：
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
 * 派生响应签名 key（32 字节）：`HKDF-SHA256(SHA256(base64decode(sessionKey)), UTF8(aesKey),
 * "walnut-reqsign-v2:resp:" + epoch, 32)`。
 * NOTE(sign-v2)：与 `@walnut/sign-sdk` 的 `deriveSignV2ResponseKey` 同公式；合并后可换用后者（单一真源）。
 */
export function deriveResponseSignKey(
  sessionKey: string,
  aesKey: string,
  epoch: number,
): Uint8Array {
  if (sessionKey === '' || aesKey === '') {
    throw new Error('[response-sign] sessionKey / aesKey is required')
  }
  if (!Number.isSafeInteger(epoch) || epoch < 0) {
    throw new Error('[response-sign] invalid epoch')
  }
  const sessionKeyBytes = base64ToBytes(sessionKey)
  if (sessionKeyBytes.length === 0) {
    throw new Error('[response-sign] sessionKey is not valid base64')
  }
  const ikm = sha256Bytes(sessionKeyBytes)
  return hkdfSha256(
    ikm,
    utf8Bytes(aesKey),
    utf8Bytes(`${RESPONSE_SIGN_HKDF_INFO_PREFIX}${epoch}`),
    32,
  )
}

/**
 * R4 设备绑定响应签 key（kRespDevice，32 字节）：
 * `HKDF-SHA256(ikm=SHA256(UTF8(aesKey)), salt=UTF8(aesKey), info="walnut-reqsign-v2:anon:resp:"+epoch)`。
 * 与 anon kReq `walnut-reqsign-v2:anon:req:` 镜像；与 kResp 域分离（匿名 / sign-free 无 sessionKey）。
 */
export function deriveResponseSignDeviceKey(aesKey: string, epoch: number): Uint8Array {
  if (typeof aesKey !== 'string' || aesKey === '') {
    throw new Error('[response-sign] aesKey is required for device response key')
  }
  if (!Number.isSafeInteger(epoch) || epoch < 0) {
    throw new Error('[response-sign] invalid epoch')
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

/** 常数时间比较两块字节（仅用于 HMAC 结果；长度不同直接 false）。 */
function timingSafeEqualBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  let diff = 0
  for (let index = 0; index < left.length; index += 1) {
    diff |= left[index]! ^ right[index]!
  }
  return diff === 0
}

/** 把 hex 字符串解码为字节；非法返回 null（不抛）。 */
function hexToBytes(value: string): Uint8Array | null {
  if (value.length % 2 !== 0 || !/^[0-9a-f]+$/.test(value)) return null
  const out = new Uint8Array(value.length / 2)
  for (let index = 0; index < out.length; index += 1) {
    out[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16)
  }
  return out
}

export interface ResponseSignVerifyResult extends ResponseSignOutcome {
  readonly reason?: ResponseSignFailureReason
}

export interface ResponseSignVerifyOptions {
  now?: () => number
  /** 响应签 v3 协商模式；缺省 `off`（只接受 v2）。 */
  accept?: ResponseSignAcceptMode
  /** R4 设备响应签密钥材料（aesKey → kRespDevice）；缺省不可用。 */
  deviceKey?: string | null
}

/**
 * v3 响应验签的候选密钥（按因子 / 设备白名单选择；kResp 与 kRespDevice 域分离）：
 * - `single-factor`（v2 anon 或 v3-pre pk1）→ 只用 kRespDevice；
 * - `dual-factor` / `session-key` → 只用 kResp；
 * - `none`（sign-free / 未签）→ 设备白名单路径优先 kRespDevice，否则 kResp；两者都可用时按序尝试。
 */
function resolveResponseSignV3Candidates(
  input: ResponseSignVerifyInput,
  credentials: ResponseSignCredentials | null,
  deviceKey: string | null | undefined,
  epoch: number,
): Uint8Array[] {
  const factor: ResponseSignFactor =
    input.requestSignFactor ??
    (input.requestSignV3 === true
      ? 'session-key'
      : input.requestSignV2 === true
        ? 'dual-factor'
        : 'none')
  const anonymousPath = isResponseSignAnonymousRequired(input.method, input.path)
  const signFreePath = isResponseSignSignFreeRequired(input.method, input.path)
  const sessionKey =
    credentials !== null && typeof credentials.sessionKey === 'string' ? credentials.sessionKey : ''
  const aesKey =
    credentials !== null && typeof credentials.aesKey === 'string' ? credentials.aesKey : ''
  const hasSession = sessionKey !== '' && aesKey !== ''
  const hasDevice = typeof deviceKey === 'string' && deviceKey !== ''

  const sessionCandidate = (): Uint8Array | null =>
    hasSession ? deriveResponseSignKey(sessionKey, aesKey, epoch) : null
  const deviceCandidate = (): Uint8Array | null =>
    hasDevice ? deriveResponseSignDeviceKey(deviceKey, epoch) : null

  const keys: Uint8Array[] = []
  // sign-free（refresh / signout）：SignGuard 未运行、服务端无 kResp 上下文 → 总是 kRespDevice，
  // 即使客户端仍给该请求带了 X-Sign（admin 的 refresh/signout 会签；服务端不读它）。
  if (signFreePath) {
    const device = deviceCandidate()
    if (device !== null) keys.push(device)
    return keys
  }
  // 匿名白名单：single-factor / none → kRespDevice；已登录 dual/session 若带签则服务端用 kResp。
  if (anonymousPath) {
    if (factor === 'dual-factor' || factor === 'session-key') {
      const session = sessionCandidate()
      if (session !== null) keys.push(session)
      return keys
    }
    const device = deviceCandidate()
    if (device !== null) keys.push(device)
    return keys
  }
  if (factor === 'single-factor') {
    const device = deviceCandidate()
    if (device !== null) keys.push(device)
    return keys
  }
  if (factor === 'dual-factor' || factor === 'session-key') {
    const session = sessionCandidate()
    if (session !== null) keys.push(session)
    return keys
  }
  const session = sessionCandidate()
  if (session !== null) keys.push(session)
  const device = deviceCandidate()
  if (device !== null) keys.push(device)
  return keys
}

/**
 * 纯函数验签：header 缺失时按白名单 / `required` 判定 `missing`（否则跳过，错误壳缺头走此）；
 * header 存在则始终严格验签（v2→kResp / `resp-v2`；v3→`resp-v3` + method/path；版本不符
 * → `version-downgrade` / `unexpected-version`）。`failure !== null` 必须 fail-closed。
 */
export function verifyResponseSignature(
  input: ResponseSignVerifyInput,
  credentials: ResponseSignCredentials | null,
  options: ResponseSignVerifyOptions = {},
): ResponseSignVerifyResult {
  const accept = options.accept ?? 'off'
  const header = input.responseSignHeader
  if (header === undefined || header === null || header.trim() === '') {
    const signedRequest = input.requestSignV2 === true || input.requestSignV3 === true
    if (signedRequest && isResponseSignRequired(input.method, input.path)) {
      return { verified: false, failure: 'missing', reason: 'missing' }
    }
    // R4：required 模式下匿名 / sign-free 设备白名单缺头也 fail-closed（prefer 只 verify-if-present）。
    if (
      accept === 'required' &&
      (isResponseSignAnonymousRequired(input.method, input.path) ||
        isResponseSignSignFreeRequired(input.method, input.path))
    ) {
      return { verified: false, failure: 'missing', reason: 'missing' }
    }
    return { verified: false, failure: null }
  }

  const envelope = parseResponseSignHeader(header)
  if (envelope === null) return { verified: false, failure: 'malformed', reason: 'malformed' }

  // 版本协商：v3 头必须来自 accept 开启的客户端；required 客户端不接受 v2 头（防降级）。
  if (envelope.version === 'v3' && accept === 'off') {
    return { verified: false, failure: 'unexpected-version', reason: 'unexpected-version' }
  }
  if (envelope.version === 'v2' && accept === 'required') {
    return { verified: false, failure: 'version-downgrade', reason: 'version-downgrade' }
  }

  if (typeof input.rawBody !== 'string') {
    return { verified: false, failure: 'raw-body-missing', reason: 'raw-body-missing' }
  }

  const nonce = input.requestNonce
  if (typeof nonce !== 'string' || nonce === '') {
    return {
      verified: false,
      failure: 'request-nonce-missing',
      reason: 'request-nonce-missing',
    }
  }

  if (
    typeof input.requestKid === 'string' &&
    input.requestKid !== '' &&
    input.requestKid !== envelope.kid
  ) {
    return { verified: false, failure: 'kid-mismatch', reason: 'kid-mismatch' }
  }

  const now = options.now?.() ?? Date.now()
  if (Math.abs(responseSignEpoch(now) - envelope.epoch) > RESPONSE_SIGN_EPOCH_TOLERANCE) {
    return { verified: false, failure: 'epoch-out-of-window', reason: 'epoch-out-of-window' }
  }

  const received = hexToBytes(envelope.hmac)
  if (received === null) return { verified: false, failure: 'malformed', reason: 'malformed' }

  const bodySha256Hex = sha256HexOfText(input.rawBody)

  if (envelope.version === 'v2') {
    if (
      credentials === null ||
      typeof credentials.sessionKey !== 'string' ||
      credentials.sessionKey === '' ||
      typeof credentials.aesKey !== 'string' ||
      credentials.aesKey === ''
    ) {
      return {
        verified: false,
        failure: 'credentials-unavailable',
        reason: 'credentials-unavailable',
      }
    }
    try {
      const key = deriveResponseSignKey(credentials.sessionKey, credentials.aesKey, envelope.epoch)
      const raw = buildResponseSignRaw({
        requestNonce: nonce,
        status: input.status,
        bodySha256Hex,
      })
      const expectedBytes = hmacSha256Bytes(raw, key)
      if (!timingSafeEqualBytes(expectedBytes, received)) {
        return { verified: false, failure: 'bad-signature', reason: 'bad-signature' }
      }
    } catch {
      return { verified: false, failure: 'verifier-error', reason: 'verifier-error' }
    }
    return { verified: true, failure: null }
  }

  let candidates: Uint8Array[]
  try {
    candidates = resolveResponseSignV3Candidates(
      input,
      credentials,
      options.deviceKey,
      envelope.epoch,
    )
  } catch {
    return { verified: false, failure: 'verifier-error', reason: 'verifier-error' }
  }
  if (candidates.length === 0) {
    return {
      verified: false,
      failure: 'credentials-unavailable',
      reason: 'credentials-unavailable',
    }
  }

  try {
    const raw = buildResponseSignRawV3({
      method: input.method,
      path: input.path,
      requestNonce: nonce,
      status: input.status,
      bodySha256Hex,
    })
    for (const key of candidates) {
      const expectedBytes = hmacSha256Bytes(raw, key)
      if (timingSafeEqualBytes(expectedBytes, received)) {
        return { verified: true, failure: null }
      }
    }
  } catch {
    return { verified: false, failure: 'verifier-error', reason: 'verifier-error' }
  }

  return { verified: false, failure: 'bad-signature', reason: 'bad-signature' }
}

/**
 * 创建 runtime 的 `responseSign` 端口：从宿主取当前会话材料 + 时钟。
 * 宿主（admin / miniapp / mobile）只在组合根提供 `getCredentials`；白名单 / 协议在共享层。
 */
export function createResponseSignVerifier(options: ResponseSignVerifierOptions): ResponseSignPort {
  return {
    async check(input: ResponseSignCheck): Promise<ResponseSignOutcome> {
      if (options.mode === 'off') return { verified: false, failure: null }
      try {
        const credentials = await options.getCredentials()
        // R4 设备 key provider 不可用（老测试 / 无 store 上下文）只影响设备绑定验签，
        // 不得让 v2 / kResp 路径变成 verifier-error；后续缺密钥会按 credentials-unavailable fail-closed。
        let deviceKey: string | null = null
        if (options.getDeviceKey !== undefined) {
          try {
            deviceKey = await options.getDeviceKey()
          } catch {
            deviceKey = null
          }
        }
        const result = verifyResponseSignature(input, credentials, {
          ...(options.now === undefined ? {} : { now: options.now }),
          accept: options.accept ?? 'off',
          deviceKey,
        })
        return result.failure === null
          ? { verified: result.verified, failure: null }
          : { verified: false, failure: result.failure }
      } catch {
        return { verified: false, failure: 'verifier-error' }
      }
    },
  }
}

/* ------------------------------------------------------------------------------------------------
 * Transport helpers：读响应头 / 读已发请求的签名上下文 / axios 原始响应文本捕获
 * ---------------------------------------------------------------------------------------------- */

function headerNameOf(entry: string): string {
  return entry.trim().toLowerCase()
}

function asHeaderValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) {
    const first = value.find((item): item is string => typeof item === 'string' && item !== '')
    return first
  }
  return undefined
}

/**
 * 大小写不敏感地读一个头（兼容普通对象、`Headers` / `AxiosHeaders` 的 `.get(name)`、元组数组）。
 */
export function readHeaderValue(headers: unknown, name: string): string | undefined {
  if (headers === undefined || headers === null) return undefined
  if (typeof headers === 'string') return undefined
  const target = headerNameOf(name)

  if (typeof (headers as { get?: unknown }).get === 'function') {
    try {
      const value = (headers as { get: (key: string) => unknown }).get(name)
      const text = asHeaderValue(value)
      if (text !== undefined) return text
      if (Array.isArray(headers)) {
        // fallthrough to tuple scan
      } else {
        return undefined
      }
    } catch {
      // 某些实现（如自定义 mock）的 get 只认小写；继续按对象 / 元组兜底扫描。
    }
  }

  if (Array.isArray(headers)) {
    for (const pair of headers as readonly (readonly [unknown, unknown])[]) {
      if (Array.isArray(pair) && typeof pair[0] === 'string' && headerNameOf(pair[0]) === target) {
        const text = asHeaderValue(pair[1])
        if (text !== undefined) return text
      }
    }
    return undefined
  }

  if (typeof headers === 'object') {
    for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
      if (headerNameOf(key) === target) return asHeaderValue(value)
    }
  }
  return undefined
}

export interface SentResponseSignContext {
  readonly requestNonce?: string
  /**
   * 期望的响应 kid（`e<epoch>`）：v2 来自 `X-Sign` 信封；v3（`sk1-`）由本次请求 `X-Timestamp`
   * 按服务端同一公式推导（`sign-v3.verifier.ts` 的 `signV2EpochForTimestamp`）。**不是** sk1 kid。
   */
  readonly requestKid?: string
  readonly requestSignV2: boolean
  /** 已发请求是 v3 会话 key 签名（`X-Sign: v3.sk1-…`）；响应仍 HMAC v2，但同样需验签。 */
  readonly requestSignV3?: boolean
  /** 本次已发请求的签名因子（决定响应验签密钥域：kResp / kRespDevice）。 */
  readonly requestSignFactor: ResponseSignFactor
  /** 已发请求带 `X-Response-Sign-Version: 3`（accept-v3）。 */
  readonly responseSignAcceptVersion?: '3'
}

export const RESPONSE_SIGN_REQUEST_VERSION_HEADER = 'x-sign-version'
export const RESPONSE_SIGN_ACCEPT_VERSION_HEADER = 'x-response-sign-version'
export const REQUEST_SIGN_HEADER = 'x-sign'
export const REQUEST_NONCE_HEADER = 'x-nonce'
export const REQUEST_TIMESTAMP_HEADER = 'x-timestamp'

/** 严格十进制请求时间戳（毫秒）：无符号 / 前导零 / 小数 / 空白 → null。 */
function parseRequestTimestamp(value: string | undefined): number | null {
  if (value === undefined || !/^(?:0|[1-9]\d*)$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

/**
 * 服务端响应签上下文 `kid = e<epoch>`、`epoch = floor(请求 X-Timestamp / 12h)`，与
 * `sign-v3.verifier.ts` 的 `signV2EpochForTimestamp` / `signV2KidForEpoch` 同一公式
 * （本文件边界只允许 sign-sdk 的 5 个纯原语，故不新增 import；`RESPONSE_SIGN_EPOCH_MS` 同值）。
 */
function responseKidForRequestTimestamp(timestamp: number): string | null {
  const epoch = Math.floor(timestamp / RESPONSE_SIGN_EPOCH_MS)
  return Number.isSafeInteger(epoch) && epoch >= 0 ? `e${epoch}` : null
}

/**
 * 从「实际发出的请求头」提取响应验签上下文：
 * - `requestSignV2` / `requestSignV3`：v2 / v3 `sk1-` 信封均属「已签名请求」（白名单缺头 fail-closed）；
 *   pre-auth `pk1-` / `v3-pre` 不要求响应签；
 * - `requestKid` / `requestNonce`：期望响应 kid `e<epoch>`（v2 取信封；v3 由 `X-Timestamp` 推导）/ 原始 nonce。
 */
export function readSentResponseSignContext(headers: unknown): SentResponseSignContext {
  const sign = readHeaderValue(headers, REQUEST_SIGN_HEADER)?.trim()
  const nonce = readHeaderValue(headers, REQUEST_NONCE_HEADER)
  const version = readHeaderValue(headers, RESPONSE_SIGN_REQUEST_VERSION_HEADER)?.trim()
  const authorization = readHeaderValue(headers, 'authorization')?.trim()
  const acceptVersion = readHeaderValue(headers, RESPONSE_SIGN_ACCEPT_VERSION_HEADER)?.trim()

  const v2Envelope = sign === undefined ? null : /^v2\.(e\d+)\.[0-9a-f]{64}$/.exec(sign)
  const requestSignV2 =
    v2Envelope !== null || (version === '2' && sign !== undefined && sign.startsWith('v2.'))
  const v3Envelope = sign === undefined ? null : SIGN_V3_ENVELOPE_PATTERN.exec(sign)
  const v3PreEnvelope = sign === undefined ? null : SIGN_V3_PREAUTH_ENVELOPE_PATTERN.exec(sign)
  const requestSignV3 = v3Envelope !== null

  let requestKid: string | undefined = v2Envelope === null ? undefined : (v2Envelope[1] as string)
  if (v3Envelope !== null || v3PreEnvelope !== null) {
    const timestamp = parseRequestTimestamp(readHeaderValue(headers, REQUEST_TIMESTAMP_HEADER))
    if (timestamp !== null) {
      requestKid = responseKidForRequestTimestamp(timestamp) ?? undefined
    }
  }

  let requestSignFactor: ResponseSignFactor = 'none'
  if (v3Envelope !== null) {
    requestSignFactor = 'session-key'
  } else if (v3PreEnvelope !== null) {
    requestSignFactor = 'single-factor'
  } else if (requestSignV2) {
    requestSignFactor =
      authorization !== undefined && authorization !== '' ? 'dual-factor' : 'single-factor'
  }

  return {
    ...(nonce === undefined || nonce === '' ? {} : { requestNonce: nonce }),
    ...(requestKid === undefined ? {} : { requestKid }),
    requestSignV2,
    ...(requestSignV3 ? { requestSignV3: true } : {}),
    requestSignFactor,
    ...(acceptVersion === '3' ? { responseSignAcceptVersion: '3' as const } : {}),
  }
}

/** axios transformResponse 捕获到的原始响应文本在 config 上的键（非枚举约定，不进日志）。 */
export const AXIOS_RAW_RESPONSE_BODY_KEY = '__walnutRawResponseBody'

function isAxiosRawBodyCapture(fn: unknown): boolean {
  return (
    typeof fn === 'function' &&
    (fn as unknown as { __walnutRawBodyCapture?: unknown }).__walnutRawBodyCapture === true
  )
}

/**
 * 给 axios 请求 config 装「原始响应文本捕获」：在 `transformResponse` 链最前面记录适配器返回的
 * **未解析字符串**（`this` = axios dispatch config），随后沿用既有 transform（JSON.parse 等）。
 * 必须挂在 request 拦截器里（config 已合并 defaults，`transformResponse` 是当次生效链）。
 * 幂等；重放 config 继承已包裹的链时不会重复添加。
 */
export function installAxiosRawBodyCapture<T extends { transformResponse?: unknown }>(
  config: T,
): T {
  const existing = config.transformResponse
  const list = Array.isArray(existing) ? existing : existing === undefined ? [] : [existing]
  if (list.some(isAxiosRawBodyCapture)) return config

  const capture = function captureRawResponseBody(this: unknown, data: unknown): unknown {
    try {
      if (typeof data === 'string' && this !== undefined && this !== null) {
        ;(this as Record<string, unknown>)[AXIOS_RAW_RESPONSE_BODY_KEY] = data
      }
    } catch {
      // 捕获失败不影响解析；需要验签时按 raw-body-missing fail-closed。
    }
    return data
  }
  ;(capture as unknown as { __walnutRawBodyCapture: boolean }).__walnutRawBodyCapture = true
  config.transformResponse = [capture, ...list]
  return config
}

/** 读取 axios response config 上捕获的原始响应文本。 */
export function readAxiosRawBody(config: unknown): string | undefined {
  if (config === null || config === undefined || typeof config !== 'object') return undefined
  const value = (config as Record<string, unknown>)[AXIOS_RAW_RESPONSE_BODY_KEY]
  return typeof value === 'string' ? value : undefined
}

export { ResponseHeaders }

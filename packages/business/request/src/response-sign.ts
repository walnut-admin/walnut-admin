/**
 * 高价值响应签名（`X-Response-Sign`）客户端校验（**v3-only**）：协议原文、kResp 派生、验签与端适配 helper。
 * 头 `v3.<e-kid>.<hmac>`；raw = `resp-v3` + METHOD + 归一化业务 path + request nonce + status + body hash；
 * kResp = HKDF-SHA256(SHA256(base64decode(sessionKey)), UTF8(aesKey), "walnut-reqsign-v2:resp:"+epoch)。
 * 客户端**始终**以 v3 校验（runtime 恒发 `X-Response-Sign-Version: 3` + nonce）；v2 信封 / v2 raw /
 * 版本协商 / off|prefer|required 模式全部删除（v2 头 → `malformed` fail-closed）。
 * 共享白名单 + v3 会话缺头 / 验签失败 → fail-closed；错误壳与设备层带头必验、缺头走原流程。
 * body hash 只用 transport 交出的**原始文本**；不重试 / 不 refresh / 不清态；失败 = 40099 `response-signature`。
 * LINK: apps/docs/src/zh-CN/content/shared/sign.md §1.3
 */
import type {
  ResponseSignCheck,
  ResponseSignFactor,
  ResponseSignOutcome,
  ResponseSignPort,
} from './types'
import { SIGN_V3_ENVELOPE_PATTERN, SIGN_V3_PREAUTH_ENVELOPE_PATTERN } from '@walnut/contract'
import {
  isResponseSignAnonymousRequired,
  isResponseSignRequired,
  isResponseSignSignFreeRequired,
  ResponseHeaders,
} from '@walnut/contract/response-sign'
import {
  buildResponseSignRawV3,
  deriveResponseSignDeviceKey,
  deriveResponseSignKey,
  isResponseSignHmacHex,
  parseResponseSignHeader,
  RESPONSE_SIGN_EPOCH_TOLERANCE,
  responseSignEpoch,
  responseSignHmacMatches,
  responseSignKidForTimestamp,
  sha256HexOfText,
} from '@walnut/sign-sdk/response'

/**
 * 响应签纯协议已收敛到 `@walnut/sign-sdk/response`（v3-only：kResp / kRespDevice 派生、resp-v3 raw、
 * envelope、epoch、nonce、HMAC 比对）；本文件保留 request 侧编排（白名单 / 失败原因 / 验签端口）并
 * 重导出这些纯函数给 runtime / 测试。**本文件是 request 内唯一允许 import `@walnut/sign-sdk` 的地方**
 * （仅 `/response` 子路径；不 import 根 / `/protocol`，也不直接 import `@walnut/crypto-sdk`）。
 */
export {
  buildResponseSignRawV3,
  deriveResponseSignDeviceKey,
  deriveResponseSignKey,
  generateResponseSignNonce,
  parseResponseSignHeader,
  RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX,
  RESPONSE_SIGN_EPOCH_MS,
  RESPONSE_SIGN_EPOCH_TOLERANCE,
  RESPONSE_SIGN_HKDF_INFO_PREFIX,
  RESPONSE_SIGN_V3_RAW_PREFIX,
  RESPONSE_SIGN_V3_VERSION,
  responseSignEpoch,
  responseSignEpochForKid,
  responseSignKidForTimestamp,
  sha256HexOfText,
  utf8ByteLength,
} from '@walnut/sign-sdk/response'
export type { ResponseSignEnvelope } from '@walnut/sign-sdk/response'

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
  /** 单测注入时钟；运行期 `Date.now`。 */
  now?: () => number
}

export interface ResponseSignVerifyResult extends ResponseSignOutcome {
  readonly reason?: ResponseSignFailureReason
}

export interface ResponseSignVerifyOptions {
  now?: () => number
  /** R4 设备响应签密钥材料（aesKey → kRespDevice）；缺省不可用。 */
  deviceKey?: string | null
}

/**
 * v3 响应验签候选密钥（kResp 与 kRespDevice 域分离）：session-key → kResp；single-factor → kRespDevice；
 * none（sign-free / 未签）→ 设备白名单优先 kRespDevice，否则 kResp。
 */
function resolveResponseSignV3Candidates(
  input: ResponseSignVerifyInput,
  credentials: ResponseSignCredentials | null,
  deviceKey: string | null | undefined,
  epoch: number,
): Uint8Array[] {
  const factor: ResponseSignFactor =
    input.requestSignFactor ?? (input.requestSignV3 === true ? 'session-key' : 'none')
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
  // sign-free（refresh / signout）：SignGuard 未运行、服务端无 kResp 上下文 → 总是 kRespDevice；
  // 客户端若带 X-Sign 照验（admin 的 refresh 仍会签；signout 端点策略 sign:'none'，不带签名）。
  if (signFreePath) {
    const device = deviceCandidate()
    if (device !== null) keys.push(device)
    return keys
  }
  // 匿名白名单：single-factor / none → kRespDevice；已登录会话（sk1）若带签则服务端用 kResp。
  if (anonymousPath) {
    if (factor === 'session-key') {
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
  if (factor === 'session-key') {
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
 * 纯函数验签（v3-only）：仅「v3 会话签名请求 + 共享白名单」缺头 fail-closed（`missing`），
 * 其余缺头返回 `failure:null`（可选设备层 / 错误壳走原流程）。header 存在则始终严格验 v3；
 * v2 头 / 非法信封 → `malformed`；`failure !== null` 必须 fail-closed。
 */
export function verifyResponseSignature(
  input: ResponseSignVerifyInput,
  credentials: ResponseSignCredentials | null,
  options: ResponseSignVerifyOptions = {},
): ResponseSignVerifyResult {
  const header = input.responseSignHeader
  if (header === undefined || header === null || header.trim() === '') {
    const sessionSigned = input.requestSignV3 === true || input.requestSignFactor === 'session-key'
    if (sessionSigned && isResponseSignRequired(input.method, input.path)) {
      return { verified: false, failure: 'missing', reason: 'missing' }
    }
    return { verified: false, failure: null }
  }

  const envelope = parseResponseSignHeader(header)
  if (envelope === null) return { verified: false, failure: 'malformed', reason: 'malformed' }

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

  if (!isResponseSignHmacHex(envelope.hmac)) {
    return { verified: false, failure: 'malformed', reason: 'malformed' }
  }

  const bodySha256Hex = sha256HexOfText(input.rawBody)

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
      if (responseSignHmacMatches(raw, key, envelope.hmac)) {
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
 * 没有模式参数：永远按 v3 校验；`failure !== null` 一律 fail-closed 40099。
 */
export function createResponseSignVerifier(options: ResponseSignVerifierOptions): ResponseSignPort {
  return {
    async check(input: ResponseSignCheck): Promise<ResponseSignOutcome> {
      try {
        const credentials = await options.getCredentials()
        // 设备 key provider 不可用（老测试 / 无 store 上下文）只影响设备绑定验签，
        // 不得让 kResp 路径变成 verifier-error；后续缺密钥会按 credentials-unavailable fail-closed。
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
   * 期望的响应 kid（`e<epoch>`）：由本次请求 `X-Timestamp` 按服务端同一公式推导
   * （`sign-v3.verifier.ts` 的 `signV2EpochForTimestamp`）。**不是** sk1 / pk1 kid。
   */
  readonly requestKid?: string
  /** 已发请求是 v3 会话 key 签名（`X-Sign: v3.sk1-…`）；共享白名单缺头 fail-closed。 */
  readonly requestSignV3: boolean
  /** 本次已发请求的签名因子（决定响应验签密钥域：kResp / kRespDevice / 无）。 */
  readonly requestSignFactor: ResponseSignFactor
}

export const RESPONSE_SIGN_REQUEST_VERSION_HEADER = 'x-sign-version'
export const REQUEST_SIGN_HEADER = 'x-sign'
export const REQUEST_NONCE_HEADER = 'x-nonce'
export const REQUEST_TIMESTAMP_HEADER = 'x-timestamp'

/** 严格十进制请求时间戳（毫秒）：无符号 / 前导零 / 小数 / 空白 → null。 */
function parseRequestTimestamp(value: string | undefined): number | null {
  if (value === undefined || !/^(?:0|[1-9]\d*)$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

/** 服务端响应签上下文 `kid = e<floor(请求 X-Timestamp / 12h)>`（公式在 sign-sdk/response 单一实现）。 */

/**
 * 从「实际发出的请求头」提取响应验签上下文（v3-only）：
 * `v3.<sk1-…>` → requestSignV3 + session-key；`v3.<pk1-…>` → single-factor；其它 → none。
 * `requestKid` 由 `X-Timestamp` 推 `e<epoch>`；`requestNonce` 取 `X-Nonce` 原值。
 */
export function readSentResponseSignContext(headers: unknown): SentResponseSignContext {
  const sign = readHeaderValue(headers, REQUEST_SIGN_HEADER)?.trim()
  const nonce = readHeaderValue(headers, REQUEST_NONCE_HEADER)
  const v3Envelope = sign === undefined ? null : SIGN_V3_ENVELOPE_PATTERN.exec(sign)
  const v3PreEnvelope = sign === undefined ? null : SIGN_V3_PREAUTH_ENVELOPE_PATTERN.exec(sign)
  const requestSignV3 = v3Envelope !== null

  let requestKid: string | undefined
  if (v3Envelope !== null || v3PreEnvelope !== null) {
    const timestamp = parseRequestTimestamp(readHeaderValue(headers, REQUEST_TIMESTAMP_HEADER))
    if (timestamp !== null) {
      requestKid = responseSignKidForTimestamp(timestamp) ?? undefined
    }
  }

  let requestSignFactor: ResponseSignFactor = 'none'
  if (v3Envelope !== null) {
    requestSignFactor = 'session-key'
  } else if (v3PreEnvelope !== null) {
    requestSignFactor = 'single-factor'
  }

  return {
    ...(nonce === undefined || nonce === '' ? {} : { requestNonce: nonce }),
    ...(requestKid === undefined ? {} : { requestKid }),
    requestSignV3,
    requestSignFactor,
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

/**
 * @description 签名原文构造（双端共用的参数化纯函数）。
 *
 * 拼接规则：`METHOD|PATH(含 query)|扁平化 body 排序串|timestamp=xxx|nonce=xxx|ua=xxx`
 * —— 与**服务端验证侧现行规则逐字节一致**（`apps/server/libs/guards/src/guards/sign.guard.ts`
 * 的旧 `buildSignRaw`），管理端生产侧按同一规则组装。
 *
 * 各 part 的口径：
 * - `method`：HTTP 方法，内部统一 `toUpperCase()`；
 */
import { objectToPaths } from './object-paths'

export interface SignRawParts {
  method: string
  /**
   * 已剥离 API 前缀、不含 query 的路径（含首 `/`）。调用方若拿到的 URL 自带
   *  `?query`（如 axios config.url 上直接写了 query），先用 `splitPathAndQuery` 拆开
   *  分别传入 `path` 与 `query`——否则会出现「path 含 ? 又拼 query」的双 ? 签名错位。
   */
  path: string
  /** 已序列化的查询串，不含前导 `?`；`undefined` 表示无 query */
  query?: string
  /** 请求体（对象/数组/原始值） */
  body?: unknown
  timestamp: number
  nonce: string
  ua: string
}

/**
 * 原生载体（miniapp / mobile-app）签名通道的固定 UA 段。
 * 为什么不用网络 UA：实际 UA 与端侧可读值不保证一致（调研篇 §4.4），放进 raw 会让双端
 * 算不出同一份原文；密钥本身已绑定用户/设备/会话，UA 不构成额外安全边界。
 * K7c 起 admin 与 app 会话共用同一通道（UA / 算法 / Redis 前缀不变）。
 */
export const MINIAPP_SIGN_UA = 'walnut-miniapp'

/**
 * @description 拆分 `url` 为 path + query 原文（不做解码/重新编码）。
 * 无 `?` 时 `query` 为 `undefined`；以 `?` 结尾时 `query` 为 `''`（保留尾随问号语义）。
 */
export function splitPathAndQuery(url: string): { path: string; query?: string } {
  const index = url.indexOf('?')

  if (index === -1) return { path: url }

  return { path: url.slice(0, index), query: url.slice(index + 1) }
}

/**
 * @description 剥离 `/{apiPrefix}/v{apiVersion}` 前缀（与 service 端旧实现同正则）。
 */
export function stripApiPrefix(
  path: string,
  apiPrefix: string,
  apiVersion: string | number,
): string {
  return path.replace(new RegExp(`^/${apiPrefix}/v${apiVersion}`), '') || '/'
}

/**
 * @description 构造签名原文（纯函数，双端逐字节同源）。
 */
export function buildSignRaw(parts: SignRawParts): string {
  const { method, path, query, body, timestamp, nonce, ua } = parts

  // 1. 扁平化 Request 体并排序
  const flattenObj = objectToPaths(body ?? {})
  const sortedParams = Object.keys(flattenObj)
    .sort()
    .map((k) => `${k}=${flattenObj[k]}`)
    .join('&')

  // 2. 规范化路由路径（query 原文直接拼接；空路径回落 `/`）
  const normalizedPath = path || '/'
  const routePath = query === undefined ? normalizedPath : `${normalizedPath}?${query}`

  // 3. 组装签名原文（多因子）
  return [
    method.toUpperCase(), // HTTP 方法
    routePath, // 路由路径（含 query）
    sortedParams, // 请求参数（排序）
    `timestamp=${timestamp}`, // 时间戳
    `nonce=${nonce}`, // 随机数
    `ua=${ua}`, // User-Agent
  ].join('|')
}

/* -------------------------------------------------------------------------- */
/* Sign v2：长度前缀 canonical + epoch/kid 协议常量。                           */
/* 纯函数、无加密依赖（SHA-256 / HKDF / HMAC 由客户端 SDK / 服务端各自提供，  */
/* 只共享「原文怎么拼、kid 怎么算」这一份真源，避免双端漂移）。                 */
/* LINK: apps/docs/src/zh-CN/content/plans/request-signing-hardening-plan.md    */
/* -------------------------------------------------------------------------- */

/** `X-Sign-Version` 的唯一合法值（v1 缺省不发送 / 旧端只发裸 hex）。 */
export const SIGN_V2_VERSION = '2'

/** epoch 时间片长度：12h（毫秒）。`kid = 'e' + floor(timestampMs / 12h)`。 */
export const SIGN_V2_EPOCH_MS = 12 * 60 * 60 * 1000

/** v2 时间窗：允许过去 120s、未来 60s（非对称，减少未来时间戳重放窗口）。 */
export const SIGN_V2_PAST_SKEW_MS = 120 * 1000
export const SIGN_V2_FUTURE_SKEW_MS = 60 * 1000

/**
 * v2 nonce 记录 TTL（秒）：pastSkew + futureSkew + 60s grace = 240s。
 * 必须 ≥ past + future，保证任何被接受签名的 nonce 活过整个时间窗。
 * 与 v1 的 660s（`SIGN_NONCE_TTL_SECONDS`）独立；v2 不继承 v1 TTL。
 */
export const SIGN_V2_NONCE_TTL_SECONDS = 4 * 60

/** v2 canonical 首行版本标记。 */
export const SIGN_V2_RAW_PREFIX = 'v2'

/** `X-Sign: v2.<kid>.<hmac>` 信封前缀。 */
export const SIGN_V2_ENVELOPE_PREFIX = 'v2.'

/** HKDF info 命名空间：`walnut-reqsign-v2:<purpose>:<epoch>`。 */
export const SIGN_V2_INFO_NAMESPACE = 'walnut-reqsign-v2'

/** `kid`：`e` + 十进制 epoch（无前导零）。 */
export const SIGN_V2_KID_PATTERN = /^e(0|[1-9]\d{0,14})$/
export const SIGN_V2_HMAC_PATTERN = /^[0-9a-f]{64}$/
export const SIGN_V2_BODY_SHA256_PATTERN = /^[0-9a-f]{64}$/

/** 用途分域（HKDF info 的最后一段；请求 / 匿名请求 / 响应 / ticket 互不可用）。 */
export type SignV2Purpose = 'request' | 'anonymous-request' | 'response' | 'ticket'

const SIGN_V2_PURPOSE_SEGMENT: Readonly<Record<SignV2Purpose, string>> = {
  request: 'req',
  'anonymous-request': 'anon:req',
  response: 'resp',
  ticket: 'ticket',
}

/**
 * HKDF info：`walnut-reqsign-v2:<purpose>:<epoch>`；request / anonymous-request /
 * response / ticket 四域互不可用。双因子 ikm = sha256(sessionKeyBytes)，匿名 ikm =
 * sha256(UTF8(aesKey))，salt 均为 UTF8(aesKey)。
 */
export function buildSignV2Info(purpose: SignV2Purpose, epoch: number): string {
  return `${SIGN_V2_INFO_NAMESPACE}:${SIGN_V2_PURPOSE_SEGMENT[purpose]}:${epoch}`
}

/** 按 UTF-8 编码计算字节长度（不依赖 TextEncoder；与服务端 Buffer.byteLength 对齐）。 */
export function utf8ByteLength(value: string): number {
  let bytes = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x80) {
      bytes += 1
    } else if (code < 0x800) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        index += 1
      } else {
        bytes += 3
      }
    } else {
      bytes += 3
    }
  }
  return bytes
}

/**
 * canonical v2 的 content-type 归一：小写媒体类型、去参数（`; charset=...` 等）、去首尾空白。
 * 无 body 时调用方传空串（不看 header）；有 body 时取实际发送的 Content-Type 头。
 */
export function normalizeSignV2ContentType(value: string | undefined | null): string {
  if (value === undefined || value === null) return ''
  const mediaType = value.split(';', 1)[0] ?? ''
  return mediaType.trim().toLowerCase()
}

export interface SignV2RawParts {
  method: string
  /** 已剥离 API 前缀的业务路径（无 query） */
  path: string
  /** 已序列化、与真实 wire 逐字节一致的 query 原文（无则空串） */
  query?: string
  /** 实际发送的 Content-Type（未归一；无 body 时忽略，统一写空串） */
  contentType?: string
  /** 实际发送的 body 原始字节 SHA-256（小写 hex；无 body = 空字节串的 hash） */
  bodySha256Hex: string
  /** epoch 毫秒时间戳（十进制字符串，与 X-Timestamp 一致） */
  timestamp: number
  /** 32 位 hex nonce（与 X-Nonce 一致） */
  nonce: string
  /** `e<epoch>`（与 X-Sign 信封中的 kid 一致） */
  kid: string
  /** `X-Sign-Ticket` 原值；无票空串 */
  ticketId?: string
  /**
   * 进入 canonical 的 UA：miniapp / mobile-app 固定 `MINIAPP_SIGN_UA`；
   * admin / desktop 用实际请求 UA（navigator.userAgent）。**v2 仍绑定 UA**（Round7 拍板）。
   */
  ua: string
}

/**
 * canonical v2 唯一实现（SDK 与 SignGuard 同源）：首行 `v2`，随后每字段一行 `<utf8长度>:<原文>`；
 * 顺序 METHOD, path, query, content-type, bodySha256Hex, timestamp, nonce, kid, ticketId, ua
 * （改序 = 协议不兼容）。无 query / 无 body / 无票 → 空串；body 只以实际 wire 字节 SHA-256 出现
 * （不再扁平化）。LINK: apps/docs/src/zh-CN/content/plans/request-signing-hardening-plan.md
 */
export function buildSignV2Raw(parts: SignV2RawParts): string {
  if (!SIGN_V2_BODY_SHA256_PATTERN.test(parts.bodySha256Hex)) {
    throw new RangeError('[sign-v2] bodySha256Hex must be a 64-char lowercase hex SHA-256')
  }

  const fields: readonly string[] = [
    parts.method.toUpperCase(),
    parts.path || '/',
    parts.query ?? '',
    normalizeSignV2ContentType(parts.contentType),
    parts.bodySha256Hex,
    String(parts.timestamp),
    parts.nonce,
    parts.kid,
    parts.ticketId ?? '',
    parts.ua,
  ]

  // 用数组 join + 运行期归约出的 LF（打包器会把换行转义 / String.fromCharCode 常量折叠
  // 展开成真实换行，破坏 sign-sdk IIFE 的单行产物约束）。
  const lf = [10].reduce((acc, code) => acc + String.fromCharCode(code), '')
  const lines: string[] = [SIGN_V2_RAW_PREFIX]
  for (const field of fields) {
    lines.push(`${utf8ByteLength(field)}:${field}`)
  }
  return lines.join(lf) + lf
}

/** 时间戳（ms）→ epoch（12h 时间片整数）。 */
export function signV2EpochForTimestamp(timestampMs: number): number {
  if (!Number.isFinite(timestampMs)) {
    throw new RangeError(`[sign-v2] invalid timestamp: ${timestampMs}`)
  }
  return Math.floor(timestampMs / SIGN_V2_EPOCH_MS)
}

/** epoch → kid（`e<epoch>`）。 */
export function signV2KidForEpoch(epoch: number): string {
  if (!Number.isSafeInteger(epoch) || epoch < 0) {
    throw new RangeError(`[sign-v2] invalid epoch: ${epoch}`)
  }
  return `e${epoch}`
}

/** kid → epoch；形态不合法返回 null（调用方按 40112 处理，不做宽松解析）。 */
export function signV2EpochForKid(kid: string): number | null {
  if (!SIGN_V2_KID_PATTERN.test(kid)) return null
  const epoch = Number(kid.slice(1))
  return Number.isSafeInteger(epoch) ? epoch : null
}

/**
 * 服务端可接受的 kid/epoch 集合：current + previous，以及已通过时间窗的 timestamp epoch
 * （服务器时钟在 12h 边界前 60s、客户端时间戳进入下一 epoch 时允许该相邻 epoch）。
 * timestamp 已受窗口约束 → 最多相邻 2–3 个 epoch；更早 / 更晚 kid 一律拒绝。
 */
export function signV2EpochsForVerification(nowMs: number, timestampMs: number): number[] {
  const current = signV2EpochForTimestamp(nowMs)
  const allowed = new Set<number>([current - 1, current, signV2EpochForTimestamp(timestampMs)])
  return [...allowed].filter((epoch) => epoch >= 0).sort((left, right) => left - right)
}

/** 解析 `X-Sign: v2.<kid>.<hmac>`；形态不符返回 null（v1 裸 hex / `v1.` 旧信封都不匹配）。 */
export interface ParsedSignV2Envelope {
  kid: string
  epoch: number
  hmac: string
}

export function parseSignV2Envelope(value: string): ParsedSignV2Envelope | null {
  if (typeof value !== 'string' || !value.startsWith(SIGN_V2_ENVELOPE_PREFIX)) return null
  const rest = value.slice(SIGN_V2_ENVELOPE_PREFIX.length)
  const separator = rest.indexOf('.')
  if (separator <= 0) return null
  const kid = rest.slice(0, separator)
  const hmac = rest.slice(separator + 1)
  if (!SIGN_V2_KID_PATTERN.test(kid) || !SIGN_V2_HMAC_PATTERN.test(hmac)) return null
  const epoch = signV2EpochForKid(kid)
  if (epoch === null) return null
  return { kid, epoch, hmac }
}

/** 组装 `X-Sign` / `X-Response-Sign` 的 v2 信封。 */
export function formatSignV2Envelope(kid: string, hmac: string): string {
  if (!SIGN_V2_KID_PATTERN.test(kid)) throw new RangeError(`[sign-v2] invalid kid: ${kid}`)
  if (!SIGN_V2_HMAC_PATTERN.test(hmac)) {
    throw new RangeError('[sign-v2] hmac must be a 64-char lowercase hex string')
  }
  return `${SIGN_V2_ENVELOPE_PREFIX}${kid}.${hmac}`
}

/** 请求层把 body 归一成「实际 wire 文本」的结果（不依赖加密库；SHA-256 由 SDK / server 各自算）。 */
export interface SignV2WireBody {
  /** 实际发送的 UTF-8 文本；`null` = 无 body（对空字节串取 hash，content-type 空串） */
  text: string | null
  /** 归一后的媒体类型：有 JSON body = `application/json`；无 body = 空串 */
  contentType: string
}

export type SignV2WireBodyResolution =
  | { ok: true; body: SignV2WireBody }
  | { ok: false; reason: string }

function isUnsupportedSignV2Body(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) return false
  if (ArrayBuffer.isView(body)) return true
  const tag = Object.prototype.toString.call(body)
  return (
    tag === '[object ArrayBuffer]' ||
    tag === '[object SharedArrayBuffer]' ||
    tag === '[object FormData]' ||
    tag === '[object URLSearchParams]' ||
    tag === '[object Blob]' ||
    tag === '[object File]' ||
    tag === '[object ReadableStream]' ||
    tag === '[object WritableStream]' ||
    tag === '[object TransformStream]'
  )
}

/**
 * v2 请求体口径（请求层 + signer 共用，保证「签的字节 = 线上发的字节」）：无 body → `text: null`；
 * JSON 值 → `JSON.stringify(body)` 一次（undefined 丢弃 / NaN→null / Date→ISO，不二次 stringify）；
 * JSON 文本字符串按原样字节；FormData / URLSearchParams / Blob / 二进制 / 非 application/json → 明确拒绝。
 */
export function resolveSignV2WireBody(
  body: unknown,
  headerContentType?: string | null,
): SignV2WireBodyResolution {
  const declaredType = normalizeSignV2ContentType(headerContentType)

  if (body === undefined || body === null || body === '') {
    return { ok: true, body: { text: null, contentType: '' } }
  }

  if (typeof body === 'string') {
    if (declaredType !== '' && declaredType !== 'application/json') {
      return {
        ok: false,
        reason: `request signing v2 only supports application/json bodies (got ${declaredType})`,
      }
    }
    try {
      JSON.parse(body)
    } catch {
      return {
        ok: false,
        reason: 'string body must be valid JSON text when signing with request signing v2',
      }
    }
    return { ok: true, body: { text: body, contentType: 'application/json' } }
  }

  if (isUnsupportedSignV2Body(body)) {
    return {
      ok: false,
      reason:
        'FormData / URLSearchParams / binary bodies are not supported by request signing v2 (JSON or empty body only)',
    }
  }

  if (declaredType !== '' && declaredType !== 'application/json') {
    return {
      ok: false,
      reason: `request signing v2 only supports application/json bodies (got ${declaredType})`,
    }
  }

  let text: string | undefined
  try {
    text = JSON.stringify(body)
  } catch {
    return { ok: false, reason: 'request body is not JSON-serializable for request signing v2' }
  }
  if (text === undefined) {
    return { ok: false, reason: 'request body is not JSON-serializable for request signing v2' }
  }

  return { ok: true, body: { text, contentType: 'application/json' } }
}

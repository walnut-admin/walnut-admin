/**
 * 响应签名（`X-Response-Sign`）共享契约：响应头名 + `resp-v3` raw 构造。
 *
 * 协议（v3 唯一）：`v3.<e-epoch>.<hmac>`，raw = `resp-v3` + METHOD + 归一化业务 path + request nonce +
 * status + bodySha256Hex；`kResp` / `kRespDevice` 只按 epoch 派生（`reqsign-v2` 是域名字，不是响应签版本）。
 * 是否签发由服务端按请求是否具备会话/设备响应材料决定，不再维护业务路径白名单或运行期路径策略。
 * 客户端仅在有签名计划时校验；raw 仍绑定 path，但不据 path 决定是否强制。
 * LINK: apps/docs/src/zh-CN/content/shared/sign.md §1.3
 */

export const ResponseHeaders = {
  RESPONSE_SIGN: 'X-Response-Sign',
} as const

/** 响应密钥 HKDF info 前缀：`walnut-reqsign-v2:resp:<epoch>`（域名字，非响应签版本）。 */
export const RESPONSE_SIGN_HKDF_INFO_PREFIX = 'walnut-reqsign-v2:resp:'

/**
 * 响应签名协议第 3 版（`resp-v3`）：新信封 `v3.<e-epoch>.<hmac>`，raw 额外绑定
 * METHOD + 归一化业务路径（不绑 query）。**唯一响应签协议**（v2 已删除）。
 */
export const RESPONSE_SIGN_V3_VERSION = 'v3'
export const RESPONSE_SIGN_V3_RAW_PREFIX = 'resp-v3'
/** 请求头 `X-Response-Sign-Version` 的协商值。 */
export const RESPONSE_SIGN_ACCEPT_HEADER_VERSION = '3'

/**
 * 设备绑定响应签（匿名 single-factor / sign-free）的 kRespDevice HKDF info 前缀：
 * `walnut-reqsign-v2:anon:resp:<epoch>`（与 anon kReq `walnut-reqsign-v2:anon:req:` 镜像）。
 */
export const RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX = 'walnut-reqsign-v2:anon:resp:'

/**
 * 归一化业务路径：去 query、去尾斜杠（根路径保留 `/`）、转小写。
 * Express 路由默认大小写不敏感、忽略尾斜杠；响应签 raw 与服务端发送计划使用同一归一化口径，
 * 避免同一 handler 的大小写/尾斜杠变体产生不同签名原文。
 */
export function normalizeResponseSignPath(path: string): string {
  const noQuery = path.split('?')[0] ?? ''
  const trimmed = noQuery.replace(/\/+$/, '')
  return (trimmed === '' ? '/' : trimmed).toLowerCase()
}

/** HTTP 方法归一：大写；缺省 / 空串按 GET（与响应签发送口径一致）。 */
export function normalizeResponseSignMethod(method: string | undefined): string {
  const normalized = (method ?? 'GET').trim().toUpperCase()
  return normalized === '' ? 'GET' : normalized
}

export interface ResponseSignRawV3Input {
  /** HTTP 方法（大小写不敏感；raw 内大写）。 */
  method: string | undefined
  /** 业务路径（剥 `/w/v1` 前缀、可带 query / 大小写混用；raw 内 `normalizeResponseSignPath`）。 */
  path: string
  /** 本次请求 `X-Nonce` 原值。 */
  requestNonce: string
  /** 发送点 HTTP status。 */
  status: number | string
  /** 最终 wire 文本的 SHA-256 小写 hex（与 v2 同口径）。 */
  bodySha256Hex: string
}

/**
 * UTF-8 字节长度（不依赖 TextEncoder；小程序 / 老 WebView 也可用）。
 * 代理对按 4 字节计；孤立代理项按 UTF-8 替换字符 U+FFFD 的 3 字节计。
 */
function utf8ByteLengthOf(value: string): number {
  let length = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x80) {
      length += 1
    } else if (code < 0x800) {
      length += 2
    } else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      index + 1 < value.length &&
      value.charCodeAt(index + 1) >= 0xdc00 &&
      value.charCodeAt(index + 1) <= 0xdfff
    ) {
      length += 4
      index += 1
    } else {
      length += 3
    }
  }
  return length
}

/**
 * 响应签 v3 原文（服务端 / 客户端共用，逐字节一致）：`resp-v3` + 长度前缀
 * METHOD / 归一化 path / nonce / status / bodyHash + 尾随换行；不绑 query。
 * LINK: apps/docs/src/zh-CN/content/shared/sign.md §10
 */
export function buildResponseSignRawV3(input: ResponseSignRawV3Input): string {
  const method = normalizeResponseSignMethod(input.method)
  const path = normalizeResponseSignPath(input.path)
  const nonce = String(input.requestNonce)
  const status = String(input.status)
  const bodyHash = String(input.bodySha256Hex)
  const len = utf8ByteLengthOf
  return (
    `${RESPONSE_SIGN_V3_RAW_PREFIX}\n` +
    `${len(method)}:${method}\n` +
    `${len(path)}:${path}\n` +
    `${len(nonce)}:${nonce}\n` +
    `${len(status)}:${status}\n` +
    `${len(bodyHash)}:${bodyHash}\n`
  )
}

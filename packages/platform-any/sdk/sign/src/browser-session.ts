/**
 * 浏览器 / WebView 会话签名（admin 现行「AES key + sessionKey + HKDF」形态）。
 * raw = METHOD|path?query|扁平 body|timestamp|nonce|ua；未登录 HMAC(raw, aesKey)；
 * 已登录 HMAC(raw, HKDF(SHA256(sessionKey), aesKey, info))；头 X-Sign / X-Nonce / X-Timestamp。
 * 密钥 / 会话来源与重取（40112 / 40113、getSignAesKey 单飞）归宿主；请求加密 / RSA / cookie / 拦截器不在本包。
 * 兼容点：缺省 hkdfInfo = walnut-admin-api-sign-v1；sessionKey 非空即双因子；无 aesKey 的空 X-Sign 降级留宿主。
 * LINK: apps/docs/src/zh-CN/content/shared/sign-sdk.md
 */
import type { SignableRequest, SignedRequest, Signer } from './types'
import { RequestHeaders } from '@walnut/contract/http'
import { signHmacSha256Hex } from './hmac-sha256'
import { DEFAULT_BROWSER_SIGN_HKDF_INFO, deriveAdminSignKey } from './kdf'
import { generateNonce } from './nonce'
import { buildRequestRaw } from './request-signer'

export {
  buildBrowserSignHeadersV2,
  createBrowserSessionSignerV2,
  deriveSignV2AnonymousRequestKey,
  deriveSignV2RequestKey,
  deriveSignV2ResponseKey,
  prepareSignV2Request,
  readSignV2Header,
  resolveSignV2Key,
  signBrowserSessionV2,
} from './sign-v2'

/** admin 现行单 / 双因子的算法顺序。 */
export type BrowserSignFactor = 'single-factor' | 'dual-factor'

/** 浏览器签名所需的密钥材料（由宿主注入；SDK 不持久化、不缓存）。 */
export interface BrowserSignCredentials {
  /** 设备握手得到的 AES key；单因子的 HMAC key，双因子时作为 HKDF salt。 */
  aesKey: string
  /** 已登录会话密钥（Base64）；空 / 缺省表示未登录 → 单因子。 */
  sessionKey?: string
  /** 服务端下发的 HKDF info；缺省 `DEFAULT_BROWSER_SIGN_HKDF_INFO`。 */
  hkdfInfo?: string
}

/** admin 风格的三个签名头（不含 `X-Sign-Mode` / `X-Sign-Key-Id`）。 */
export interface BrowserSignHeaders {
  'X-Sign': string
  'X-Nonce': string
  'X-Timestamp': string
}

export interface BrowserSignResult extends SignedRequest {
  factor: BrowserSignFactor
  headers: BrowserSignHeaders
}

export interface BrowserSignOptions {
  /** 进入 raw 的 UA：浏览器用实际 `navigator.userAgent`（与 admin 现状一致）。 */
  ua: string
  /** 单测注入固定值；运行期省略 = `Date.now()`。 */
  timestamp?: number
  /** 单测注入固定值；运行期省略 = `generateNonce()`（16 字节随机）。 */
  nonce?: string
  /** 算法端口；缺省 = HMAC-SHA256 hex（WebCrypto 优先，纯 JS 回退）。 */
  signer?: Signer<string | Uint8Array>
}

export interface BrowserSessionSignerOptions<
  TCredentials extends BrowserSignCredentials = BrowserSignCredentials,
> {
  /** 密钥端口：按请求解析当前 AES / session / hkdfInfo；SDK 不缓存、不打印。 */
  keyProvider: (request: SignableRequest) => TCredentials | Promise<TCredentials>
  /** 进入 raw 的 UA；函数形式可每请求读取 `navigator.userAgent`。 */
  ua: string | ((request: SignableRequest) => string)
  now?: () => number
  nonce?: () => string
  signer?: Signer<string | Uint8Array>
  /** 密钥派生端口；缺省 `deriveAdminSignKey`（与服务端 `deriveApiSignKey` 对齐）。 */
  deriveKey?: (credentials: TCredentials) => string | Uint8Array | Promise<string | Uint8Array>
}

export interface BrowserSessionSigner {
  sign: (request: SignableRequest) => Promise<BrowserSignHeaders>
  signDetailed: (request: SignableRequest) => Promise<BrowserSignResult>
}

function toBrowserHeaders(timestamp: number, nonce: string, signature: string): BrowserSignHeaders {
  return {
    [RequestHeaders.SIGN]: signature,
    [RequestHeaders.NONCE]: nonce,
    [RequestHeaders.TIMESTAMP]: String(timestamp),
  }
}

/**
 * 解析本次签名的 HMAC key：`sessionKey` 非空 → HKDF 派生 key（双因子）；否则直接用 `aesKey`。
 * 导出便于宿主 / 测试核对因子选择，不暴露到 headers。
 */
export function resolveBrowserSignKey(credentials: BrowserSignCredentials): {
  factor: BrowserSignFactor
  key: string | Uint8Array
} {
  if (credentials.sessionKey !== undefined && credentials.sessionKey !== '') {
    return {
      factor: 'dual-factor',
      key: deriveAdminSignKey(
        credentials.sessionKey,
        credentials.aesKey,
        credentials.hkdfInfo ?? DEFAULT_BROWSER_SIGN_HKDF_INFO,
      ),
    }
  }

  return { factor: 'single-factor', key: credentials.aesKey }
}

/**
 * 用显式密钥材料签一笔浏览器请求：返回签名、因子与 headers。
 * 调用方负责在 `aesKey` 缺失时决定是否跳过发送（admin 现状：`X-Sign` 为空串）。
 */
export async function signBrowserSession(
  request: SignableRequest,
  credentials: BrowserSignCredentials,
  options: BrowserSignOptions,
): Promise<BrowserSignResult> {
  const timestamp = options.timestamp ?? Date.now()
  const nonce = options.nonce ?? generateNonce()
  const raw = buildRequestRaw(request, { timestamp, nonce }, options.ua)
  const { factor, key } = resolveBrowserSignKey(credentials)
  const signer = options.signer ?? signHmacSha256Hex
  const signature = await signer(raw, key)

  return {
    raw,
    signature,
    timestamp,
    nonce,
    factor,
    headers: toBrowserHeaders(timestamp, nonce, signature),
  }
}

/** `signBrowserSession` 的 headers-only 版本。 */
export async function buildBrowserSignHeaders(
  request: SignableRequest,
  credentials: BrowserSignCredentials,
  options: BrowserSignOptions,
): Promise<BrowserSignHeaders> {
  return (await signBrowserSession(request, credentials, options)).headers
}

/**
 * 端口版浏览器签名器：`keyProvider` 每请求注入当前 AES / session / hkdfInfo；
 * `signer` 可替换算法，`deriveKey` 可替换双因子派生（默认内置 HKDF-SHA256）。
 */
export function createBrowserSessionSigner<
  TCredentials extends BrowserSignCredentials = BrowserSignCredentials,
>(options: BrowserSessionSignerOptions<TCredentials>): BrowserSessionSigner {
  const now = options.now ?? Date.now
  const nonceFor = options.nonce ?? generateNonce
  const signer = options.signer ?? signHmacSha256Hex
  const deriveKey =
    options.deriveKey ?? ((credentials: TCredentials) => resolveBrowserSignKey(credentials).key)

  const signDetailed = async (request: SignableRequest): Promise<BrowserSignResult> => {
    const timestamp = now()
    const nonce = nonceFor()
    const ua = typeof options.ua === 'function' ? options.ua(request) : options.ua
    const raw = buildRequestRaw(request, { timestamp, nonce }, ua)
    const credentials = await options.keyProvider(request)
    const dual = credentials.sessionKey !== undefined && credentials.sessionKey !== ''
    const key = await deriveKey(credentials)
    const signature = await signer(raw, key)

    return {
      raw,
      signature,
      timestamp,
      nonce,
      factor: dual ? 'dual-factor' : 'single-factor',
      headers: toBrowserHeaders(timestamp, nonce, signature),
    }
  }

  return {
    signDetailed,
    sign: async (request: SignableRequest) => (await signDetailed(request)).headers,
  }
}

/* -------------------------------------------------------------------------- */
/* Sign v2：同一 `./browser` 子路径也导出 v2 入口（v1 入口原样保留）。          */
/* -------------------------------------------------------------------------- */

export type {
  BrowserSessionSignerV2,
  BrowserSessionSignerV2Options,
  BrowserSignV2Credentials,
  BrowserSignV2Headers,
  BrowserSignV2Options,
  BrowserSignV2Result,
  PreparedSignV2Request,
  SignableRequestV2,
  SignV2Factor,
  SignV2RequestContext,
} from './sign-v2'
export type { SignableRequest } from './types'

import type {
  SignableRequest,
  SignatureContext,
  SignedRequest,
  Signer,
  SignKeyProvider,
} from './types'
/**
 * 通用请求签名编排：`keyProvider`（密钥端口）+ `signer`（算法端口）+ raw 构造 + 时钟/nonce。
 *
 * 这是 SDK 的「可插拔」核心：
 * - native 会话签名 = 本文件 + `native-session.ts` 的协议头映射；
 * - admin 浏览器签名 = 本文件 + `browser-session.ts` 的 AES/HKDF key 解析与头映射；
 * - 后续日志 / 风控签名：只替换 keyProvider / signer / buildRaw，复用规范化与时钟口径。
 *
 * 明确不做：不读 store / storage / 网络，不缓存密钥，不打印 raw / key / signature。
 */
import { signHmacSha256Hex } from './hmac-sha256'
import { generateSignNonce } from './nonce'
import { buildSignRaw, normalizeRequestTarget, normalizeSignBody } from './sign-raw'

/**
 * 按 SDK 统一口径构造签名原文：path/query 归一 + body 归一 + 复用 `@walnut/utils/sign-raw`。
 */
export function buildRequestRaw(
  request: SignableRequest,
  context: SignatureContext,
  ua: string,
): string {
  const target = normalizeRequestTarget(request)

  return buildSignRaw({
    method: request.method,
    path: target.path,
    ...(target.query === undefined ? {} : { query: target.query }),
    body: normalizeSignBody(request.body),
    timestamp: context.timestamp,
    nonce: context.nonce,
    ua,
  })
}

export interface RequestSignerOptions<TKey = string> {
  /** 密钥端口：每次签名按请求解析；SDK 不缓存、不打印。 */
  keyProvider: SignKeyProvider<TKey>
  /** 算法端口；缺省 = HMAC-SHA256 hex（WebCrypto 优先，纯 JS 回退）。 */
  signer?: Signer<TKey>
  /**
   * 进入 raw 的 UA 段：native / miniapp 用固定 `MINIAPP_SIGN_UA`（不是网络 UA）；
   * admin 浏览器流程用实际 `navigator.userAgent`。两种口径都必须是**确定**的。
   */
  ua: string | ((request: SignableRequest) => string)
  /** 时钟端口；缺省 `Date.now`。 */
  now?: () => number
  /** nonce 端口；缺省 `generateSignNonce`（native 口径）。admin 需要传 `generateNonce`。 */
  nonce?: (timestamp: number) => string
  /** 自定义 raw 构造；缺省 `buildRequestRaw`（与 SignGuard 同口径）。 */
  buildRaw?: (request: SignableRequest, context: SignatureContext, ua: string) => string
}

/**
 * 创建请求签名器：返回一个 `sign(request) => Promise<SignedRequest>`。
 * 每次调用都会重新解析 UA / 时间戳 / nonce / 密钥（40112 重签换 key 时无需重建 signer）。
 */
export function createRequestSigner<TKey = string>(
  options: RequestSignerOptions<TKey>,
): (request: SignableRequest) => Promise<SignedRequest> {
  const now = options.now ?? Date.now
  const nonceFor = options.nonce ?? generateSignNonce
  const buildRaw = options.buildRaw ?? buildRequestRaw
  const signer = options.signer ?? (signHmacSha256Hex as unknown as Signer<TKey>)

  return async (request: SignableRequest): Promise<SignedRequest> => {
    const timestamp = now()
    const context: SignatureContext = { timestamp, nonce: nonceFor(timestamp) }
    const ua = typeof options.ua === 'function' ? options.ua(request) : options.ua
    const raw = buildRaw(request, context, ua)
    const key = await options.keyProvider(request, context)
    const signature = await signer(raw, key)

    return { timestamp, nonce: context.nonce, raw, signature }
  }
}

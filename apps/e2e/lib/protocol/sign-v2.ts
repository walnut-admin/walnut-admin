/**
 * E2E 协议客户端 **Sign v2 请求头装配**（`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`）：
 * canonical 用 `@walnut/utils/sign-raw#buildSignV2Raw`（与服务端 SignGuard 同源，长度前缀 +
 * 实际 wire 字节的 SHA-256；content-type / query / `X-Sign-Ticket` / UA 都入 canonical）。
 * 调用方必须把传入的 `wireBody` 原样作为 fetch body 发出（不能二次 `JSON.stringify`），`ua`
 * 也必须与真实请求头 `user-agent` 逐字一致；派生与 HMAC 见 `./sign.ts`，单测见 `sign-v2.test.ts`。
 */
import { createHash } from 'node:crypto'
import {
  buildSignV2Raw,
  formatSignV2Envelope,
  signV2EpochForTimestamp,
  signV2KidForEpoch,
  splitPathAndQuery,
} from './sign-raw.ts'
import {
  computeSignV2Sign,
  deriveSignV2AnonymousRequestKey,
  deriveSignV2RequestKey,
} from './sign.ts'

export interface SignV2RequestHeaderInput {
  method: string
  /**
   * 已剥掉 `/{prefix}/v{version}` 前缀的业务路由（可含 query 原文）；与 fetch URL 去掉 apiBase
   * 后逐字节一致。
   */
  routePath: string
  /** 实际发送的 wire body 文本（`null` = 无 body）；必须与 fetch 的 body 逐字节一致。 */
  wireBody: string | null
  timestamp: number
  nonce: string
  /** 进入 canonical 的 UA：必须与真实请求头 `user-agent` 逐字一致（`SIGN_USER_AGENT`）。 */
  ua: string
  /** 设备握手得到的 AES key（双因子时是 HKDF salt；匿名单因子时是 ikm 源 / salt）。 */
  aesKey: string
  /** 已登录 sessionKey（base64）；null / 缺省 = 未登录单因子匿名 v2。 */
  sessionKey?: string | null
  /** `X-Sign-Ticket` 原值（一次性 step-up ticket；有则进 canonical `ticketId`）。 */
  ticketId?: string
}

export interface SignV2ProtocolHeaders {
  'X-Sign-Version': '2'
  'X-Sign': string
  'X-Timestamp': string
  'X-Nonce': string
}

export interface SignV2ProtocolSigning {
  headers: SignV2ProtocolHeaders
  /** 实际参与 HMAC 的 canonical v2 原文（断言 / 排障用，不入日志） */
  raw: string
  kid: string
  epoch: number
  bodySha256Hex: string
  factor: 'dual-factor' | 'single-factor'
}

/**
 * 按实际 wire 构造 Sign v2 请求头；`timestamp` / `nonce` 由调用方每次请求现取，
 * `kid` = `e<floor(timestamp/12h)>`（`signV2EpochForTimestamp` / `signV2KidForEpoch` 与
 * `@walnut/utils/sign-raw` 同源）。
 */
export function buildSignV2RequestHeaders(input: SignV2RequestHeaderInput): SignV2ProtocolSigning {
  const { path, query } = splitPathAndQuery(input.routePath)
  const epoch = signV2EpochForTimestamp(input.timestamp)
  const kid = signV2KidForEpoch(epoch)
  const sessionKey = input.sessionKey ?? ''
  const ticketId = input.ticketId ?? ''
  const bodySha256Hex = createHash('sha256')
    .update(input.wireBody ?? '', 'utf8')
    .digest('hex')

  const raw = buildSignV2Raw({
    method: input.method,
    path: path === '' ? '/' : path,
    ...(query === undefined ? {} : { query }),
    ...(input.wireBody === null ? {} : { contentType: 'application/json' }),
    bodySha256Hex,
    timestamp: input.timestamp,
    nonce: input.nonce,
    kid,
    ...(ticketId === '' ? {} : { ticketId }),
    ua: input.ua,
  })

  const factor = sessionKey === '' ? 'single-factor' : 'dual-factor'
  const key =
    factor === 'dual-factor'
      ? deriveSignV2RequestKey(sessionKey, input.aesKey, epoch)
      : deriveSignV2AnonymousRequestKey(input.aesKey, epoch)
  const signature = computeSignV2Sign(raw, key)

  return {
    headers: {
      'X-Sign-Version': '2',
      'X-Sign': formatSignV2Envelope(kid, signature),
      'X-Timestamp': String(input.timestamp),
      'X-Nonce': input.nonce,
    },
    raw,
    kid,
    epoch,
    bodySha256Hex,
    factor,
  }
}

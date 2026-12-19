import type {
  BrowserSignCredentials,
  BrowserSignHeaders,
  SignableRequest,
} from '@walnut/sign-sdk/browser'
import type { AxiosRequestConfig } from 'axios'
import { signBrowserSession } from '@walnut/sign-sdk/browser'
import { generateNonce } from '@walnut/sign-sdk/nonce'
import { isUndefined, omitBy } from 'lodash-es'
import { AxiosQsParamsSerializer } from '../params'

/**
 * admin 浏览器签名的唯一入口：raw / HKDF / HMAC / 三头全部来自 `@walnut/sign-sdk/browser`
 * 的 `signBrowserSession`，admin 只负责把 axios config 适配成 `SignableRequest`、提供凭据与
 * 「无 aesKey → 空 X-Sign」宿主守卫（SDK 不替宿主决定是否发请求）。
 *
 * 适配口径：`params` 用与真实 wire 同一份 `AxiosQsParamsSerializer` 序列化后作为显式 query；
 * url 自带 query 与尾随 `?` 由 SDK `normalizeRequestTarget` 按 `&` 合并（与 axios `buildURL`
 * 的追加规则一致）；body 原样交给 SDK `normalizeSignBody`（按 wire JSON 归一后再签）。
 */
export type AdminBrowserSignConfig = Pick<AxiosRequestConfig, 'method' | 'url' | 'params' | 'data'>

/** 由 store 提供的浏览器签名材料（`aesKey` 为空 = 未握手，保持旧 wire：空 `X-Sign`）。 */
export interface AdminBrowserSignCredentials {
  aesKey: string
  sessionKey?: string
  hkdfInfo?: string
}

export interface AdminBrowserSignOptions {
  /** 进入 raw 的 UA：浏览器用实际 `navigator.userAgent`。 */
  ua: string
  /** 单测注入；运行期省略 = `Date.now()`。 */
  timestamp?: number
  /** 单测注入；运行期省略 = SDK `generateNonce()`。 */
  nonce?: string
}

export interface AdminBrowserSignResult {
  timestamp: number
  nonce: string
  signature: string
  raw?: string
  factor?: 'single-factor' | 'dual-factor'
  headers: BrowserSignHeaders
}

function toBrowserHeaders(timestamp: number, nonce: string, signature: string): BrowserSignHeaders {
  return {
    'X-Sign': signature,
    'X-Nonce': nonce,
    'X-Timestamp': String(timestamp),
  }
}

/**
 * axios config → SDK SignableRequest：`params` 经 `AxiosQsParamsSerializer`（与 axios 实例
 * 的 `paramsSerializer.serialize` 同一实现）→ 显式 `query`；`url` 原样作 `path`（自带 query /
 * 尾随 `?` 由 SDK 拆并）；`data` 原样交给 SDK 按 wire JSON 归一。
 */
export function toAdminSignableRequest(config: AdminBrowserSignConfig): SignableRequest {
  const cleanParams = omitBy((config.params ?? {}) as Record<string, unknown>, (value) =>
    isUndefined(value),
  )
  const paramsStr = Object.keys(cleanParams).length ? AxiosQsParamsSerializer(cleanParams) : ''

  return {
    method: config.method ?? 'get',
    path: config.url ?? '',
    ...(paramsStr === '' ? {} : { query: paramsStr }),
    ...(config.data === undefined ? {} : { body: config.data }),
  }
}

/** 把 store 的三个材料字段转成 SDK 的 BrowserSignCredentials（空 sessionKey / hkdfInfo 不传）。 */
function toBrowserSignCredentials(
  credentials: AdminBrowserSignCredentials,
): BrowserSignCredentials {
  return {
    aesKey: credentials.aesKey,
    ...(credentials.sessionKey ? { sessionKey: credentials.sessionKey } : {}),
    ...(credentials.hkdfInfo ? { hkdfInfo: credentials.hkdfInfo } : {}),
  }
}

/**
 * 用给定凭据签一笔 admin 浏览器请求。
 * - `aesKey` 为空：不调 SDK、不产 HMAC，返回空 `X-Sign` + 新 timestamp/nonce（保持旧 wire 与降级守卫）；
 * - 否则：`signBrowserSession`（单因子 HMAC(aesKey) / 双因子 HKDF+HMAC）→ 三头 + 签名明细。
 */
export async function signAdminBrowserRequest(
  config: AdminBrowserSignConfig,
  credentials: AdminBrowserSignCredentials,
  options: AdminBrowserSignOptions,
): Promise<AdminBrowserSignResult> {
  const timestamp = options.timestamp ?? Date.now()
  const nonce = options.nonce ?? generateNonce()

  if (credentials.aesKey === '') {
    return {
      timestamp,
      nonce,
      signature: '',
      headers: toBrowserHeaders(timestamp, nonce, ''),
    }
  }

  const result = await signBrowserSession(
    toAdminSignableRequest(config),
    toBrowserSignCredentials(credentials),
    { ua: options.ua, timestamp, nonce },
  )

  return {
    timestamp: result.timestamp,
    nonce: result.nonce,
    signature: result.signature,
    raw: result.raw,
    factor: result.factor,
    headers: result.headers,
  }
}

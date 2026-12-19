import type {
  BrowserSignHeaders,
  SignableRequest,
  SignableRequestV2,
} from '@walnut/sign-sdk/browser'
import type { AxiosRequestConfig } from 'axios'
import { signBrowserSessionV2 } from '@walnut/sign-sdk/browser'
import { generateNonce } from '@walnut/sign-sdk/nonce'
import { isUndefined, omitBy } from 'lodash-es'
import { AxiosQsParamsSerializer } from '../params'

/**
 * admin / desktop 浏览器签名唯一入口（Sign v2）：canonical / body hash / epoch HKDF / HMAC /
 * 信封全部来自 `@walnut/sign-sdk/browser` 的 `signBrowserSessionV2`；admin 只适配 axios config、
 * 提供 store 凭据与请求层归一的 wireBody / 请求头，并保留「无 aesKey → 空 X-Sign」宿主守卫。
 * 适配口径：params 走 `AxiosQsParamsSerializer`（与真实 wire 同源）；url 自带 query 与尾随 `?`
 * 由 SDK `normalizeRequestTarget` 按 `&` 合并；body 由请求层按实际 wire JSON 归一并传入 wireBody。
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
  /** 请求层已归一的实际 wire body 文本（`null` = 无 body；省略 = SDK 从 data 自行归一）。 */
  wireBody?: string | null
  /** 实际发送的请求头：SDK 读 `content-type` 与 `X-Sign-Ticket`（ticketId 进 canonical）。 */
  headers?: Record<string, string>
}

export type AdminBrowserSignHeaders = BrowserSignHeaders & { 'X-Sign-Version'?: string }

export interface AdminBrowserSignResult {
  timestamp: number
  nonce: string
  signature: string
  raw?: string
  factor?: 'single-factor' | 'dual-factor'
  version?: '2'
  kid?: string
  epoch?: number
  headers: AdminBrowserSignHeaders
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

function toAdminSignableRequestV2(
  config: AdminBrowserSignConfig,
  options: Pick<AdminBrowserSignOptions, 'wireBody' | 'headers'> = {},
): SignableRequestV2 {
  const request: SignableRequestV2 = toAdminSignableRequest(config)
  return {
    ...request,
    ...(options.wireBody === undefined ? {} : { wireBody: options.wireBody }),
    ...(options.headers === undefined ? {} : { headers: options.headers }),
  }
}

/**
 * 用给定凭据签一笔 admin 浏览器 v2 请求。
 * - `aesKey` 为空：不调 SDK、不产 HMAC，返回空 `X-Sign` + 新 timestamp/nonce；不发版本头、不降级 v1；
 * - 否则：`signBrowserSessionV2`（双因子 req:epoch / 匿名 anon:req:epoch）→ v2 四头 + 签名明细。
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

  const result = await signBrowserSessionV2(
    toAdminSignableRequestV2(config, options),
    {
      aesKey: credentials.aesKey,
      ...(credentials.sessionKey ? { sessionKey: credentials.sessionKey } : {}),
    },
    { ua: options.ua, timestamp, nonce },
  )

  return {
    timestamp: result.timestamp,
    nonce: result.nonce,
    signature: result.signature,
    raw: result.raw,
    factor: result.factor,
    version: '2',
    kid: result.kid,
    epoch: result.epoch,
    headers: result.headers,
  }
}

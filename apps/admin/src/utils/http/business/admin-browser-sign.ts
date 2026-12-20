import type { SignableRequest } from '@walnut/sign-sdk/protocol'
import type { BrowserSignV2Headers, SignableRequestV2 } from '@walnut/sign-sdk/request'
import type { AxiosRequestConfig } from 'axios'
import { generateNonce } from '@walnut/sign-sdk/protocol'
import { signBrowserSessionV2 } from '@walnut/sign-sdk/request'
import { isUndefined, omitBy } from 'lodash-es'
import { AxiosQsParamsSerializer } from '../params'

/**
 * admin / desktop 浏览器签名唯一入口（Sign v2）：canonical / body hash / epoch HKDF / HMAC /
 * 信封全部来自 `@walnut/sign-sdk/request` 的 `signBrowserSessionV2`；admin 只适配 axios config、
 * 提供 store 凭据与请求层归一的 wireBody / 请求头。适配口径：params 走 `AxiosQsParamsSerializer`
 * （与真实 wire 同源）；url 自带 query 与尾随 `?` 由 SDK `normalizeRequestTarget` 按 `&` 合并；
 * body 由请求层按实际 wire JSON 归一并传入 wireBody。无 aesKey（未完成设备握手）→ fail-closed，
 * 不再发 3 头无版本旧 wire（v1 已删除）。
 */
export type AdminBrowserSignConfig = Pick<AxiosRequestConfig, 'method' | 'url' | 'params' | 'data'>

/** 由 store 提供的浏览器签名材料；`aesKey` 为空（未握手）= 不得签名（fail-closed）。 */
export interface AdminBrowserSignCredentials {
  aesKey: string
  sessionKey?: string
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

/** admin 的 v2 四头（`X-Sign-Version` 恒存在；不再有 v1 三头 wire）。 */
export type AdminBrowserSignHeaders = BrowserSignV2Headers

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
 * - `aesKey` 为空（未握手）：fail-closed 抛错 —— 不产半签名 / 无版本 3 头旧 wire；
 * - 否则：`signBrowserSessionV2`（双因子 req:epoch / 匿名 anon:req:epoch）→ v2 四头 + 签名明细。
 */
export async function signAdminBrowserRequest(
  config: AdminBrowserSignConfig,
  credentials: AdminBrowserSignCredentials,
  options: AdminBrowserSignOptions,
): Promise<AdminBrowserSignResult> {
  if (credentials.aesKey === '') {
    throw new Error('[admin] v2 signing requires aesKey (device sign handshake not ready)')
  }
  const timestamp = options.timestamp ?? Date.now()
  const nonce = options.nonce ?? generateNonce()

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

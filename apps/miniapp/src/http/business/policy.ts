import type { RequestPolicy, WalnutRequestOptions } from '@walnut/request/types'
import type { AxiosRequestConfig } from 'axios'
import { RequestHeaders, WalnutAdminConstAuthHeaderKeys } from '@walnut/contract'

/** miniapp 旧请求元数据（`__*` 字段）与 `_walnut` 并存；新层读取、新重放写入兼容位。 */
export interface MiniAppRequestFlags {
  __authRetried?: boolean
  __signRetried?: boolean
  __capRetried?: boolean
  __capRequest?: boolean
  __rawResponse?: boolean
  _carryToken?: boolean
  _duplicateAuthRetried?: boolean
}

interface WalnutRequestCarrier {
  _walnut?: WalnutRequestOptions
}

export function readWalnutRequestOptions(
  config: AxiosRequestConfig | undefined,
): WalnutRequestOptions | undefined {
  if (!config) return undefined
  return (config as WalnutRequestCarrier)._walnut
}

/** CAP raw 通道（challenge / redeem）：旧 request 层按 `__capRequest` 跳过 auth / 签名 / CAP token。 */
export function isCapRawRequestConfig(config: AxiosRequestConfig | undefined): boolean {
  if (!config) return false
  return (config as MiniAppRequestFlags).__capRequest === true
}

/** 旧 response 层按 `__rawResponse` 原样返回 `{ status, data }`（不按 URL 猜）。 */
export function isRawResponseConfig(config: AxiosRequestConfig | undefined): boolean {
  if (!config) return false
  return (config as MiniAppRequestFlags).__rawResponse === true
}

/**
 * 读取请求策略：`_walnut.policy` 为主，兼容 miniapp 旧 flag：raw 通道 → response='raw' 且无 auth / sign /
 * endSession（CAP 求解器自判 status）；非 raw 一律信封；`__*Retried` → 对应预算归零；`_carryToken:false` →
 * 不发 Authorization。新层重放同时写旧标记（见 layer.ts），以兼容既有测试 / 回滚调用方。
 */
export function readMiniAppRequestPolicy(config: AxiosRequestConfig): RequestPolicy {
  const base: RequestPolicy = { ...(readWalnutRequestOptions(config)?.policy ?? {}) }
  const flags = config as MiniAppRequestFlags

  if (isCapRawRequestConfig(config)) {
    base.auth = 'none'
    base.sign = 'none'
    base.notify = 'none'
    base.endSession = 'none'
  }
  base.response = isRawResponseConfig(config) ? 'raw' : (base.response ?? 'envelope')

  const retry = { ...(base.retry ?? {}) }
  if (flags.__authRetried === true) retry.refresh = 0
  if (flags.__signRetried === true) retry.sign = 0
  if (flags.__capRetried === true) retry.cap = 0
  if (Object.keys(retry).length > 0) base.retry = retry

  if (flags._carryToken === false) base.auth = 'none'
  if (flags._duplicateAuthRetried === true) {
    base.heal = { ...(base.heal ?? {}), duplicateAuth: false }
  }

  return base
}

/** 失败请求携带的 Bearer token（没有 / 非字符串时为空串）。 */
export function getSentBearerToken(config: AxiosRequestConfig | undefined): string {
  const headers = config?.headers as Record<string, unknown> | undefined
  const authorization = headers?.[RequestHeaders.AUTHORIZATION]
  return typeof authorization === 'string' ? authorization.replace(/^Bearer /, '') : ''
}

/** 请求头里携带的 CAP token（用于判断并发请求是否已换到新 token）。 */
export function getSentCapToken(config: AxiosRequestConfig | undefined): string | null {
  const headers = config?.headers as Record<string, unknown> | undefined
  const value = headers?.[WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]
  return typeof value === 'string' && value.length > 0 ? value : null
}

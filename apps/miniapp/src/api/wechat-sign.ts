import type { components } from '@walnut/api-types'
import type { NativeSignHeaders } from '@walnut/sign-sdk/native'
import type { SignCredentials } from './auth-token'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import {
  buildNativeSignHeadersSync,
  buildNativeSignRaw,
  NATIVE_SIGN_KEY_ID_HEADER as SDK_SIGN_KEY_ID_HEADER,
  NATIVE_SIGN_MODE_HEADER as SDK_SIGN_MODE_HEADER,
  MINIAPP_SIGN_MODE_VALUE as SDK_SIGN_MODE_VALUE,
} from '@walnut/sign-sdk/native'
import { generateSignNonce } from '@walnut/sign-sdk/nonce'
import { MINIAPP_SIGN_UA } from '@walnut/sign-sdk/sign-raw'
import { MiniAppHttpError, MiniAppSignChannelUnavailableError } from '@/http/http-client'
import { prepareStorageVault } from '@/utils/storage-crypto'
import { getSignCredentials, setSignCredentials } from './auth-token'

/**
 * 小程序签名通道（D-MP-4）：per-session signKey + HMAC-SHA256。
 * 签名原语已收口到 `@walnut/sign-sdk`（与 mobile-app 同一份 raw / nonce / HMAC / 头）；本文件只保留
 * 小程序侧密钥编排：ensureSignKey 单飞签发、加密存储、40122 能力拒绝包装错误。
 * 默认最小三头：`X-Sign: v1.<kid>.<hmac>`（kid = signKeyId）/ X-Nonce / X-Timestamp；
 * 不再发送 X-Sign-Mode / X-Sign-Key-Id（两常量仍导出，仅兼容旧调用方 / CORS 常量保留）。
 * 本模块不 import axios-client（防循环依赖）；path 用业务路由（不含 /api/v1），与服务端剥离前缀后口径一致。
 */

/** 服务端 `AuthMiniAppSignKeyResponseDTO`（`POST /security/sign/miniapp/key`）。 */
export type MiniAppSignKeyResponse = components['schemas']['AuthMiniAppSignKeyResponseDTO']

/** 旧版 native 头名常量（兼容导出；默认 v1 不再发送 X-Sign-Mode / X-Sign-Key-Id）。 */
export const MINIAPP_SIGN_MODE_HEADER = SDK_SIGN_MODE_HEADER
export const MINIAPP_SIGN_KEY_ID_HEADER = SDK_SIGN_KEY_ID_HEADER
export const MINIAPP_SIGN_MODE_VALUE = SDK_SIGN_MODE_VALUE

/** 距过期不足 1 分钟就提前重签：避免请求在途跨过 expiresAt 被 40112。 */
export const SIGN_KEY_EXPIRY_SKEW_MS = 60_000

/** 小程序签名头类型（与 SDK native 头逐字段一致，保留旧导出名）。 */
export type MiniAppSignHeaders = NativeSignHeaders

export interface SignableRequest {
  method?: string
  url?: string
  /** 显式 query（通常由 `params` 序列化而来；与 url 自带 query 在 SDK 内按 `&` 合并）。 */
  query?: string
  data?: unknown
}

export interface BuildSignHeadersInput extends SignableRequest {
  signKey: string
  signKeyId: string
  /** 单测注入固定值；运行期省略 = `Date.now()` */
  timestamp?: number
  /** 单测注入固定值；运行期省略 = `generateMiniAppNonce()`（SDK `generateSignNonce`） */
  nonce?: string
}

/**
 * 生成 `X-Nonce`（32 位十六进制，服务端 `NONCE_REGEX` 要求）。
 * 实现收口到 SDK：优先 `globalThis.crypto.getRandomValues`，缺失时回落 `Math.random`；
 * `wx.getRandomValues` 的异步 API 仍不进入同步签名路径。
 */
export function generateMiniAppNonce(now = Date.now()): string {
  return generateSignNonce(now)
}

/**
 * 构造签名原文（纯函数）。`url` 期望是业务路由（contract 常量），不含 API 前缀。
 * 适配小程序 axios 的 `{ method, url, data }` 形态 → SDK 的 `{ method, path, body }`。
 */
export function buildMiniAppSignRaw(
  request: SignableRequest,
  timestamp: number,
  nonce: string,
): string {
  return buildNativeSignRaw(
    {
      method: request.method ?? 'GET',
      path: request.url ?? '/',
      ...(request.query === undefined ? {} : { query: request.query }),
      body: request.data,
    },
    timestamp,
    nonce,
    MINIAPP_SIGN_UA,
  )
}

/**
 * 为单笔请求生成签名头（不碰存储，纯输入输出）。
 * 小程序 axios 请求拦截器需要同步 headers，因此走 SDK 的同步纯 JS HMAC 入口；
 * 签名结果与异步 WebCrypto 入口逐字节一致。
 * 调用方必须已持有 signKey；缺失时先走 `ensureSignKey`。
 */
export function buildMiniAppSignHeaders(input: BuildSignHeadersInput): MiniAppSignHeaders {
  return buildNativeSignHeadersSync({
    method: input.method ?? 'GET',
    path: input.url ?? '/',
    ...(input.query === undefined ? {} : { query: input.query }),
    body: input.data,
    signKey: input.signKey,
    signKeyId: input.signKeyId,
    ua: MINIAPP_SIGN_UA,
    timestamp: input.timestamp,
    nonce: input.nonce,
  })
}

/** signKey 是否仍可用（预留 1 分钟余量）。 */
export function isSignCredentialsUsable(
  credentials: SignCredentials | null,
  now = Date.now(),
): boolean {
  return credentials !== null && credentials.expiresAt > now + SIGN_KEY_EXPIRY_SKEW_MS
}

/**
 * 签发端口：由 axios 层注入（`POST /security/sign/miniapp/key`，JWT + Device + SignFree）。
 * 单测直接用假函数，不启动真实请求。
 */
export type SignKeyRequester = () => Promise<MiniAppSignKeyResponse>

let pendingIssue: Promise<SignCredentials> | null = null

function toSignCredentials(response: MiniAppSignKeyResponse): SignCredentials {
  if (
    typeof response?.signKey !== 'string' ||
    response.signKey === '' ||
    typeof response.signKeyId !== 'string' ||
    response.signKeyId === '' ||
    typeof response.expiresAt !== 'number' ||
    !Number.isFinite(response.expiresAt)
  ) {
    throw new Error('[miniapp] sign key endpoint returned a malformed payload')
  }

  return {
    signKey: response.signKey,
    signKeyId: response.signKeyId,
    expiresAt: response.expiresAt,
  }
}

/** 40122 能力拒绝包装：保留会话与已有 signKey，交给上层展示明确的能力错误（对齐 mobile-app）。 */
function toSignKeyIssueError(error: unknown): unknown {
  if (
    error instanceof MiniAppHttpError &&
    error.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED
  ) {
    return new MiniAppSignChannelUnavailableError(
      error.code,
      '当前端暂未开放签名通道，请稍后重试或更新版本',
    )
  }
  return error
}

/**
 * 签发一次 signKey 并校验响应（不读写存储、不做单飞）。
 * 新层由 `@walnut/auth-sdk` 的签名材料协调器调用（单飞 / force / 代际作废在 SDK），
 * 旧拦截器回滚路径的 `ensureSignKey` 复用它。
 */
export async function requestSignKeyCredentials(
  requester: SignKeyRequester,
): Promise<SignCredentials> {
  try {
    return toSignCredentials(await requester())
  } catch (error) {
    throw toSignKeyIssueError(error)
  }
}

/**
 * 旧拦截器回滚路径的 signKey 单飞入口：命中存储（且未临近过期）直接复用；否则签发并落盘。
 * 新业务层（`@walnut/request`）不再走这里：`@walnut/auth-sdk` 的 `SignMaterialProvider` 自带
 * 单飞 / force / generation，`issue` 复用上面的 `requestSignKeyCredentials`。
 */
export async function ensureSignKey(
  requester: SignKeyRequester,
  options: { force?: boolean } = {},
): Promise<SignCredentials> {
  const existing = getSignCredentials()
  if (!options.force && existing !== null && isSignCredentialsUsable(existing)) {
    return existing
  }

  pendingIssue ??= (async () => {
    const credentials = await requestSignKeyCredentials(requester)
    await prepareStorageVault()
    setSignCredentials(credentials)
    return credentials
  })().finally(() => {
    pendingIssue = null
  })

  return pendingIssue
}

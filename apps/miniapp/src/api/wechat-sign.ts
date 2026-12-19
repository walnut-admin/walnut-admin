import type { components } from '@walnut/api-types'
import type { SignCredentials } from './auth-token'
import { RequestHeaders, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { buildSignRaw, MINIAPP_SIGN_UA, splitPathAndQuery } from '@walnut/utils/sign-raw'
import { MiniAppHttpError, MiniAppSignChannelUnavailableError } from '@/http/http-client'
import { hmacSha256Hex } from '@/utils/hmac-sha256'
import { prepareStorageVault } from '@/utils/storage-crypto'
import { getSignCredentials, setSignCredentials } from './auth-token'

/**
 * 小程序签名通道（D-MP-4）：per-session signKey + HMAC-SHA256。
 * 头：`X-Sign-Mode / X-Sign-Key-Id / X-Sign / X-Nonce / X-Timestamp`；raw 用
 * `buildSignRaw` + `MINIAPP_SIGN_UA`，与服务端 native 分支逐字节一致。
 *
 * 本模块**不 import axios-client**（避免循环依赖）：签发请求由调用方注入。
 * 签名 path 用业务路由（不含 `/api/v1` 前缀），与服务端剥离前缀后的 `req.url` 一致。
 */

/** 服务端 `AuthMiniAppSignKeyResponseDTO`（`POST /security/sign/miniapp/key`）。 */
export type MiniAppSignKeyResponse = components['schemas']['AuthMiniAppSignKeyResponseDTO']

/**
 * native 签名分支要求的固定头名（guard 按小写读取，HTTP 头本身大小写不敏感）。
 * 取自 @walnut/contract 的 RequestHeaders：服务端 CORS allowHeader 由同一常量生成（F1）。
 */
export const MINIAPP_SIGN_MODE_HEADER = RequestHeaders.SIGN_MODE
export const MINIAPP_SIGN_KEY_ID_HEADER = RequestHeaders.SIGN_KEY_ID
export const MINIAPP_SIGN_MODE_VALUE = 'miniapp'

/** 距过期不足 1 分钟就提前重签：避免请求在途跨过 expiresAt 被 40112。 */
export const SIGN_KEY_EXPIRY_SKEW_MS = 60_000

export interface MiniAppSignHeaders {
  [MINIAPP_SIGN_MODE_HEADER]: string
  [MINIAPP_SIGN_KEY_ID_HEADER]: string
  [RequestHeaders.SIGN]: string
  [RequestHeaders.NONCE]: string
  [RequestHeaders.TIMESTAMP]: string
}

export interface SignableRequest {
  method?: string
  url?: string
  data?: unknown
}

export interface BuildSignHeadersInput extends SignableRequest {
  signKey: string
  signKeyId: string
  /** 单测注入固定值；运行期省略 = `Date.now()` */
  timestamp?: number
  /** 单测注入固定值；运行期省略 = `generateMiniAppNonce()` */
  nonce?: string
}

let nonceSequence = 0

/**
 * 生成 `X-Nonce`（32 位十六进制，服务端 `NONCE_REGEX` 要求）。nonce 不是秘密，
 * 只要求每次请求唯一；防重放由服务端 Redis 原子写入保证。这里用
 * 「毫秒时间戳 + 进程内自增 + 随机尾」——`wx.getRandomValues` 是异步 API，
 * 塞进每笔请求的同步签名路径只会增加复杂度；**签名密钥**仍只来自服务端。
 */
export function generateMiniAppNonce(now = Date.now()): string {
  nonceSequence = (nonceSequence + 1) % 0xffffff
  const timestampPart = Math.floor(now).toString(16)
  const sequencePart = nonceSequence.toString(16).padStart(6, '0')
  const randomPart = Math.floor(Math.random() * 0xffffff)
    .toString(16)
    .padStart(6, '0')

  return `${timestampPart}${sequencePart}${randomPart}`.padEnd(32, '0').slice(-32)
}

function normalizeBody(data: unknown): unknown {
  // axios 在请求拦截器阶段 `data` 一般仍是对象；显式传字符串时按 JSON 解析，
  // 与服务端 express.json() 解析后的 `req.body` 对齐（admin 的 buildSignRaw 同款）。
  if (typeof data !== 'string') return data

  try {
    return JSON.parse(data) as unknown
  } catch {
    return data
  }
}

/**
 * 构造签名原文（纯函数）。`url` 期望是业务路由（contract 常量），不含 API 前缀。
 */
export function buildMiniAppSignRaw(
  request: SignableRequest,
  timestamp: number,
  nonce: string,
): string {
  const { path, query } = splitPathAndQuery(request.url ?? '/')

  return buildSignRaw({
    method: request.method ?? 'GET',
    path: path || '/',
    ...(query === undefined ? {} : { query }),
    body: normalizeBody(request.data),
    timestamp,
    nonce,
    ua: MINIAPP_SIGN_UA,
  })
}

/**
 * 为单笔请求生成签名头（不碰存储，纯输入输出）。
 * 调用方必须已持有 signKey；缺失时先走 `ensureSignKey`。
 */
export function buildMiniAppSignHeaders(input: BuildSignHeadersInput): MiniAppSignHeaders {
  const timestamp = input.timestamp ?? Date.now()
  const nonce = input.nonce ?? generateMiniAppNonce(timestamp)
  const raw = buildMiniAppSignRaw(input, timestamp, nonce)
  const signature = hmacSha256Hex(raw, input.signKey)

  return {
    [MINIAPP_SIGN_MODE_HEADER]: MINIAPP_SIGN_MODE_VALUE,
    [MINIAPP_SIGN_KEY_ID_HEADER]: input.signKeyId,
    [RequestHeaders.SIGN]: signature,
    [RequestHeaders.NONCE]: nonce,
    [RequestHeaders.TIMESTAMP]: String(timestamp),
  }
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

/**
 * 保证本会话有可用 signKey：命中存储（且未临近过期）直接复用；否则调签发端点并落盘。
 *
 * **单飞**：并发的多笔业务请求只发一次签发请求。`force=true` 用于 40112 重签
 * （调用方已先清掉旧凭据）。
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
    try {
      const credentials = toSignCredentials(await requester())
      await prepareStorageVault()
      setSignCredentials(credentials)
      return credentials
    } catch (error) {
      if (
        error instanceof MiniAppHttpError &&
        error.code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED
      ) {
        // 40122 = 服务端拒绝当前端的签名通道（端策略 / 白名单）：会话本身有效，
        // 保留 AT/RT 与已有 signKey，交给上层展示明确的能力错误（对齐 mobile-app）。
        throw new MiniAppSignChannelUnavailableError(
          error.code,
          '当前端暂未开放签名通道，请稍后重试或更新版本',
        )
      }
      throw error
    }
  })().finally(() => {
    pendingIssue = null
  })

  return pendingIssue
}

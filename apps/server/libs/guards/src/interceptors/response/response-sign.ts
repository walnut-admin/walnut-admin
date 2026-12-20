/**
 * 服务端高价值响应签名（`X-Response-Sign`）纯 helper：白名单开关 / kResp 派生 / 原文 / 发送点签名。
 * `X-Response-Sign: v2.<kid>.<hmac>`；raw = `resp-v2\n<utf8len>:<nonce>\n<len>:<status>\n<len>:<bodySha256Hex>\n`；
 * kResp = HKDF-SHA256(authSessionKeyHash, UTF8(aesKey), "walnut-reqsign-v2:resp:"+epoch, 32)。
 * 只对 v2 dual-factor 或 v3 session-key 请求的成功业务 JSON 响应签发；kid/epoch 取
 * `req.walnutSignV2`（SignGuard v2 / v3 写入）。**响应签始终是 v2 信封**：v3 请求上下文里
 * `factor='session-key'`、`kid` 已是响应 kid（`e<epoch>`）——v3 请求的 `sk1-…` kid 绝不进响应信封。
 * body hash 必须取自实际写出的响应体字节（拦截器在 res.json 发送点对字段加密后的最终文本取 hash）。
 * LINK: apps/docs/src/zh-CN/content/plans/request-signing-hardening-plan.md §3.3.5
 */
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { getProcessEnv } from '@walnut-server/const/app/env'
import {
  findResponseSignRule,
  isResponseSignRequired,
  normalizeResponseSignPath,
  ResponseHeaders,
} from '@walnut/contract/response-sign'

export const RESPONSE_SIGN_RAW_PREFIX = 'resp-v2'
export const RESPONSE_SIGN_HKDF_INFO_PREFIX = 'walnut-reqsign-v2:resp:'

/** 服务端读到的 sign-v2 请求上下文（SignGuard 验签成功后挂到 express request 上）。 */
export interface ResponseSignV2RequestContext {
  readonly version?: number
  readonly kid: string
  readonly epoch: number
  /**
   * `dual-factor` = v2 已登录；`session-key` = v3 已登录请求（响应签仍 HMAC kResp v2）；
   * `single-factor` = 匿名 v2（不签响应，读取时返回 null）。
   */
  readonly factor: 'dual-factor' | 'single-factor' | 'session-key'
  readonly ticketId?: string
  readonly aesKey: string
  readonly sessionKeyHash: Buffer | null
  readonly nonce?: string
}

/**
 * `authSessionKeyHash` 经 Redis JSON 往返后是 `{ type: 'Buffer', data: number[] }`（不是真正的
 * Uint8Array）；SignGuard v2 从 `getAuthSessionKeyHash` 拿到的就是这个形状。两种都接受并归一为 Buffer。
 */
function normalizeSessionKeyHash(value: unknown): Buffer | null {
  if (value instanceof Uint8Array) return Buffer.from(value)
  if (value !== null && typeof value === 'object') {
    const candidate = value as { type?: unknown; data?: unknown }
    if (candidate.type === 'Buffer' && Array.isArray(candidate.data)) {
      return Buffer.from(candidate.data as number[])
    }
  }
  return null
}

/** 从 express request 读取 `walnutSignV2`（结构校验；不完整 → 不签，不抛）。 */
export function readResponseSignV2Context(request: {
  walnutSignV2?: unknown
}): ResponseSignV2RequestContext | null {
  const raw = request.walnutSignV2
  if (raw === null || raw === undefined || typeof raw !== 'object') return null
  const ctx = raw as Partial<ResponseSignV2RequestContext>
  const sessionKeyHash = normalizeSessionKeyHash(ctx.sessionKeyHash)
  if (
    typeof ctx.kid !== 'string' ||
    ctx.kid === '' ||
    typeof ctx.epoch !== 'number' ||
    !Number.isSafeInteger(ctx.epoch) ||
    (ctx.factor !== 'dual-factor' && ctx.factor !== 'session-key') ||
    typeof ctx.aesKey !== 'string' ||
    ctx.aesKey === '' ||
    sessionKeyHash === null ||
    sessionKeyHash.length === 0
  ) {
    return null
  }
  return {
    kid: ctx.kid,
    epoch: ctx.epoch,
    factor: ctx.factor,
    aesKey: ctx.aesKey,
    sessionKeyHash,
    ...(typeof ctx.nonce === 'string' && ctx.nonce !== '' ? { nonce: ctx.nonce } : {}),
    ...(typeof ctx.ticketId === 'string' ? { ticketId: ctx.ticketId } : {}),
    ...(ctx.version === undefined ? {} : { version: ctx.version }),
  }
}

/** 服务端响应签名总开关：`RESPONSE_SIGN_ENABLED`（默认开；`0/false/off/no` 显式关闭，回滚用）。 */
type ResponseSignEnv = Readonly<Record<string, string | undefined>>

export function isResponseSignEnabled(env: ResponseSignEnv = getProcessEnv()): boolean {
  const value = (env.RESPONSE_SIGN_ENABLED ?? '').trim().toLowerCase()
  if (value === '') return true
  return !['0', 'false', 'off', 'no'].includes(value)
}

/**
 * 追加白名单（`RESPONSE_SIGN_EXTRA_PATHS`，逗号分隔的**路径前缀**，如 `/system/dept,/system/menu`）。
 * 只影响服务端签发；客户端对任何带头响应都会验签，未列入共享表白名单的追加端点不强制缺头。
 */
export function readResponseSignExtraPrefixes(
  env: ResponseSignEnv = getProcessEnv(),
): readonly string[] {
  return (env.RESPONSE_SIGN_EXTRA_PATHS ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.startsWith('/'))
    .map((item) => normalizeResponseSignPath(item))
}

/** 服务端是否应对该业务路径（已剥 API 前缀）的 v2 dual-factor 成功响应签发。 */
export function isResponseSignTargetPath(
  method: string | undefined,
  businessPath: string,
  env: ResponseSignEnv = getProcessEnv(),
): boolean {
  if (isResponseSignRequired(method, businessPath)) return true
  const normalized = normalizeResponseSignPath(businessPath)
  return readResponseSignExtraPrefixes(env).some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  )
}

/** 调试 / 日志用：命中的白名单规则 id（含 extra 前缀）。 */
export function findResponseSignTargetId(
  method: string | undefined,
  businessPath: string,
  env: ResponseSignEnv = getProcessEnv(),
): string | undefined {
  const rule = findResponseSignRule(method, businessPath)
  if (rule !== undefined) return rule.id
  const normalized = normalizeResponseSignPath(businessPath)
  const extra = readResponseSignExtraPrefixes(env).find(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  )
  return extra === undefined ? undefined : `extra:${extra}`
}

/**
 * 服务端 kResp 派生：`HKDF-SHA256(ikm=authSessionKeyHash, salt=UTF8(aesKey),
 * info="walnut-reqsign-v2:resp:"+epoch, 32)`。
 * NOTE(sign-v2)：与 `@walnut-server/security` 的 `deriveSignV2ResponseKey` 同公式；合并后可换用
 * 后者作为单一真源（本 helper 只服务响应签名拦截器，不导出到公共 barrel 之外）。
 */
export function deriveResponseSignKey(input: {
  authSessionKeyHash: Buffer
  aesKey: string
  epoch: number
}): Buffer {
  if (input.authSessionKeyHash.length === 0 || input.aesKey === '') {
    throw new Error('[response-sign] authSessionKeyHash / aesKey is required')
  }
  if (!Number.isSafeInteger(input.epoch) || input.epoch < 0) {
    throw new Error('[response-sign] invalid epoch')
  }
  return Buffer.from(
    hkdfSync(
      'sha256',
      input.authSessionKeyHash,
      Buffer.from(input.aesKey, 'utf8'),
      Buffer.from(`${RESPONSE_SIGN_HKDF_INFO_PREFIX}${input.epoch}`, 'utf8'),
      32,
    ),
  )
}

const utf8Length = (value: string) => Buffer.byteLength(value, 'utf8')

/** 响应签名原文（与客户端 `buildResponseSignRaw` 逐字节一致）。 */
export function buildResponseSignRaw(input: {
  requestNonce: string
  status: number | string
  bodySha256Hex: string
}): string {
  const nonce = String(input.requestNonce)
  const status = String(input.status)
  const bodyHash = String(input.bodySha256Hex)
  return (
    `${RESPONSE_SIGN_RAW_PREFIX}\n` +
    `${utf8Length(nonce)}:${nonce}\n` +
    `${utf8Length(status)}:${status}\n` +
    `${utf8Length(bodyHash)}:${bodyHash}\n`
  )
}

/** SHA-256 hex of the exact response body bytes (UTF-8 wire text). */
export function sha256HexOfResponseBytes(body: Buffer | string): string {
  return createHash('sha256').update(body).digest('hex')
}

/**
 * 对**最终响应体文本**签名，返回 `X-Response-Sign` 头值：`v2.<kid>.<hmacHex>`。
 * 该函数不读日志、不缓存密钥；调用方只在发送点调用一次。
 */
export function signResponseBody(input: {
  key: Buffer
  kid: string
  requestNonce: string
  status: number
  bodyText: string
}): string {
  const bodySha256Hex = sha256HexOfResponseBytes(input.bodyText)
  const raw = buildResponseSignRaw({
    requestNonce: input.requestNonce,
    status: input.status,
    bodySha256Hex,
  })
  const hmac = createHmac('sha256', input.key).update(raw, 'utf8').digest('hex')
  return `v2.${input.kid}.${hmac}`
}

export { ResponseHeaders }

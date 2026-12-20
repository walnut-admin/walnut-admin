import type { ConfigService } from '@nestjs/config'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import {
  normalizeSignV2ContentType,
  splitPathAndQuery,
  stripApiPrefix,
} from '@walnut/utils/sign-raw'

/**
 * SignGuard 家族的请求归一（v1 / v2 / v3 / v3-pre 共用，无业务状态）：
 * - 读 header（数组取首项、空串视同缺失）；
 * - 解析业务路径 / query（剥离 `/{prefix}/v{version}`，与 canonical 同口径）；
 * - v2 / v3 共用的 wire body 归一：以 `req.rawBody`（Nest `rawBody: true` 捕获的实际 wire 字节）
 *   算 SHA-256；空 body → 空字节 hash + content-type 空串；非空必须是 `application/json`；
 *   拿不到 rawBody 却声明了 body → 失败（不猜 / 不重新 stringify）。
 * 失败只返回受控 reason，由各 verifier 映射自己的错误码（v2 → 40112；v3 → 40126 body_invalid；
 * v3-pre → 40126 preauth_body_invalid）与日志。
 */
export type SignGuardBodyFailureReason = 'raw_body_unavailable' | 'unsupported_content_type'

export type SignGuardBodyResolution =
  | { ok: true; bodySha256Hex: string; contentType: string }
  | { ok: false; reason: 'raw_body_unavailable' }
  | { ok: false; reason: 'unsupported_content_type'; normalizedContentType: string }

export interface ISignRequestTarget {
  path: string
  query?: string
}

/** 只读取字符串 header（数组取首项；空串视同缺失）。 */
export function readSignGuardHeader(
  req: IWalnutAdminExpressRequest,
  name: string,
): string | undefined {
  const value = req.headers?.[name]
  if (typeof value === 'string' && value !== '') return value
  if (Array.isArray(value)) {
    const first = value[0]
    return typeof first === 'string' && first !== '' ? first : undefined
  }
  return undefined
}

/** 业务路径 / query：剥离 `/{prefix}/v{version}`，无 query 的路径与 canonical path 同口径。 */
export function resolveSignRequestTarget(
  req: IWalnutAdminExpressRequest,
  configService: ConfigService,
): ISignRequestTarget {
  const APIPrefix = configService.get<string>('app.api.prefix')!
  const APIVersion = configService.get<string>('app.api.version')!
  return splitPathAndQuery(stripApiPrefix(req.url, APIPrefix, APIVersion))
}

/** 业务路径（无 query；与 canonical path 同口径）。 */
export function resolveSignBusinessPath(
  req: IWalnutAdminExpressRequest,
  configService: ConfigService,
): string {
  return resolveSignRequestTarget(req, configService).path
}

/** `X-Timestamp` → 毫秒数（v1 / v2 共用：非有限数字视同非法格式；越窗由各自 verifier 判定）。 */
export function parseSignGuardTimestamp(timestamp: string): number | null {
  const ts = Number(timestamp)
  return Number.isFinite(ts) ? ts : null
}

/** v1 / v2 nonce 形态（32 位十六进制，大小写不敏感；v3 使用协议包的严格小写判定）。 */
export function isSignGuardNonce(nonce: string): boolean {
  return /^[0-9a-f]{32}$/i.test(nonce)
}

export function resolveSignGuardBody(
  req: IWalnutAdminExpressRequest & { rawBody?: Buffer },
): SignGuardBodyResolution {
  const rawBody = req.rawBody
  let bodyBytes: Buffer

  if (rawBody !== undefined) {
    bodyBytes = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody)
  } else {
    const contentLength = Number(readSignGuardHeader(req, 'content-length') ?? '0')
    const hasDeclaredBody =
      (Number.isFinite(contentLength) && contentLength > 0) ||
      readSignGuardHeader(req, 'transfer-encoding') !== undefined
    if (hasDeclaredBody) return { ok: false, reason: 'raw_body_unavailable' }
    bodyBytes = Buffer.alloc(0)
  }

  if (bodyBytes.length === 0) {
    return {
      ok: true,
      bodySha256Hex: createHash('sha256').update(bodyBytes).digest('hex'),
      contentType: '',
    }
  }

  const normalized = normalizeSignV2ContentType(readSignGuardHeader(req, 'content-type'))
  if (normalized !== 'application/json') {
    return { ok: false, reason: 'unsupported_content_type', normalizedContentType: normalized }
  }

  return {
    ok: true,
    bodySha256Hex: createHash('sha256').update(bodyBytes).digest('hex'),
    contentType: 'application/json',
  }
}

import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { normalizeSignV2ContentType } from '@walnut/utils/sign-raw'

/**
 * SignGuard v3 / v3-pre 共用的 wire body 归一：以 `req.rawBody`（Nest `rawBody: true` 捕获的
 * 实际 wire 字节）算 SHA-256；空 body → 空字节 hash + content-type 空串；非空必须是
 * `application/json`；拿不到 rawBody 却声明了 body → 失败（不猜 / 不重新 stringify）。
 * 与 v2 `SignGuard.resolveV2Body` 同一语义；v3 系列失败统一 40126 `body_invalid` / `preauth_body_invalid`。
 */
export type SignGuardBodyResolution =
  | { ok: true; bodySha256Hex: string; contentType: string }
  | { ok: false }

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
    if (hasDeclaredBody) return { ok: false }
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
  if (normalized !== 'application/json') return { ok: false }

  return {
    ok: true,
    bodySha256Hex: createHash('sha256').update(bodyBytes).digest('hex'),
    contentType: 'application/json',
  }
}

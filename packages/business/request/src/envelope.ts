import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { parseResponseEnvelope } from '@walnut/utils/http-envelope'

export interface DecodedEnvelopeSuccess {
  ok: true
  data: unknown
  requestId?: string
}

export interface DecodedEnvelopeFailure {
  ok: false
  /** 业务码（有信封且非 SUCCESS）；无信封 / 非 2xx 时为 HTTP status 或信封里的非 SUCCESS 码 */
  code: number
  /** 原始 `msg`（wire）；无信封时为 `HTTP <status>` */
  msg: string
  /** 兜底展示文案（`[code] msg`；runtime 可按 policy.message 覆盖） */
  message: string
  meta?: Record<string, unknown>
  requestId?: string
  status: number
  /** body 是否是标准信封（对象且含数字 code）；false = 网关/代理 raw 响应 */
  hasEnvelope: boolean
}

export type DecodedEnvelope = DecodedEnvelopeSuccess | DecodedEnvelopeFailure

function parsePayload(body: unknown): Record<string, unknown> | undefined {
  let parsed: unknown = body
  if (typeof body === 'string') {
    try {
      parsed = JSON.parse(body)
    } catch {
      return undefined
    }
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  return parsed as Record<string, unknown>
}

/**
 * 解码统一响应信封：2xx + `code===20000` → success（复用 `parseResponseEnvelope`）；
 * 有信封但非 20000 → 业务失败（保留 `meta / requestId`）；无信封 → `hasEnvelope:false`、code=status。
 */
export function decodeEnvelope(status: number, body: unknown): DecodedEnvelope {
  const payload = parsePayload(body)
  const isEnvelope = payload !== undefined && typeof payload.code === 'number'

  if (status >= 200 && status < 300 && isEnvelope && payload.code === Code.SUCCESS) {
    const parsed = parseResponseEnvelope<unknown>(status, body)
    if (parsed.ok) {
      return {
        ok: true,
        data: parsed.data,
        ...(typeof payload.requestId === 'string' ? { requestId: payload.requestId } : {}),
      }
    }
  }

  if (isEnvelope && payload.code !== Code.SUCCESS) {
    const code = payload.code as number
    const msg =
      typeof payload.msg === 'string' && payload.msg !== '' ? payload.msg : `HTTP ${status}`
    return {
      ok: false,
      code,
      msg,
      message: `[${code}] ${msg || 'Unknown error'}`,
      ...(payload.meta !== undefined && typeof payload.meta === 'object' && payload.meta !== null
        ? { meta: payload.meta as Record<string, unknown> }
        : {}),
      ...(typeof payload.requestId === 'string' ? { requestId: payload.requestId } : {}),
      status,
      hasEnvelope: true,
    }
  }

  return {
    ok: false,
    code: status,
    msg: `HTTP ${status}`,
    message: `[${status}] HTTP ${status}`,
    status,
    hasEnvelope: false,
  }
}

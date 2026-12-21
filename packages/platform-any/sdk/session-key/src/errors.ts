/**
 * `@walnut/session-key-sdk` 错误模型。
 *
 * 不认业务码策略：只把传输层错误归一成 `SessionKeyError { code, serverCode?, reason?, retryable }`，
 * 动作由 `@walnut/request` / 组合根决定；`retryable` 只是提示（SDK 仅对 40128 换 challenge 重试一次）。
 * 错误消息 / `toJSON()` 永不包含私钥、签名、SPKI 全文、challenge 原文、AT 或请求 URL，也不带 cause。
 *
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */

export type SessionKeyOperation =
  | 'ensure'
  | 'register'
  | 'rotate'
  | 'revoke'
  | 'status'
  | 'sign'
  | 'reconcile'
  | 'clear'
  | 'load'
  | 'generate'

/** 客户端 SDK 错误分类（不含业务策略；`serverCode` 保留服务端原始码）。 */
export type SessionKeyErrorCode =
  /** 调用入参 / 宿主端口形状不合法（sid、UA、时钟、transport 返回值等）。 */
  | 'invalid-input'
  /** 本地无可用 key（未 ensure / 记录仍为 pending）；上层可先 `ensureRegistered`。 */
  | 'no-key'
  /** 本地记录损坏 / 与 sid 或公钥指纹不一致 / 服务端 activeKid 与本地不符：丢钥，不能静默换新 key。 */
  | 'key-lost'
  /** 当前 sid 已在本实例被 `revoke`（tombstone）；必须重登换新 sid。 */
  | 'session-revoked'
  /** 操作在途时会话被 `clear` / 换会话（generation 变化）；本次结果作废、不落盘。 */
  | 'session-changed'
  /** 存储端口失败（读 / 写 / CAS / 列举）。 */
  | 'store-unavailable'
  /** P-256 provider 失败 / 返回非法 kid、SPKI、指纹或签名。 */
  | 'crypto-unavailable'
  /** CSPRNG / nonce 不可用或返回非法 32 hex（绝不回退 Math.random）。 */
  | 'random-unavailable'
  /** 注入的跨实例锁端口失败。 */
  | 'lock-unavailable'
  /** challenge / PoP 类 40128：SDK 已重取 challenge 重试一次仍失败。 */
  | 'challenge-rejected'
  /** 登记 40127：already_registered / register_not_fresh / key_state_revoked 等。 */
  | 'register-rejected'
  /** 轮换 40127：rotation_in_progress / previousKid 不匹配 / 无 active key 等。 */
  | 'rotate-rejected'
  /**
   * 40127 `rotation_in_progress`：旧 key 仍在 120s retiring 宽限内。**可重试**（宽限后再 rotate），
   * 不是终态；上层不得按 `session-key-revoked` 清会话。与 terminal 的 `rotate-rejected` /
   * `key_state_revoked` 明确区分。
   */
  | 'rotation-in-progress'
  /**
   * `rotate` 的传输结果**不确定**（已发请求但网络断开 / timeout / 5xx / 响应损坏）：服务端可能已提交。
   * 在途候选（`rotation`）已保留；先 `reconcile` / `ensureRegistered`（或直接 `signRequest` 自动对齐）
   * 再决定是否重试，**不要**把它当确定失败后盲目重试 rotate。
   */
  | 'rotate-ambiguous'
  /** 撤销被拒（非 40127 / 服务器返回 false）。 */
  | 'revoke-rejected'
  /** 40125：服务端要求会话 key / 当前会话尚未登记（交给请求层 ensure 后重放）。 */
  | 'session-key-required'
  /** 40126：业务请求的 v3 信封 / 验签失败（请求层只重签一次，不换 key）。 */
  | 'request-signature-invalid'
  /** 40129：保留枚举（reserved）；v3-only 下服务端不再 emit，客户端无 v2 回退。 */
  | 'sign-version-unsupported'
  /** 40101 / 40102 / 40123 / 40124 等会话终态。 */
  | 'session-invalid'
  /** 其它传输 / 服务端 / 响应形状错误。 */
  | 'server-error'

export interface SessionKeyErrorInit {
  /** 服务端业务码（40125–40129 或既有码）；无则 undefined。 */
  serverCode?: number
  /** 受控 `meta.reason` / 内部短原因（只允许 `[A-Za-z0-9_.:-]{1,64}`，其它丢弃）。 */
  reason?: string
  /** 瞬时 / 经恢复后可再试的提示；不是自动重试承诺。 */
  retryable?: boolean
  operation?: SessionKeyOperation
  cause?: unknown
}

const REASON_PATTERN = /^[\w.:-]{1,64}$/

/** 只接受短 token 形式的 reason，避免把服务端文案或含敏感值的字符串带进错误 / 指标。 */
export function sanitizeSessionKeyReason(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!REASON_PATTERN.test(trimmed)) return undefined
  return trimmed
}

export class SessionKeyError extends Error {
  readonly code: SessionKeyErrorCode
  readonly operation: SessionKeyOperation | undefined
  readonly serverCode: number | undefined
  readonly reason: string | undefined
  readonly retryable: boolean

  constructor(code: SessionKeyErrorCode, message?: string, init: SessionKeyErrorInit = {}) {
    super(
      message ?? `[session-key] ${code}`,
      init.cause === undefined ? undefined : { cause: init.cause },
    )
    this.name = 'SessionKeyError'
    this.code = code
    this.operation = init.operation
    this.serverCode = init.serverCode
    this.reason = sanitizeSessionKeyReason(init.reason)
    this.retryable = init.retryable ?? false
  }

  /** 结构化输出（用于日志 / 指标）；**不含** cause、请求对象、响应体。 */
  toJSON(): {
    name: 'SessionKeyError'
    code: SessionKeyErrorCode
    operation?: SessionKeyOperation
    serverCode?: number
    reason?: string
    retryable: boolean
  } {
    return {
      name: 'SessionKeyError',
      code: this.code,
      ...(this.operation === undefined ? {} : { operation: this.operation }),
      ...(this.serverCode === undefined ? {} : { serverCode: this.serverCode }),
      ...(this.reason === undefined ? {} : { reason: this.reason }),
      retryable: this.retryable,
    }
  }
}

export function isSessionKeyError(value: unknown): value is SessionKeyError {
  return value instanceof SessionKeyError
}

/**
 * 歧义失败（用于 `rotate`）：请求可能已被服务端提交但没拿到确定响应 —— `server-error` 且无
 * `serverCode`（网络 / timeout / 5xx / 响应损坏）或 `serverCode >= 50000`；4xxxx 确定性拒绝可安全回滚。
 */
export function isAmbiguousSessionKeyFailure(error: SessionKeyError): boolean {
  if (error.code !== 'server-error') return false
  return error.serverCode === undefined || error.serverCode >= 50000
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readServerCode(error: unknown): number | undefined {
  if (!isRecord(error)) return undefined
  const nested = isRecord(error.response)
    ? error.response
    : isRecord(error.body)
      ? error.body
      : undefined
  const data = nested !== undefined && isRecord(nested.data) ? nested.data : undefined
  const directData = isRecord(error.data) ? error.data : undefined
  const candidates: unknown[] = [
    error.serverCode,
    error.businessCode,
    error.code,
    data?.code,
    directData?.code,
  ]
  for (const candidate of candidates) {
    if (
      typeof candidate === 'number' &&
      Number.isInteger(candidate) &&
      candidate >= 10000 &&
      candidate <= 99999
    ) {
      return candidate
    }
  }
  if (typeof error.code === 'string' && /^\d{5}$/.test(error.code)) return Number(error.code)
  return undefined
}

function readReason(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined
  const meta = isRecord(error.meta) ? error.meta : undefined
  const data = isRecord(error.data) ? error.data : undefined
  const dataMeta = data !== undefined && isRecord(data.meta) ? data.meta : undefined
  const response = isRecord(error.response) ? error.response : undefined
  const responseData = response !== undefined && isRecord(response.data) ? response.data : undefined
  const responseDataMeta =
    responseData !== undefined && isRecord(responseData.meta) ? responseData.meta : undefined
  return sanitizeSessionKeyReason(
    meta?.reason ?? dataMeta?.reason ?? responseDataMeta?.reason ?? error.reason,
  )
}

function readHttpStatus(error: unknown): number | undefined {
  if (!isRecord(error)) return undefined
  const direct = error.status ?? error.statusCode
  if (typeof direct === 'number' && Number.isInteger(direct)) return direct
  const response = isRecord(error.response) ? error.response : undefined
  const status = response?.status
  if (typeof status === 'number' && Number.isInteger(status)) return status
  return undefined
}

/**
 * 把 transport / 宿主错误归一为 `SessionKeyError`：识别 `{ code | serverCode | businessCode,
 * meta.reason }` 与 axios 风格 `{ response: { status, data } }`；40127 按 operation 归类。
 * 不读取 / 不携带底层 `message`（可能含 URL、响应体或签名材料）。
 */
export function sessionKeyErrorFromUnknown(
  error: unknown,
  operation: SessionKeyOperation,
  fallbackCode: SessionKeyErrorCode = 'server-error',
): SessionKeyError {
  if (isSessionKeyError(error)) return error

  const serverCode = readServerCode(error)
  const reason = readReason(error)
  const base = {
    operation,
    ...(serverCode === undefined ? {} : { serverCode }),
    ...(reason === undefined ? {} : { reason }),
    cause: error,
  }

  if (serverCode !== undefined) {
    switch (serverCode) {
      case 40125:
        return new SessionKeyError('session-key-required', '[session-key] session key required', {
          ...base,
          retryable: true,
        })
      case 40126:
        return new SessionKeyError(
          'request-signature-invalid',
          '[session-key] request signature rejected',
          { ...base, retryable: true },
        )
      case 40127: {
        if (reason === 'rotation_in_progress') {
          return new SessionKeyError(
            'rotation-in-progress',
            '[session-key] rotation is already in progress; retry after the retiring grace window',
            { ...base, retryable: true },
          )
        }
        const code: SessionKeyErrorCode =
          operation === 'rotate'
            ? 'rotate-rejected'
            : operation === 'revoke'
              ? 'revoke-rejected'
              : 'register-rejected'
        return new SessionKeyError(code, '[session-key] session key state rejected', {
          ...base,
          retryable: false,
        })
      }
      case 40128:
        return new SessionKeyError(
          'challenge-rejected',
          '[session-key] challenge or proof-of-possession rejected',
          { ...base, retryable: true },
        )
      case 40129:
        return new SessionKeyError(
          'sign-version-unsupported',
          '[session-key] server does not accept sign v3',
          { ...base, retryable: false },
        )
      case 40101:
      case 40102:
      case 40123:
      case 40124:
        return new SessionKeyError('session-invalid', '[session-key] session is no longer valid', {
          ...base,
          retryable: false,
        })
      default: {
        const http = readHttpStatus(error)
        return new SessionKeyError('server-error', '[session-key] server rejected the request', {
          ...base,
          retryable: http === 429 || (http !== undefined && http >= 500),
        })
      }
    }
  }

  const http = readHttpStatus(error)
  return new SessionKeyError(fallbackCode, '[session-key] transport failed', {
    ...base,
    retryable: http === undefined || http === 429 || http >= 500,
  })
}

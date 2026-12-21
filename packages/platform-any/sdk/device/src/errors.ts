/**
 * `@walnut/device-identity-sdk` 错误模型：只表达设备身份域协议 / 端口错误；不认数字业务码、
 * 不做 HTTP 重试（adapter 经 `normalizeError` 把业务码归一为 code；`retryable` 只是提示）。
 * message / `toJSON()` 永不包含私钥、PEM、challenge / nonce、aesKey 或底层响应体，也不序列化 cause；
 * `reason` 只接受短 token（`[A-Za-z0-9_.:-]{1,64}`），其它丢弃。
 *
 * LINK: apps/docs/src/zh-CN/content/adr/0056-device-identity-sdk.md
 */

export type DeviceIdentityOperation =
  | 'ensure-device-id'
  | 'reset-device-id'
  | 'ensure-key'
  | 'generate-key'
  | 'load-key'
  | 'commit-key'
  | 'remove-key'
  | 'register-key'
  | 'rotate-key'
  | 'reset-key'
  | 'ensure-signing-material'
  | 'clear-signing-material'
  | 'reset-device-identity'
  | 'decrypt-challenge'
  | 'fetch-aes-key'

/** 客户端 SDK 错误分类（不含业务码策略；`serverCode` 仅由 adapter 归一后带入）。 */
export type DeviceIdentityErrorCode =
  /** 调用入参 / 端口形状不合法（options、reset input、注册回值等）。 */
  | 'invalid-input'
  /** Device ID 形态不合法（server 签发值不符合 `d1_` + 32 hex；不落盘、不空转重试）。 */
  | 'invalid-device-id'
  /** 设备 ID 注册（`DeviceIdPort.register`）失败。 */
  | 'device-registration-failed'
  /** 本地无可用设备 RSA 密钥（未创建 / 已被清理 / 已损坏且无法重建）。 */
  | 'key-unavailable'
  /** 本地记录已过期且需要调用方先走计划内换钥 / 重置（key manager 层提示）。 */
  | 'key-expired'
  /**
   * 服务端要求旧私钥 proof，但当前无法提供（旧钥不在手 / 旧 challenge 解不开 / force=false 时
   * 服务端回吐的已登记公钥不是当前钥）。调用方应走 `resetKey()`（`autoRecover: 'reset-once'`
   * 是显式宿主选择），不要降级登记或空转重试。
   */
  | 'old-key-proof-required'
  /** 计划内换钥时拿到的旧私钥解不开 `previousChallenge`（旧钥不匹配 / 响应损坏）。 */
  | 'previous-challenge-decrypt-failed'
  /** 当前私钥解不开 `challenge`（密钥不匹配 / 响应损坏 / provider 失败）。 */
  | 'challenge-decrypt-failed'
  /** 服务端拒绝了 challenge（adapter 归一后的 40099 等）或 challenge 记录已失效。 */
  | 'challenge-rejected'
  /** `initial` 回值既不是 `true` 也不是与提交公钥一致的 PEM（`false` / null / 畸形 / 错钥）。 */
  | 'initial-rejected'
  /** 协议响应形状非法（challenge / aes-key 响应结构不合法）。 */
  | 'malformed-response'
  /** `/aes-key` 响应结构或明文 `aesKey` 不合法（含缺 `hkdfInfo` 且无宿主兜底）。 */
  | 'aes-key-rejected'
  /** 用设备私钥解 v1 响应信封失败（server 缓存公钥与本机不一致 / 响应损坏）。 */
  | 'material-decrypt-failed'
  /** R2-B reset 需要高敏验证（adapter 归一后的 40119）；app 负责恢复页 / 内联凭据。 */
  | 'reset-step-up-required'
  /** R2-B / 设备绑定失效（adapter 归一后的 40605）；SDK 不自动重建设备身份。 */
  | 'device-binding-lost'
  /** 限流（adapter 归一后的 42900 等）。 */
  | 'rate-limited'
  /** reset 被服务端拒绝（adapter 归一后的其它确定性失败）；原样交给恢复编排。 */
  | 'reset-rejected'
  /** 传输 / 服务端 / 响应层面的其它失败（adapter 未归一时的兜底）。 */
  | 'transport-failed'
  /** 本地 key store 读 / 写 / CAS / 删除失败，或提交候选时冲突。 */
  | 'store-unavailable'
  /** RSA provider / crypto port 失败或返回非法公钥 / 私钥句柄。 */
  | 'crypto-unavailable'
  /** CSPRNG 不可用或返回非法字节（绝不回退 Math.random）。 */
  | 'random-unavailable'
  /** 宿主注入的 PoP 扩展（如 admin pre-auth P-256 登记）抛错。 */
  | 'extension-failed'
  /** 在途操作被并发的清理 / 强制重取 / 设备身份变更作废；本次结果不落缓存。 */
  | 'operation-superseded'

export const DEVICE_IDENTITY_ERROR_CODES: readonly DeviceIdentityErrorCode[] = [
  'invalid-input',
  'invalid-device-id',
  'device-registration-failed',
  'key-unavailable',
  'key-expired',
  'old-key-proof-required',
  'previous-challenge-decrypt-failed',
  'challenge-decrypt-failed',
  'challenge-rejected',
  'initial-rejected',
  'malformed-response',
  'aes-key-rejected',
  'material-decrypt-failed',
  'reset-step-up-required',
  'device-binding-lost',
  'rate-limited',
  'reset-rejected',
  'transport-failed',
  'store-unavailable',
  'crypto-unavailable',
  'random-unavailable',
  'extension-failed',
  'operation-superseded',
]

const ERROR_CODE_SET: ReadonlySet<string> = new Set(DEVICE_IDENTITY_ERROR_CODES)

export interface DeviceIdentityErrorInit {
  operation?: DeviceIdentityOperation
  /** 短原因 token（只允许 `[A-Za-z0-9_.:-]{1,64}`，其它丢弃）。 */
  reason?: string
  /** 瞬时 / 经恢复后可再试的提示；不是自动重试承诺。 */
  retryable?: boolean
  /** adapter 归一后保留的服务端业务码；SDK 自身从不根据数字码做策略。 */
  serverCode?: number
  cause?: unknown
}

const REASON_PATTERN = /^[\w.:-]{1,64}$/

/** 只接受短 token 形式的 reason，避免把服务端文案或含敏感值的字符串带进错误 / 指标。 */
export function sanitizeDeviceIdentityReason(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!REASON_PATTERN.test(trimmed)) return undefined
  return trimmed
}

/** 静态默认文案（永不拼接底层错误 message / 响应体）。 */
const DEFAULT_MESSAGES: Readonly<Record<DeviceIdentityErrorCode, string>> = {
  'invalid-input': '[device-identity] invalid input',
  'invalid-device-id': '[device-identity] invalid device id',
  'device-registration-failed': '[device-identity] device id registration failed',
  'key-unavailable': '[device-identity] device RSA key is unavailable',
  'key-expired': '[device-identity] device RSA key has expired',
  'old-key-proof-required': '[device-identity] proof of the previous device key is required',
  'previous-challenge-decrypt-failed':
    '[device-identity] the previous device key could not open the rotation challenge',
  'challenge-decrypt-failed':
    '[device-identity] the device key could not open the proof-of-possession challenge',
  'challenge-rejected': '[device-identity] challenge was rejected',
  'initial-rejected': '[device-identity] initial registration response was rejected',
  'malformed-response': '[device-identity] server response is malformed',
  'aes-key-rejected': '[device-identity] aes-key response is malformed',
  'material-decrypt-failed': '[device-identity] signing material envelope could not be opened',
  'reset-step-up-required': '[device-identity] reset requires step-up verification',
  'device-binding-lost': '[device-identity] device binding is no longer valid',
  'rate-limited': '[device-identity] request was rate limited',
  'reset-rejected': '[device-identity] sign key reset was rejected',
  'transport-failed': '[device-identity] transport failed',
  'store-unavailable': '[device-identity] device key store is unavailable',
  'crypto-unavailable': '[device-identity] device key crypto provider is unavailable',
  'random-unavailable': '[device-identity] CSPRNG is unavailable',
  'extension-failed': '[device-identity] host pop extension failed',
  'operation-superseded': '[device-identity] operation was superseded',
}

export class DeviceIdentityError extends Error {
  readonly code: DeviceIdentityErrorCode
  readonly operation: DeviceIdentityOperation | undefined
  readonly reason: string | undefined
  readonly retryable: boolean
  readonly serverCode: number | undefined

  constructor(code: DeviceIdentityErrorCode, message?: string, init: DeviceIdentityErrorInit = {}) {
    super(
      message ?? DEFAULT_MESSAGES[code],
      init.cause === undefined ? undefined : { cause: init.cause },
    )
    this.name = 'DeviceIdentityError'
    this.code = code
    this.operation = init.operation
    this.reason = sanitizeDeviceIdentityReason(init.reason)
    this.retryable = init.retryable ?? false
    this.serverCode = init.serverCode
  }

  /** 结构化输出（日志 / 指标）；**不含** cause、请求对象、响应体、密钥材料。 */
  toJSON(): {
    name: 'DeviceIdentityError'
    code: DeviceIdentityErrorCode
    operation?: DeviceIdentityOperation
    reason?: string
    retryable: boolean
    serverCode?: number
  } {
    return {
      name: 'DeviceIdentityError',
      code: this.code,
      ...(this.operation === undefined ? {} : { operation: this.operation }),
      ...(this.reason === undefined ? {} : { reason: this.reason }),
      retryable: this.retryable,
      ...(this.serverCode === undefined ? {} : { serverCode: this.serverCode }),
    }
  }
}

export function isDeviceIdentityError(value: unknown): value is DeviceIdentityError {
  return value instanceof DeviceIdentityError
}

/**
 * 旧私钥 proof 不可用类错误（调用方据此走 reset，不重试空转）：
 * - `old-key-proof-required`：旧钥缺失 / force=false 回吐的是别的已登记公钥；
 * - `previous-challenge-decrypt-failed`：旧钥在手但解不开 `previousChallenge`。
 */
export function isOldKeyProofRequiredError(value: unknown): value is DeviceIdentityError {
  return (
    value instanceof DeviceIdentityError &&
    (value.code === 'old-key-proof-required' || value.code === 'previous-challenge-decrypt-failed')
  )
}

/** 宿主 adapter 可选的错误归一钩子：把业务码 / axios 风格错误映射成 `DeviceIdentityError`。 */
export type DeviceIdentityErrorNormalizer = (
  error: unknown,
  operation: DeviceIdentityOperation,
) => DeviceIdentityError | null | undefined

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readNormalizedCode(error: unknown): DeviceIdentityErrorCode | undefined {
  if (!isRecord(error)) return undefined
  const code = error.code
  return typeof code === 'string' && ERROR_CODE_SET.has(code)
    ? (code as DeviceIdentityErrorCode)
    : undefined
}

function readSafeReason(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined
  return sanitizeDeviceIdentityReason(error.reason)
}

function readSafeServerCode(error: unknown): number | undefined {
  if (!isRecord(error)) return undefined
  const code = error.serverCode
  return typeof code === 'number' && Number.isInteger(code) ? code : undefined
}

/**
 * 归一任意错误为 DeviceIdentityError：已是本类原样返回；宿主 normalize 映射优先；普通对象带已知
 * 字符串 code 则采用其 code / 清洗后 reason / retryable / serverCode；其它用 fallbackCode
 * （默认 transport-failed），message 只用静态文案，原错误仅作 cause。
 */
export function toDeviceIdentityError(
  error: unknown,
  operation: DeviceIdentityOperation,
  fallbackCode: DeviceIdentityErrorCode = 'transport-failed',
  normalize?: DeviceIdentityErrorNormalizer,
): DeviceIdentityError {
  if (error instanceof DeviceIdentityError) return error
  if (normalize !== undefined) {
    try {
      const mapped = normalize(error, operation)
      if (mapped instanceof DeviceIdentityError) return mapped
    } catch {
      // 宿主归一器抛错不能掩盖原错误；继续按兜底处理。
    }
  }
  const code = readNormalizedCode(error)
  if (code !== undefined) {
    const record = error as Record<string, unknown>
    return new DeviceIdentityError(code, undefined, {
      operation,
      reason: readSafeReason(error),
      retryable: record.retryable === true,
      serverCode: readSafeServerCode(error),
      cause: error,
    })
  }
  return new DeviceIdentityError(fallbackCode, undefined, { operation, cause: error })
}

/** 供内部构造带 `operation` / `reason` 的静态错误（不拼接底层 message）。 */
export function deviceIdentityError(
  code: DeviceIdentityErrorCode,
  operation: DeviceIdentityOperation,
  options: Omit<DeviceIdentityErrorInit, 'operation'> = {},
): DeviceIdentityError {
  return new DeviceIdentityError(code, undefined, { ...options, operation })
}

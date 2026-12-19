import { Capacitor, registerPlugin } from '@capacitor/core'

/**
 * `WalnutBiometric`（app-local Android 插件）的 web 侧接缝。
 *
 * L1 本机指纹锁：原生端用 AndroidKeyStore auth-bound AES-256-GCM key + BiometricPrompt(CryptoObject)
 * 解封一个 32B 随机本机解锁令牌；JS 只拿 `ok` 结果，**永远拿不到令牌**。
 * 它只是本机 UX 门禁，不能替代服务端认证；AT/RT/sessionKey/signKey 仍在 WalnutSecureStorage。
 *
 * 本文件不依赖 Vue，可在 Node / jsdom 下用注入的 fake port 单测；原生接口以
 * `infra/native/android/app/src/main/java/com/walnut/mobile/WalnutBiometricPlugin.kt` 为准。
 */

export const BIOMETRIC_PLUGIN = 'WalnutBiometric'
/** 与 Kotlin `WalnutBiometricPlugin.PROTOCOL_VERSION` 对齐；不匹配按 unavailable 处理。 */
export const BIOMETRIC_PROTOCOL_VERSION = 1
/** status 探测的最长等待：坏插件不能卡住首屏 / 回前台。 */
export const BIOMETRIC_STATUS_TIMEOUT_MS = 1_500

/**
 * 明确的失败 / 不可用码（原生 + JS 门禁共用；不把原生异常文本透给 UI）。
 * 原生返回：UNSUPPORTED_API / NO_HARDWARE / NONE_ENROLLED / HW_UNAVAILABLE / SECURITY_UPDATE_REQUIRED /
 * UNSUPPORTED / UNKNOWN / DEVICE_NOT_SECURE / CANCELLED / NEGATIVE_BUTTON / LOCKOUT / LOCKOUT_PERMANENT /
 * INVALIDATED / NOT_ENROLLED / NOT_ENABLED / NOT_UNLOCKED / DECRYPT_FAILED / VERIFIER_MISMATCH /
 * STORAGE_FAILED / BUSY / ACTIVITY_UNAVAILABLE / TIMEOUT / FAILED；
 * JS 侧另用：UNAVAILABLE（无原生插件 / 调用异常）、NO_SESSION（无会话时操作门禁）。
 */
export const BIOMETRIC_REASONS = [
  'UNSUPPORTED_API',
  'NO_HARDWARE',
  'NONE_ENROLLED',
  'NOT_ENROLLED',
  'HW_UNAVAILABLE',
  'SECURITY_UPDATE_REQUIRED',
  'UNSUPPORTED',
  'UNKNOWN',
  'DEVICE_NOT_SECURE',
  'CANCELLED',
  'NEGATIVE_BUTTON',
  'LOCKOUT',
  'LOCKOUT_PERMANENT',
  'INVALIDATED',
  'NOT_ENABLED',
  'NOT_UNLOCKED',
  'DECRYPT_FAILED',
  'VERIFIER_MISMATCH',
  'STORAGE_FAILED',
  'BUSY',
  'ACTIVITY_UNAVAILABLE',
  'TIMEOUT',
  'FAILED',
  'UNAVAILABLE',
  'NO_SESSION',
] as const

export type BiometricReason = (typeof BIOMETRIC_REASONS)[number]

/**
 * `verify()` 失败后必须「清本机锁定状态 + 清本地会话 → 回完整登录」的原因：
 * key 永久失效 / 密文被改 / 指纹被清空 / 硬件或安全锁屏不再可用。
 * 其余失败（取消、系统 lockout、暂时不可用）留在锁屏并保留会话，用户可手动重试或走「其他方式登录」。
 */
export const BIOMETRIC_FATAL_VERIFY_REASONS: readonly BiometricReason[] = [
  'INVALIDATED',
  'DECRYPT_FAILED',
  'VERIFIER_MISMATCH',
  'NOT_ENROLLED',
  'NONE_ENROLLED',
  'NO_HARDWARE',
  'UNSUPPORTED',
  'UNSUPPORTED_API',
  'DEVICE_NOT_SECURE',
]

export function isFatalVerifyReason(reason: BiometricReason): boolean {
  return BIOMETRIC_FATAL_VERIFY_REASONS.includes(reason)
}

export interface BiometricStatus {
  protocolVersion: number
  apiLevel: number
  /** API >= 28 且存在可用的强生物识别硬件（未录入时仍可能为 true）。 */
  supported: boolean
  /** `BiometricManager.canAuthenticate(BIOMETRIC_STRONG) == SUCCESS`。 */
  enrolled: boolean
  deviceSecure: boolean
  /** App 锁开启：原生 prefs 标记 + 密文 + verifier 同时存在。 */
  enabled: boolean
  hasVault: boolean
  hasKey: boolean
  /** 进程内 unlocked 标记（仅信息用途；冷启动 / JS 门禁始终以状态机为准）。 */
  unlocked: boolean
  locked: boolean
  /** 不可用 / 需引导的原因；可启用且已录入时为 null。 */
  reason: BiometricReason | null
}

export interface BiometricSuccess {
  ok: true
  alreadyEnabled?: boolean
  unlocked?: boolean
  keyDeleted?: boolean
  opened?: boolean
}

export interface BiometricFailure {
  ok: false
  reason: BiometricReason
  /** 仅系统 prompt 错误时带原生数字码，便于排障（不是敏感信息）。 */
  nativeCode?: number
}

export type BiometricOutcome = BiometricSuccess | BiometricFailure

/** 与 Kotlin 插件一一对应；测试注入 fake。 */
export interface BiometricPort {
  status: () => Promise<BiometricStatus>
  enable: () => Promise<BiometricOutcome>
  verify: () => Promise<BiometricOutcome>
  disable: () => Promise<BiometricOutcome>
  reset: () => Promise<BiometricOutcome>
  lock: () => Promise<BiometricOutcome>
  openEnrollmentSettings: () => Promise<BiometricOutcome>
}

/** 归一化后的门禁端口：永不把异常抛给状态机；缺插件 / 协议不匹配按 unavailable。 */
export interface BiometricGateway {
  status: () => Promise<BiometricStatus>
  enable: () => Promise<BiometricOutcome>
  verify: () => Promise<BiometricOutcome>
  disable: () => Promise<BiometricOutcome>
  reset: () => Promise<BiometricOutcome>
  lock: () => Promise<BiometricOutcome>
  openEnrollmentSettings: () => Promise<BiometricOutcome>
}

export function registerBiometricPlugin(): BiometricPort {
  return registerPlugin<BiometricPort>(BIOMETRIC_PLUGIN)
}

export function emptyBiometricStatus(reason: BiometricReason = 'UNAVAILABLE'): BiometricStatus {
  return {
    protocolVersion: 0,
    apiLevel: 0,
    supported: false,
    enrolled: false,
    deviceSecure: false,
    enabled: false,
    hasVault: false,
    hasKey: false,
    unlocked: false,
    locked: false,
    reason,
  }
}

const REASON_SET: ReadonlySet<string> = new Set<string>(BIOMETRIC_REASONS)

export function isBiometricReason(value: unknown): value is BiometricReason {
  return typeof value === 'string' && REASON_SET.has(value)
}

/** 只有支持强生物识别、已录入且设备有安全锁屏，才允许启用 / 使用 App 锁。 */
export function isBiometricAvailable(status: BiometricStatus): boolean {
  return status.supported && status.enrolled && status.deviceSecure
}

export function canEnableBiometricLock(status: BiometricStatus): boolean {
  return isBiometricAvailable(status) && !status.enabled
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** 把原生 status 归一化；协议不匹配 / 形状异常 → unavailable（不猜测旧格式）。 */
export function normalizeBiometricStatus(raw: unknown): BiometricStatus {
  const record = asRecord(raw)
  if (record === null || record.protocolVersion !== BIOMETRIC_PROTOCOL_VERSION) {
    return emptyBiometricStatus('UNAVAILABLE')
  }

  const enabled = record.enabled === true && record.hasVault === true
  const unlocked = enabled && record.unlocked === true
  const reason =
    record.reason === null || record.reason === undefined
      ? null
      : isBiometricReason(record.reason)
        ? record.reason
        : 'UNKNOWN'
  const apiLevel =
    typeof record.apiLevel === 'number' && Number.isFinite(record.apiLevel) ? record.apiLevel : 0

  return {
    protocolVersion: BIOMETRIC_PROTOCOL_VERSION,
    apiLevel,
    supported: record.supported === true,
    enrolled: record.enrolled === true,
    deviceSecure: record.deviceSecure === true,
    enabled,
    hasVault: record.hasVault === true,
    hasKey: record.hasKey === true,
    unlocked,
    locked: enabled && !unlocked,
    reason,
  }
}

/** 把原生 verify/enable/... 结果归一化；未知 reason 一律落 FAILED，不把任意字符串透给 UI。 */
export function normalizeBiometricOutcome(raw: unknown): BiometricOutcome {
  const record = asRecord(raw)
  if (record === null) {
    return { ok: false, reason: 'FAILED' }
  }
  if (record.ok === true) {
    const success: BiometricSuccess = { ok: true }
    if (record.alreadyEnabled === true) success.alreadyEnabled = true
    if (record.unlocked === true) success.unlocked = true
    if (record.keyDeleted === true) success.keyDeleted = true
    if (record.opened === true) success.opened = true
    return success
  }
  const reason = isBiometricReason(record.reason) ? record.reason : 'FAILED'
  const failure: BiometricFailure = { ok: false, reason }
  if (typeof record.nativeCode === 'number' && Number.isFinite(record.nativeCode)) {
    failure.nativeCode = record.nativeCode
  }
  return failure
}

class BiometricStatusTimeoutError extends Error {
  constructor() {
    super('[mobile-app] biometric status probe timed out')
    this.name = 'BiometricStatusTimeoutError'
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (timeoutMs <= 0) return promise
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new BiometricStatusTimeoutError()), timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

function defaultIsNative(): boolean {
  try {
    return Capacitor.isNativePlatform()
  } catch {
    return false
  }
}

function failure(reason: BiometricReason): BiometricFailure {
  return { ok: false, reason }
}

export interface BiometricGatewayOptions {
  /** 显式注入端口（测试）；undefined = 原生端自动 register，非原生为 null。 */
  port?: BiometricPort | null
  /** 是否 Capacitor 原生壳；缺省读 `Capacitor.isNativePlatform()`。 */
  isNative?: boolean
  /** status 探测超时；0 关闭。缺省 1.5s。 */
  statusTimeoutMs?: number
}

export function createBiometricGateway(options: BiometricGatewayOptions = {}): BiometricGateway {
  const isNative = options.isNative ?? defaultIsNative()
  const statusTimeoutMs = options.statusTimeoutMs ?? BIOMETRIC_STATUS_TIMEOUT_MS
  const port: BiometricPort | null =
    options.port === undefined ? (isNative ? registerBiometricPlugin() : null) : options.port

  async function call(method: Exclude<keyof BiometricPort, 'status'>): Promise<BiometricOutcome> {
    if (port === null) return failure('UNAVAILABLE')
    try {
      return normalizeBiometricOutcome(await port[method]())
    } catch {
      // 插件缺失 / 调用异常 / 原生崩溃：fallback 到完整登录可用，不把异常文本交给 UI。
      return failure('UNAVAILABLE')
    }
  }

  return {
    async status(): Promise<BiometricStatus> {
      if (port === null) return emptyBiometricStatus('UNAVAILABLE')
      try {
        return normalizeBiometricStatus(await withTimeout(port.status(), statusTimeoutMs))
      } catch {
        return emptyBiometricStatus('UNAVAILABLE')
      }
    },
    enable: () => call('enable'),
    verify: () => call('verify'),
    disable: () => call('disable'),
    reset: () => call('reset'),
    lock: () => call('lock'),
    openEnrollmentSettings: () => call('openEnrollmentSettings'),
  }
}

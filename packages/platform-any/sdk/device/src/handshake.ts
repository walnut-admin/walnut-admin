import type { DeviceIdentityErrorNormalizer, DeviceIdentityOperation } from './errors'
/**
 * `@walnut/device-identity-sdk/handshake`：设备签名材料（aesKey）的取回 / 解包 / 校验与 auth-sdk
 * SignMaterialProvider 同形适配。解包在设备 SDK；缓存 / force / 清空在 auth-sdk coordinator；
 * HKDF / HMAC 在 sign-sdk / request；本包不碰 sessionKey。hkdfInfo 缺省值不由本包复制：
 * 响应缺它时须宿主 hkdfInfoFallback，否则 aes-key-rejected。aesKey 明文只允许 URL-safe base64url
 * 16–128；解包失败 → material-decrypt-failed；缺 provider 句柄解包 → crypto-unavailable。
 *
 * LINK: apps/docs/src/zh-CN/content/adr/0056-device-identity-sdk.md
 */
import type { DeviceHandshakeTransport, DeviceKeyCryptoPort } from './ports'
import { DeviceIdentityError, deviceIdentityError, toDeviceIdentityError } from './errors'
import { isPlainRecord } from './util'

/** 设备签名材料：`aesKey` 明文 + `hkdfInfo`；只内存存在，不落盘、不进日志。 */
export interface DeviceSigningMaterial {
  readonly aesKey: string
  readonly hkdfInfo: string
  /**
   * 保留给 `@walnut/auth-sdk` 的 `SignMaterial`（`{ expiresAt?: number }`）结构约束；
   * 设备 SDK 目前**不设置**它（`aesKey` 的失效由服务端 / `clearSigningMaterial` 驱动）。
   */
  readonly expiresAt?: number
}

/** 已校验的 `/aes-key` 响应。 */
export interface ParsedSignAesKeyResponse {
  /** 仍是 v1 响应信封字符串（要设备私钥解包）。 */
  readonly aesKey: string
  readonly hkdfInfo?: string
}

/** 明文 aesKey 形态：URL-safe base64url，16–128 字符（server `randomBytes(32).toString('base64url')` = 43）。 */
export const DEVICE_SIGNING_MATERIAL_AES_KEY_PATTERN = /^[\w-]{16,128}$/

/** 是否合法明文 aesKey（URL-safe base64url 长度 / 字符集；不 trim、不容忍空白）。 */
export function isValidPlainAesKey(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_SIGNING_MATERIAL_AES_KEY_PATTERN.test(value)
}

/**
 * 校验 `/aes-key` 响应：必须 `{ aesKey: non-empty string; hkdfInfo?: non-empty string (<=256) }`。
 * `hkdfInfo: null` 视作缺省（DTO serializer 可能给 null）；非字符串 / 超长 → `aes-key-rejected`。
 */
export function parseSignAesKeyResponse(
  value: unknown,
  operation: DeviceIdentityOperation = 'ensure-signing-material',
): ParsedSignAesKeyResponse {
  if (!isPlainRecord(value)) {
    throw deviceIdentityError('aes-key-rejected', operation, {
      reason: 'aes-key-response-malformed',
    })
  }
  const aesKey = value.aesKey
  if (typeof aesKey !== 'string' || aesKey.length === 0) {
    throw deviceIdentityError('aes-key-rejected', operation, { reason: 'aes-key-envelope-missing' })
  }
  let hkdfInfo: string | undefined
  const rawHkdf = value.hkdfInfo
  if (rawHkdf !== undefined && rawHkdf !== null) {
    if (typeof rawHkdf !== 'string' || rawHkdf.trim() === '' || rawHkdf.length > 256) {
      throw deviceIdentityError('aes-key-rejected', operation, { reason: 'invalid-hkdf-info' })
    }
    hkdfInfo = rawHkdf
  }
  return { aesKey, ...(hkdfInfo === undefined ? {} : { hkdfInfo }) }
}

function resolveHkdfInfo(
  parsed: ParsedSignAesKeyResponse,
  fallback: string | undefined,
  operation: DeviceIdentityOperation,
): string {
  if (parsed.hkdfInfo !== undefined) return parsed.hkdfInfo
  if (typeof fallback === 'string' && fallback.trim() !== '' && fallback.length <= 256) {
    return fallback
  }
  throw deviceIdentityError('aes-key-rejected', operation, { reason: 'hkdf-info-missing' })
}

export interface FetchDeviceSigningMaterialInput<K> {
  transport: DeviceHandshakeTransport
  crypto: DeviceKeyCryptoPort<K>
  privateKey: K
  /** 响应缺 `hkdfInfo` 时的宿主兜底（例如 sign-sdk 常量，由 adapter 传入；SDK 不复制）。 */
  hkdfInfoFallback?: string
  operation?: DeviceIdentityOperation
  normalizeError?: DeviceIdentityErrorNormalizer
}

/**
 * 取 `/security/sign/aes-key` → 校验响应 → 用设备私钥解 v1 响应信封 → 校验明文 `aesKey` →
 * 返回 `{ aesKey, hkdfInfo }`。单次尝试；解包失败重试 / force 登记 / reset 由 root 编排。
 */
export async function fetchDeviceSigningMaterial<K>(
  input: FetchDeviceSigningMaterialInput<K>,
): Promise<DeviceSigningMaterial> {
  const operation = input.operation ?? 'ensure-signing-material'
  let raw: unknown
  try {
    raw = await input.transport.aesKey()
  } catch (error) {
    throw toDeviceIdentityError(error, operation, 'transport-failed', input.normalizeError)
  }
  const parsed = parseSignAesKeyResponse(raw, operation)
  const hkdfInfo = resolveHkdfInfo(parsed, input.hkdfInfoFallback, operation)

  const unwrap = input.crypto.decryptResponseField
  if (typeof unwrap !== 'function') {
    throw deviceIdentityError('crypto-unavailable', operation, {
      reason: 'response-field-unwrap-unavailable',
    })
  }
  let plaintext: unknown
  try {
    plaintext = await unwrap.call(input.crypto, parsed.aesKey, input.privateKey)
  } catch (error) {
    throw new DeviceIdentityError('material-decrypt-failed', undefined, {
      operation,
      reason: 'response-field-unwrap-failed',
      cause: error,
    })
  }
  if (!isValidPlainAesKey(plaintext)) {
    throw deviceIdentityError('aes-key-rejected', operation, {
      reason: 'invalid-aes-key-plaintext',
    })
  }
  return { aesKey: plaintext, hkdfInfo }
}

/**
 * 与 `@walnut/auth-sdk` `SignMaterialProvider<DeviceSigningMaterial>` 结构兼容的 provider 形状
 * （本包不 import auth-sdk；纯 structural typing，由组合根交给 `createSignMaterialCoordinator`）。
 *
 * - `read()` → `identity.readSigningMaterial()`（仅内存）；
 * - `issue({ force })` → `identity.ensureSigningMaterial({ force })`（缓存命中直接返回）；
 * - `persist()` → no-op（`aesKey` 不落盘）；
 * - `clear()` → `identity.clearSigningMaterial()`（只清内存材料，不动 keypair / deviceId / 会话）。
 */
export interface DeviceSigningMaterialSource {
  readSigningMaterial: () => DeviceSigningMaterial | null
  ensureSigningMaterial: (options?: { force?: boolean }) => Promise<DeviceSigningMaterial>
  clearSigningMaterial: () => void
}

export interface DeviceSignMaterialProvider {
  read: () => DeviceSigningMaterial | null
  issue: (input: { force: boolean }) => Promise<DeviceSigningMaterial>
  persist: (material: DeviceSigningMaterial) => void | Promise<void>
  clear: () => void | Promise<void>
}

export function createSignMaterialProvider(
  source: DeviceSigningMaterialSource,
): DeviceSignMaterialProvider {
  if (
    source === null ||
    typeof source !== 'object' ||
    typeof source.readSigningMaterial !== 'function' ||
    typeof source.ensureSigningMaterial !== 'function' ||
    typeof source.clearSigningMaterial !== 'function'
  ) {
    throw deviceIdentityError('invalid-input', 'ensure-signing-material', {
      reason: 'invalid-material-source',
    })
  }
  return {
    read: () => source.readSigningMaterial(),
    issue: (input) => source.ensureSigningMaterial({ force: input.force === true }),
    persist: () => undefined,
    clear: () => {
      source.clearSigningMaterial()
    },
  }
}

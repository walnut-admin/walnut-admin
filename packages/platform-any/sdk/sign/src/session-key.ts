/**
 * OPAQUE `exportKey` 派生（可选 / 未来真 E2E / 存储 KEK 扩展）工具，纯 JS。
 * 当前统一登录不使用本文件结果：所有登录方式（含 OPAQUE）由服务端返回 `sessionExportKey`
 * （独立随机 per-session key；server-visible，非 E2E）；OPAQUE exportKey 本轮不消费。
 * RFC 9807 §3.2/§3.3/§10.4：exportKey client-only、账号+口令稳定；sessionKey 是 client/server
 * 共享的 per-login AKE 输出（服务端已知，用于签名派生）——与 `sessionExportKey` 用途分离。
 * per-session key 每次登录变，不能做持久存储 KEK 根；真 E2E / 稳定 KEK 未来从 exportKey 派生。
 * LINK: apps/docs/src/zh-CN/content/roadmap/auth.md
 */

import { utf8Bytes } from './hmac-sha256'
import { base64ToBytes, hkdfSha256 } from './kdf'

/** `sessionExportKey` / KEK 的输出字节数（AES-256 根密钥强度）。 */
export const SESSION_EXPORT_KEY_BYTES = 32

/** （可选扩展）OPAQUE `exportKey` + `sid` → per-session key 的 HKDF info；当前登录流程未启用。 */
export const SESSION_EXPORT_KEY_INFO = 'walnut-session-export-key-v1'

/** （可选扩展）稳定根（OPAQUE `exportKey`）→ 本地存储 KEK 的 HKDF info 前缀；当前未接入 keyring。 */
export const STORAGE_KEK_INFO = 'walnut-storage-kek-v1'

/** `sessionExportKey` 的 base64url 文本长度（32 字节无 padding）。 */
export const SESSION_EXPORT_KEY_LENGTH = 43

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const BASE64URL_PATTERN = /^[\w-]{43}$/
/** 根密钥上限：远大于 64B exportKey / 32B 随机 key，只防误传大对象。 */
const MAX_ROOT_KEY_TEXT_LENGTH = 1024

/** 字节 → 无 padding base64url（`sessionExportKey` 的 wire 编码）。 */
export function bytesToBase64Url(bytes: Uint8Array): string {
  let output = ''
  let index = 0
  for (; index + 2 < bytes.length; index += 3) {
    const chunk = (bytes[index]! << 16) | (bytes[index + 1]! << 8) | bytes[index + 2]!
    output += BASE64URL_ALPHABET[(chunk >> 18) & 63]!
    output += BASE64URL_ALPHABET[(chunk >> 12) & 63]!
    output += BASE64URL_ALPHABET[(chunk >> 6) & 63]!
    output += BASE64URL_ALPHABET[chunk & 63]!
  }
  const remaining = bytes.length - index
  if (remaining === 1) {
    const chunk = bytes[index]! << 16
    output += BASE64URL_ALPHABET[(chunk >> 18) & 63]!
    output += BASE64URL_ALPHABET[(chunk >> 12) & 63]!
  } else if (remaining === 2) {
    const chunk = (bytes[index]! << 16) | (bytes[index + 1]! << 8)
    output += BASE64URL_ALPHABET[(chunk >> 18) & 63]!
    output += BASE64URL_ALPHABET[(chunk >> 12) & 63]!
    output += BASE64URL_ALPHABET[(chunk >> 6) & 63]!
  }
  return output
}

/** 校验 wire 上的 `sessionExportKey`：32 字节、无 padding base64url（43 字符）。 */
export function isSessionExportKey(value: unknown): value is string {
  return typeof value === 'string' && BASE64URL_PATTERN.test(value)
}

function rootKeyBytes(rootKey: string, label: string): Uint8Array {
  if (typeof rootKey !== 'string' || rootKey === '' || rootKey.length > MAX_ROOT_KEY_TEXT_LENGTH) {
    throw new RangeError(`[sign-sdk] ${label} must be a non-empty base64url string`)
  }
  const bytes = base64ToBytes(rootKey)
  // 16B 下限：exportKey 为 64B、服务端随机 key 为 32B；过短的“密钥”几乎必然是用错参数。
  if (bytes.length < 16) {
    throw new RangeError(`[sign-sdk] ${label} must decode to at least 16 bytes`)
  }
  return bytes
}

/**
 * 【可选 / 未来扩展，当前未启用】OPAQUE `exportKey` + AT `sid` → per-session key（HKDF-SHA256）。
 * 绑定 `sid`（每次登录不同）→ per-session；exportKey 不出客户端 → 服务端算不出（真 E2E 边界）。
 * 必须在 `finishOpaqueLogin` 校验通过后调用；不要用其结果覆盖服务端 `sessionExportKey`。
 */
export function deriveOpaqueSessionExportKey(exportKey: string, sessionId: string): string {
  if (typeof sessionId !== 'string' || sessionId === '' || sessionId.length > 512) {
    throw new RangeError('[sign-sdk] sessionId (AT sid) is required to derive sessionExportKey')
  }
  const ikm = rootKeyBytes(exportKey, 'OPAQUE exportKey')
  const salt = utf8Bytes(`walnut:session:${sessionId}`)
  const derived = hkdfSha256(
    ikm,
    salt,
    utf8Bytes(SESSION_EXPORT_KEY_INFO),
    SESSION_EXPORT_KEY_BYTES,
  )
  return bytesToBase64Url(derived)
}

/** `deriveStorageKek` 的绑定因子：同一账号在不同用户 / 设备 / realm 下必须得到不同 KEK。 */
export interface StorageKekBinding {
  /** 账号域（`admin` / `app`）；建议显式传入。 */
  realm?: string
  /** 账号 id（服务端 userId）；必填。 */
  userId: string
  /** 设备 id（跨会话稳定）；有则绑定，防止同账号不同设备共用 KEK。 */
  deviceId?: string
  /** 可选用途域（如 `miniapp-auth`），同一根下派生多把互不相关 KEK 时使用。 */
  purpose?: string
}

/**
 * 【可选 / 未来扩展，当前未接入 keyring】稳定根（OPAQUE `exportKey`）→ 本地存储 KEK（HKDF-SHA256）。
 * 绑定 `realm:userId:deviceId`（salt）+ `purpose`（info）；换用户/设备/realm 不能解旧 keyring。
 * 不要用 per-session `sessionExportKey` 作根：每次登录变，重登后旧密文不可读；非 OPAQUE 回退
 * 设备级 keyring / OS Keystore（KEK 方案待定）。绑定串各段不得含 `:`。
 */
export function deriveStorageKek(rootKey: string, binding: StorageKekBinding): string {
  if (typeof binding.userId !== 'string' || binding.userId === '') {
    throw new RangeError('[sign-sdk] deriveStorageKek requires userId')
  }
  const ikm = rootKeyBytes(rootKey, 'storage KEK rootKey')
  const realm = binding.realm ?? ''
  const deviceId = binding.deviceId ?? ''
  const salt = utf8Bytes(`walnut:kek:${realm}:${binding.userId}:${deviceId}`)
  const info =
    binding.purpose === undefined || binding.purpose === ''
      ? STORAGE_KEK_INFO
      : `${STORAGE_KEK_INFO}:${binding.purpose}`
  return bytesToBase64Url(hkdfSha256(ikm, salt, utf8Bytes(info), SESSION_EXPORT_KEY_BYTES))
}

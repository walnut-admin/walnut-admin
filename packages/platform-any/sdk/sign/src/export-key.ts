/**
 * 客户端导出加密根 `exportKey`：编码 / 校验 / CSPRNG 生成 / 通用子密钥派生（纯 JS）。
 * - `exportKey`：登录后客户端持有的加密根，统一 64B base64url（86 字符）：
 *   OPAQUE = `finishOpaqueLogin().exportKey`（client-only、账号 + 口令稳定）；
 *   其他登录 = 登录成功后客户端本地 `generateExportKey()` 生成（不发送服务端）。
 *   两种来源同字段 / 同语义 / 同 `deriveExportKeySubkey`，不做 OPAQUE 专用分支。
 * - `sessionKey` 是签名根（服务端已知）；与本文件无关，勿混用。
 * - `deriveExportKeySubkey` 通用 HKDF-SHA256（无来源特判）：`purpose` + sessionId/realm/userId/deviceId。
 * LINK: apps/docs/src/zh-CN/content/roadmap/auth.md
 */

import { utf8Bytes } from './hmac-sha256'
import { base64ToBytes, hkdfSha256 } from './kdf'

/** `exportKey` 字节数（64B；OPAQUE exportKey 与本地 CSPRNG 生成根统一）。 */
export const EXPORT_KEY_BYTES = 64

/** `exportKey` 的 base64url 文本长度（64 字节无 padding = 86 字符）。 */
export const EXPORT_KEY_LENGTH = 86

/** `deriveExportKeySubkey` 输出字节数（AES-256 子密钥强度）。 */
export const EXPORT_KEY_SUBKEY_BYTES = 32

/** `deriveExportKeySubkey` 输出 base64url 文本长度（32 字节无 padding = 43 字符）。 */
export const EXPORT_KEY_SUBKEY_LENGTH = 43

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const EXPORT_KEY_PATTERN = /^[\w-]{86}$/
const MAX_PURPOSE_LENGTH = 128

/** 字节 → 无 padding base64url（`exportKey` / 子密钥的 wire 编码）。 */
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

/** 校验 `exportKey`：64B、无 padding base64url、86 字符（OPAQUE 与本地生成根同格式）。 */
export function isExportKey(value: unknown): value is string {
  return typeof value === 'string' && EXPORT_KEY_PATTERN.test(value)
}

/** `generateExportKey` 的随机源端口：返回恰好 `length` 字节的 CSPRNG 输出。 */
export type ExportKeyRandomSource = (length: number) => Uint8Array

/**
 * 客户端本地生成 `exportKey`（64B CSPRNG → base64url 86 字符）：所有非 OPAQUE 登录成功后统一调用
 * （与 OPAQUE `finishOpaqueLogin().exportKey` 同格式 / 同消费路径）。
 * 缺省用 `globalThis.crypto.getRandomValues`；**绝不回落 `Math.random`**——CSPRNG 不可用直接抛错
 * （fail-closed）。miniapp 无同步 WebCrypto 时由调用方传入由 `wx.getRandomValues` 预取池填充的随机源。
 */
export function generateExportKey(randomSource?: ExportKeyRandomSource): string {
  if (randomSource !== undefined) {
    const provided = randomSource(EXPORT_KEY_BYTES)
    if (!(provided instanceof Uint8Array) || provided.length !== EXPORT_KEY_BYTES) {
      throw new RangeError(
        `[sign-sdk] exportKey random source must return exactly ${EXPORT_KEY_BYTES} bytes`,
      )
    }
    return bytesToBase64Url(provided)
  }

  const cryptoApi = globalThis.crypto
  if (cryptoApi === undefined || typeof cryptoApi.getRandomValues !== 'function') {
    throw new Error('[sign-sdk] generateExportKey requires a CSPRNG (crypto.getRandomValues)')
  }
  const bytes = new Uint8Array(EXPORT_KEY_BYTES)
  cryptoApi.getRandomValues(bytes)
  return bytesToBase64Url(bytes)
}

/** `deriveExportKeySubkey` 的用途 + 绑定上下文（全部参与 HKDF 域分离；字段不得含 `:`）。 */
export interface ExportKeySubkeyContext {
  /** 用途域（必填；如 `session-payload` / `local-vault`）。 */
  purpose: string
  /** 会话上下文（如 AT `sid`）；提供时参与 info → per-session 子密钥。 */
  sessionId?: string
  /** 账号域 / 账号 / 设备绑定因子（未来本地 KEK 等）；参与 salt。 */
  realm?: string
  userId?: string
  deviceId?: string
}

function assertNoColon(label: string, value: string | undefined): string {
  if (value === undefined) return ''
  if (value.includes(':')) {
    throw new RangeError(`[sign-sdk] ${label} must not contain ":"`)
  }
  return value
}

/**
 * 通用子密钥派生（HKDF-SHA256；两种 exportKey 来源共用，无来源特判）：
 * ikm=decode(exportKey)；salt="walnut:export-key:"+realm+":"+userId+":"+deviceId；
 * info="walnut:export-key-subkey:v1:"+purpose+":"+sessionId；输出 32B base64url。
 * 会话内用 `{ purpose, sessionId }`；未来本地 KEK 用 `{ purpose, realm, userId, deviceId }`。
 */
export function deriveExportKeySubkey(exportKey: string, context: ExportKeySubkeyContext): string {
  if (!isExportKey(exportKey)) {
    throw new RangeError('[sign-sdk] exportKey must be 64-byte base64url (86 chars)')
  }
  const purpose = context.purpose
  if (
    typeof purpose !== 'string' ||
    purpose === '' ||
    purpose.length > MAX_PURPOSE_LENGTH ||
    purpose.includes(':')
  ) {
    throw new RangeError('[sign-sdk] deriveExportKeySubkey requires a valid purpose (no ":")')
  }
  const realm = assertNoColon('realm', context.realm)
  const userId = assertNoColon('userId', context.userId)
  const deviceId = assertNoColon('deviceId', context.deviceId)
  const sessionId = assertNoColon('sessionId', context.sessionId)

  const salt = utf8Bytes(`walnut:export-key:${realm}:${userId}:${deviceId}`)
  const info = utf8Bytes(`walnut:export-key-subkey:v1:${purpose}:${sessionId}`)
  const derived = hkdfSha256(base64ToBytes(exportKey), salt, info, EXPORT_KEY_SUBKEY_BYTES)
  return bytesToBase64Url(derived)
}

/**
 * 桌面设备密钥原语（ADR 0042 Decision 4 / 计划 §4.5–§4.6）。
 *
 * Ed25519（Node `crypto` 原生）纯函数 + `safeStorage` 加密落盘：私钥只以密文形式存在
 * `userData/device-key.json`，签名域固定 `DESKTOP_APPROVE_SIGN_CONTEXT`。
 * Linux `basic_text` 后端（或 `unknown` 未就绪）**禁用设备登录**，不静默写明文。
 * 本文件**不 import electron**：`safeStorage` 由主进程以结构类型传入，便于单测。
 * LINK: apps/docs/src/zh-CN/content/adr/0042-desktop-quick-login-fixed-port-device-key.md
 */

import type { IWalnutAdminDesktopApprovePayload } from '@walnut/contract/desktop'
import type { KeyObject } from 'node:crypto'
import { Buffer } from 'node:buffer'
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
} from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import process from 'node:process'
import {
  DESKTOP_APPROVE_SIGN_CONTEXT,
  DESKTOP_DEVICE_KEY_ALG,
  DESKTOP_DEVICE_KEY_STORAGE,
} from '@walnut/contract/desktop'

/** 私钥密文文件的固定文件名（userData 下）。 */
export const DEVICE_KEY_FILE_NAME = 'device-key.json'

/** 落盘信封的版本；字段集变化时递增，读到不认识的版本按损坏处理（fail-closed）。 */
export const DEVICE_KEY_FILE_VERSION = 1

/** keyId 的字符数：sha256 摘要的 base64url 前段（16 字符 ≈ 96 bit）。 */
export const DEVICE_KEY_ID_LENGTH = 16

/** 与深链解析器的上限一致：换行分隔载荷里的 intent / challenge 不能任意长。 */
export const DEVICE_APPROVE_MAX_INTENT_LENGTH = 128
export const DEVICE_APPROVE_MAX_CHALLENGE_LENGTH = 128

const BASE64URL_PATTERN = /^[\w-]+$/

/** 设备密钥不可用 / 文件损坏 / 载荷非法的机器可读分类。 */
export const DeviceKeyErrorCode = {
  /** safeStorage 不可用（含 Linux `basic_text`）：设备登录必须禁用。 */
  UNAVAILABLE: 'device-key-unavailable',
  /** 文件存在但无法解析 / 解密。 */
  CORRUPT: 'device-key-corrupt',
  /** 信封里的公钥 / keyId 与私钥推导结果不一致（疑似篡改）。 */
  INTEGRITY: 'device-key-integrity',
  /** 签名 / 验签入参不合法。 */
  INVALID_PAYLOAD: 'device-key-invalid-payload',
} as const

export type IDeviceKeyErrorCode = (typeof DeviceKeyErrorCode)[keyof typeof DeviceKeyErrorCode]

export class DeviceKeyError extends Error {
  readonly code: IDeviceKeyErrorCode

  constructor(code: IDeviceKeyErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'DeviceKeyError'
    this.code = code
  }
}

/**
 * Electron `safeStorage` 的结构类型（只列本模块用到的能力）。
 * 不 import electron：单测用替身即可，主进程传真实实现。
 */
export interface SafeStorageLike {
  isEncryptionAvailable: () => boolean
  /** 仅 Linux 有意义；其它平台可能不存在。 */
  getSelectedStorageBackend?: () => string
  encryptString: (plainText: string) => Buffer
  decryptString: (encrypted: Buffer) => string
}

export type DeviceKeyUnavailableReason =
  | 'linux-basic-text'
  | 'linux-backend-unknown'
  | 'encryption-unavailable'

export interface SafeStorageStatus {
  usable: boolean
  backend?: string
  reason?: DeviceKeyUnavailableReason
}

/**
 * 纯判定：这台机器能否安全地存设备私钥。
 *
 * Linux 必须在 `app.ready` 之后调用（`unknown` 表示尚未就绪，按不可用处理）；
 * `basic_text` 是明文等价后端，**默认禁用**而不是降级落明文（ADR 0042 / 计划 §4.5）。
 */
export function inspectSafeStorage(
  safeStorage: SafeStorageLike,
  platform: NodeJS.Platform = process.platform,
): SafeStorageStatus {
  // getSelectedStorageBackend 只在 Linux 有意义；其它平台调用既无定义也可能无实现
  const backend = platform === 'linux' ? safeStorage.getSelectedStorageBackend?.() : undefined

  if (platform === 'linux') {
    if (backend === 'basic_text') {
      return { usable: false, backend, reason: 'linux-basic-text' }
    }
    if (backend === undefined || backend === '' || backend === 'unknown') {
      return { usable: false, backend: backend ?? 'unknown', reason: 'linux-backend-unknown' }
    }
  }

  if (!safeStorage.isEncryptionAvailable()) {
    return { usable: false, backend, reason: 'encryption-unavailable' }
  }

  return { usable: true, backend }
}

/** 不安全时抛出明确错误；调用方据此禁用设备登录并提示改用其它登录方式。 */
export function assertSafeStorageUsable(
  safeStorage: SafeStorageLike,
  platform: NodeJS.Platform = process.platform,
): void {
  const status = inspectSafeStorage(safeStorage, platform)
  if (status.usable) return

  const detail =
    status.reason === 'linux-basic-text'
      ? 'Linux safeStorage 后端是 basic_text（明文等价），设备登录已禁用'
      : status.reason === 'linux-backend-unknown'
        ? 'Linux safeStorage 后端尚未就绪（unknown），设备登录已禁用'
        : 'safeStorage 加密不可用，设备登录已禁用'

  throw new DeviceKeyError(
    DeviceKeyErrorCode.UNAVAILABLE,
    `${detail}（backend=${status.backend ?? 'unknown'}）；请改用密码 / OTP / 扫码等其它登录方式`,
  )
}

/** 把 base64url 严格解码成固定字节数；格式或长度不符按非法载荷拒绝。 */
function decodeBase64Url(value: string, expectedBytes: number, label: string): Buffer {
  if (!BASE64URL_PATTERN.test(value)) {
    throw new DeviceKeyError(DeviceKeyErrorCode.INVALID_PAYLOAD, `${label} 不是合法的 base64url`)
  }
  const decoded = Buffer.from(value, 'base64url')
  if (decoded.length !== expectedBytes) {
    throw new DeviceKeyError(
      DeviceKeyErrorCode.INVALID_PAYLOAD,
      `${label} 长度应为 ${expectedBytes} 字节（实际 ${decoded.length}）`,
    )
  }
  return decoded
}

/** 公钥的 wire 格式：Ed25519 原始 32 字节的 base64url（无 padding）。 */
export function exportDevicePublicKey(publicKey: KeyObject): string {
  if (publicKey.type !== 'public' || publicKey.asymmetricKeyType !== 'ed25519') {
    throw new DeviceKeyError(DeviceKeyErrorCode.INVALID_PAYLOAD, '公钥必须是 Ed25519 public key')
  }
  const jwk = publicKey.export({ format: 'jwk' }) as { kty?: string; crv?: string; x?: string }
  if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.x !== 'string') {
    throw new DeviceKeyError(DeviceKeyErrorCode.INVALID_PAYLOAD, 'Ed25519 公钥导出失败')
  }
  // 再解一次，保证导出物就是 32 字节原始公钥（不把 DER / PEM 混进 wire 格式）
  decodeBase64Url(jwk.x, 32, 'publicKey')
  return jwk.x
}

/** 从 wire 格式（base64url 原始 32 字节）导入公钥。 */
export function importDevicePublicKey(publicKey: string): KeyObject {
  const raw = decodeBase64Url(publicKey, 32, 'publicKey')
  return createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') },
    format: 'jwk',
  })
}

/**
 * `keyId = base64url(sha256(rawPublicKey))` 前 16 字符（ADR 0042 Decision 4）。
 * 摘要对象是原始字节，不是 base64url 字符串；keyId 可公开（注册 / 日志 / 展示）。
 */
export function computeDeviceKeyId(publicKey: string): string {
  const raw = decodeBase64Url(publicKey, 32, 'publicKey')
  return createHash('sha256').update(raw).digest('base64url').slice(0, DEVICE_KEY_ID_LENGTH)
}

export interface GeneratedDeviceKey {
  /** 私钥只留在主进程内存；调用方不得写日志 / 传给 renderer */
  privateKey: KeyObject
  /** base64url 原始 32 字节 */
  publicKey: string
  keyId: string
}

export function generateDeviceKey(): GeneratedDeviceKey {
  const pair = generateKeyPairSync('ed25519')
  const publicKey = exportDevicePublicKey(pair.publicKey)
  return { privateKey: pair.privateKey, publicKey, keyId: computeDeviceKeyId(publicKey) }
}

/** 私钥序列化（PKCS#8 DER → base64）；只作为 `safeStorage.encryptString` 的入参。 */
export function serializeDevicePrivateKey(privateKey: KeyObject): string {
  if (privateKey.type !== 'private' || privateKey.asymmetricKeyType !== 'ed25519') {
    throw new DeviceKeyError(DeviceKeyErrorCode.INVALID_PAYLOAD, '私钥必须是 Ed25519 private key')
  }
  return privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
}

/** 从加密文件解出的序列化私钥重建 KeyObject。 */
export function parseDevicePrivateKey(serialized: string): KeyObject {
  const der = Buffer.from(serialized, 'base64')
  if (der.length === 0) {
    throw new DeviceKeyError(DeviceKeyErrorCode.CORRUPT, '私钥密文解出的内容为空')
  }
  const privateKey = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new DeviceKeyError(DeviceKeyErrorCode.CORRUPT, '设备私钥不是 Ed25519')
  }
  return privateKey
}

function assertApproveField(
  value: unknown,
  label: string,
  maxLength: number,
): asserts value is string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new DeviceKeyError(DeviceKeyErrorCode.INVALID_PAYLOAD, `${label} 不能为空`)
  }
  if (value.length > maxLength) {
    throw new DeviceKeyError(DeviceKeyErrorCode.INVALID_PAYLOAD, `${label} 超过 ${maxLength} 字符`)
  }
  // 换行会破坏「一行一字段」的签名载荷结构，必须拒绝而不是转义
  if (value.includes('\n') || value.includes('\r')) {
    throw new DeviceKeyError(DeviceKeyErrorCode.INVALID_PAYLOAD, `${label} 不能包含换行`)
  }
}

/**
 * 批准签名的被签文本（ADR 0042 Decision 4）：
 * `context\n<intentId>\n<challenge>\n<decision>\n<issuedAt>`（无尾随换行）。
 */
export function buildDeviceApproveText(payload: IWalnutAdminDesktopApprovePayload): string {
  assertApproveField(payload.intentId, 'intentId', DEVICE_APPROVE_MAX_INTENT_LENGTH)
  assertApproveField(payload.challenge, 'challenge', DEVICE_APPROVE_MAX_CHALLENGE_LENGTH)
  if (payload.decision !== 'approve' && payload.decision !== 'deny') {
    throw new DeviceKeyError(DeviceKeyErrorCode.INVALID_PAYLOAD, 'decision 必须是 approve / deny')
  }
  if (!Number.isSafeInteger(payload.issuedAt) || payload.issuedAt <= 0) {
    throw new DeviceKeyError(DeviceKeyErrorCode.INVALID_PAYLOAD, 'issuedAt 必须是正的 epoch ms')
  }

  return [
    DESKTOP_APPROVE_SIGN_CONTEXT,
    payload.intentId,
    payload.challenge,
    payload.decision,
    String(payload.issuedAt),
  ].join('\n')
}

/** 对已构造好的载荷签名，返回 base64url(Ed25519)。 */
export function signDeviceApproveText(privateKey: KeyObject, payloadText: string): string {
  return sign(null, Buffer.from(payloadText, 'utf8'), privateKey).toString('base64url')
}

/** 验签；任何格式 / 密钥 / 签名错误都返回 false（fail-closed，不抛给调用方）。 */
export function verifyDeviceApproveText(
  publicKey: string,
  payloadText: string,
  signature: string,
): boolean {
  try {
    const key = importDevicePublicKey(publicKey)
    const rawSignature = decodeBase64Url(signature, 64, 'signature')
    return verify(null, Buffer.from(payloadText, 'utf8'), key, rawSignature)
  } catch {
    return false
  }
}

export function signDeviceApprove(
  privateKey: KeyObject,
  payload: IWalnutAdminDesktopApprovePayload,
): string {
  return signDeviceApproveText(privateKey, buildDeviceApproveText(payload))
}

export function verifyDeviceApprove(
  publicKey: string,
  payload: IWalnutAdminDesktopApprovePayload,
  signature: string,
): boolean {
  return verifyDeviceApproveText(publicKey, buildDeviceApproveText(payload), signature)
}

/** 落盘信封 —— 只有 `encryptedPrivateKey` 是密文；其余字段可公开。 */
export interface DeviceKeyFile {
  version: typeof DEVICE_KEY_FILE_VERSION
  alg: typeof DESKTOP_DEVICE_KEY_ALG
  storage: typeof DESKTOP_DEVICE_KEY_STORAGE
  keyId: string
  publicKey: string
  createdAt: number
  /** base64(safeStorage.encryptString(PKCS#8 DER base64)) */
  encryptedPrivateKey: string
}

/** 主进程内使用的设备密钥句柄；`privateKey` 不得越过主进程边界。 */
export interface DeviceKeyHandle {
  keyId: string
  publicKey: string
  alg: typeof DESKTOP_DEVICE_KEY_ALG
  storage: typeof DESKTOP_DEVICE_KEY_STORAGE
  createdAt: number
  privateKey: KeyObject
  filePath: string
}

export interface DeviceKeyStoreOptions {
  /** `app.getPath('userData')`；不要传 renderer 可控路径 */
  userDataDir: string
  safeStorage: SafeStorageLike
  platform?: NodeJS.Platform
  now?: () => number
  /** POSIX 文件权限，默认 0600；Windows 忽略（DPAPI + userData ACL，不承诺 0600）。 */
  fileMode?: number
}

export function getDeviceKeyFilePath(userDataDir: string): string {
  return resolve(userDataDir, DEVICE_KEY_FILE_NAME)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseDeviceKeyFile(raw: string): DeviceKeyFile {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new DeviceKeyError(DeviceKeyErrorCode.CORRUPT, '设备密钥文件不是合法 JSON', {
      cause: error,
    })
  }

  if (!isRecord(parsed)) {
    throw new DeviceKeyError(DeviceKeyErrorCode.CORRUPT, '设备密钥文件结构非法')
  }
  if (parsed.version !== DEVICE_KEY_FILE_VERSION) {
    throw new DeviceKeyError(
      DeviceKeyErrorCode.CORRUPT,
      `设备密钥文件版本不受支持：${String(parsed.version)}`,
    )
  }
  if (parsed.alg !== DESKTOP_DEVICE_KEY_ALG) {
    throw new DeviceKeyError(DeviceKeyErrorCode.CORRUPT, '设备密钥算法不受支持')
  }
  if (parsed.storage !== DESKTOP_DEVICE_KEY_STORAGE) {
    throw new DeviceKeyError(DeviceKeyErrorCode.CORRUPT, '设备密钥存储标识不受支持')
  }
  if (typeof parsed.keyId !== 'string' || parsed.keyId.length !== DEVICE_KEY_ID_LENGTH) {
    throw new DeviceKeyError(DeviceKeyErrorCode.CORRUPT, '设备密钥 keyId 非法')
  }
  if (typeof parsed.publicKey !== 'string') {
    throw new DeviceKeyError(DeviceKeyErrorCode.CORRUPT, '设备密钥 publicKey 非法')
  }
  if (typeof parsed.createdAt !== 'number' || !Number.isSafeInteger(parsed.createdAt)) {
    throw new DeviceKeyError(DeviceKeyErrorCode.CORRUPT, '设备密钥 createdAt 非法')
  }
  if (
    typeof parsed.encryptedPrivateKey !== 'string' ||
    !BASE64URL_PATTERN.test(parsed.encryptedPrivateKey)
  ) {
    throw new DeviceKeyError(DeviceKeyErrorCode.CORRUPT, '设备私钥密文非法')
  }

  // 公钥格式在解密前先验：坏文件不进入解密路径
  decodeBase64Url(parsed.publicKey, 32, 'publicKey')

  return parsed as unknown as DeviceKeyFile
}

async function writeDeviceKeyFile(
  filePath: string,
  file: DeviceKeyFile,
  options: DeviceKeyStoreOptions,
): Promise<void> {
  const platform = options.platform ?? process.platform
  const mode = options.fileMode ?? 0o600
  const tempPath = `${filePath}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`

  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  try {
    await writeFile(tempPath, `${JSON.stringify(file, null, 2)}\n`, { mode })
    // Windows 的 mode 不生效；也不把它描述成 POSIX 0600（DPAPI + userData ACL 是另一层）
    if (platform !== 'win32') {
      await chmod(tempPath, mode)
    }
    await rename(tempPath, filePath)
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    throw new DeviceKeyError(DeviceKeyErrorCode.CORRUPT, '设备密钥文件写入失败', { cause: error })
  }
}

function toHandle(filePath: string, file: DeviceKeyFile, privateKey: KeyObject): DeviceKeyHandle {
  return {
    keyId: file.keyId,
    publicKey: file.publicKey,
    alg: file.alg,
    storage: file.storage,
    createdAt: file.createdAt,
    privateKey,
    filePath,
  }
}

/**
 * 读取并解密设备密钥；文件不存在返回 null（由调用方决定生成或禁用），
 * 其它失败（safeStorage 不可用 / 文件损坏 / 公私钥不一致）一律抛错，不静默重建身份。
 */
export async function readDeviceKey(
  options: DeviceKeyStoreOptions,
): Promise<DeviceKeyHandle | null> {
  const platform = options.platform ?? process.platform
  // safeStorage 不可用时连读都不做：解密路径本身就不该被打开
  assertSafeStorageUsable(options.safeStorage, platform)

  const filePath = getDeviceKeyFilePath(options.userDataDir)
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }
    throw new DeviceKeyError(DeviceKeyErrorCode.CORRUPT, '设备密钥文件读取失败', { cause: error })
  }

  const file = parseDeviceKeyFile(raw)

  let serializedPrivateKey: string
  try {
    serializedPrivateKey = options.safeStorage.decryptString(
      Buffer.from(file.encryptedPrivateKey, 'base64url'),
    )
  } catch (error) {
    throw new DeviceKeyError(DeviceKeyErrorCode.CORRUPT, '设备私钥解密失败', { cause: error })
  }

  const privateKey = parseDevicePrivateKey(serializedPrivateKey)
  const derivedPublicKey = exportDevicePublicKey(createPublicKey(privateKey))
  const derivedKeyId = computeDeviceKeyId(derivedPublicKey)

  // 信封里的公开字段必须与私钥推导结果一致：不一致说明文件被改过（公私钥调包）
  if (derivedPublicKey !== file.publicKey || derivedKeyId !== file.keyId) {
    throw new DeviceKeyError(
      DeviceKeyErrorCode.INTEGRITY,
      '设备密钥文件完整性校验失败（publicKey / keyId 与私钥不一致）',
    )
  }

  return toHandle(filePath, file, privateKey)
}

/** 生成并持久化一把新设备密钥（会覆盖同路径旧文件；调用前应先用 readDeviceKey 判存在）。 */
export async function createDeviceKey(options: DeviceKeyStoreOptions): Promise<DeviceKeyHandle> {
  const platform = options.platform ?? process.platform
  assertSafeStorageUsable(options.safeStorage, platform)

  const generated = generateDeviceKey()
  const serializedPrivateKey = serializeDevicePrivateKey(generated.privateKey)
  const encrypted = options.safeStorage.encryptString(serializedPrivateKey)

  if (!Buffer.isBuffer(encrypted) || encrypted.length === 0) {
    throw new DeviceKeyError(DeviceKeyErrorCode.UNAVAILABLE, 'safeStorage 未返回有效密文')
  }
  // 防御性检查：密文里不应出现明文私钥（basic_text 之类的伪加密后端）
  if (encrypted.includes(Buffer.from(serializedPrivateKey, 'utf8'))) {
    throw new DeviceKeyError(
      DeviceKeyErrorCode.UNAVAILABLE,
      'safeStorage 返回的内容包含明文私钥，设备登录已禁用',
    )
  }

  const file: DeviceKeyFile = {
    version: DEVICE_KEY_FILE_VERSION,
    alg: DESKTOP_DEVICE_KEY_ALG,
    storage: DESKTOP_DEVICE_KEY_STORAGE,
    keyId: generated.keyId,
    publicKey: generated.publicKey,
    createdAt: (options.now ?? Date.now)(),
    encryptedPrivateKey: encrypted.toString('base64url'),
  }

  const filePath = getDeviceKeyFilePath(options.userDataDir)
  await writeDeviceKeyFile(filePath, file, options)

  return toHandle(filePath, file, generated.privateKey)
}

/**
 * 读取现有密钥，不存在则生成一把。
 * `created` 供接线批决定是否需要注册；注册失败时不要静默换钥。
 */
export async function loadOrCreateDeviceKey(
  options: DeviceKeyStoreOptions,
): Promise<{ handle: DeviceKeyHandle; created: boolean }> {
  const existing = await readDeviceKey(options)
  if (existing !== null) {
    return { handle: existing, created: false }
  }
  const handle = await createDeviceKey(options)
  return { handle, created: true }
}

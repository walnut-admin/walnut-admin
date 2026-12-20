import { SIGN_V3_PREAUTH_KID_PATTERN } from '@walnut/contract'

/**
 * Web 设备级 pre-auth P-256 记录模型 / 结构校验（无 IDB 依赖：admin `preauth-crypto.ts` 与
 * server 定向 spec 亦可直接消费；槽位实现见 `./index.ts`）。
 */

export const PREAUTH_KEY_STORAGE_PREFIX = 'preauth-p256-v1:'
export const PREAUTH_KEY_VERSION = 1
/** 本地 GC 提示（与服务端 pre-auth key TTL 30d 对齐；不是授权依据）。 */
export const PREAUTH_KEY_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const PREAUTH_KEY_ALG = 'ES256' as const

export interface StoredPreAuthKeyRecord {
  v: typeof PREAUTH_KEY_VERSION
  deviceId: string
  /** `pk1-` + 16 base64url（与 SPKI 指纹绑定） */
  kid: string
  alg: typeof PREAUTH_KEY_ALG
  /** base64url(SPKI DER)（公开） */
  spki: string
  /** sha256(SPKI DER) 64 位小写 hex */
  fp: string
  /**
   * 平台不透明私钥句柄（`@walnut/crypto-sdk/p256` 的 `P256PrivateKeyHandle`：内嵌
   * `extractable:false` 的 CryptoKey；也接受裸 non-extractable CryptoKey）。同 session-key-sdk 的
   * `material` 约定，不导出、不检查内部实现以外字段。
   */
  material: unknown
  createdAt: number
  expiresAt: number
}

interface EcKeyAlgorithmLike {
  name?: string
  namedCurve?: string
}

function isNonExtractableP256PrivateMaterial(material: unknown): boolean {
  if (typeof material !== 'object' || material === null) return false
  const value = material as {
    type?: unknown
    extractable?: unknown
    key?: unknown
    algorithm?: unknown
    usages?: unknown
  }
  if (value.type !== 'private') return false
  const nested = typeof value.key === 'object' && value.key !== null ? value.key : undefined
  if (
    value.extractable !== false &&
    (nested as { extractable?: unknown } | undefined)?.extractable !== false
  ) {
    return false
  }
  const algorithm = ((nested as { algorithm?: unknown } | undefined)?.algorithm ??
    value.algorithm) as EcKeyAlgorithmLike | undefined
  if (algorithm !== undefined && (algorithm.name !== 'ECDSA' || algorithm.namedCurve !== 'P-256')) {
    return false
  }
  const usages = (nested as { usages?: unknown } | undefined)?.usages ?? value.usages
  if (Array.isArray(usages) && !usages.includes('sign')) return false
  return true
}

/** 结构校验（不验 SPKI/指纹派生；由 admin `preauth-crypto.ts` 做事实一致性校验）。 */
export function isValidStoredPreAuthKeyRecord(
  value: unknown,
  deviceId?: string,
): value is StoredPreAuthKeyRecord {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Partial<StoredPreAuthKeyRecord>
  if (record.v !== PREAUTH_KEY_VERSION) return false
  if (typeof record.deviceId !== 'string' || record.deviceId === '') return false
  if (deviceId !== undefined && record.deviceId !== deviceId) return false
  if (typeof record.kid !== 'string' || !SIGN_V3_PREAUTH_KID_PATTERN.test(record.kid)) return false
  if (record.alg !== PREAUTH_KEY_ALG) return false
  if (typeof record.spki !== 'string' || record.spki === '') return false
  if (typeof record.fp !== 'string' || !/^[0-9a-f]{64}$/.test(record.fp)) return false
  if (!Number.isFinite(record.createdAt) || !Number.isFinite(record.expiresAt)) return false
  if ((record.expiresAt as number) <= (record.createdAt as number)) return false
  return isNonExtractableP256PrivateMaterial(record.material)
}

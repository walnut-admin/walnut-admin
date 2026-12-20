import type { StoredPreAuthKeyRecord } from '@walnut/client/persistent/preauth-key/record'
import type { P256PrivateKeyInput, P256Provider } from '@walnut/crypto-sdk/p256'
import type { SessionKeySignInput } from '@walnut/session-key-sdk'
import {
  isValidStoredPreAuthKeyRecord,
  PREAUTH_KEY_ALG,
  PREAUTH_KEY_TTL_MS,
  PREAUTH_KEY_VERSION,
} from '@walnut/client/persistent/preauth-key/record'
import { createP256Provider } from '@walnut/crypto-sdk/p256'
import { generateNonce } from '@walnut/sign-sdk/nonce'
import {
  buildPreAuthKeyPopRaw,
  buildSignV3PreRequestHeaders,
  preAuthKeyFingerprint,
  preAuthKeyKidForSpki,
  prepareSignV3PreRequest,
} from '@walnut/sign-sdk/protocol'

/**
 * 设备级 pre-auth P-256（`pk1-` / `v3-pre`）纯密码学与签名适配（无 store / 无 @/ 别名依赖）：
 * 生成 non-extractable key、记录事实一致性校验、登记 PoP 签名、v3-pre 请求签名。
 * 生命周期 / 持久化在 `preauth-key.ts`，登记编排在 `app-security.ts`；canonical / PoP 原文只来自
 * `@walnut/sign-sdk/protocol`（不复制）。LINK: v3-pre-auth-design.md §5.3–5.4
 */

/** 记录是否可用于签名/登记：结构 + SPKI 派生 kid/fp 一致 + 未过本地 TTL。 */
export function isUsablePreAuthKeyRecord(
  value: unknown,
  deviceId: string,
  now: number,
): value is StoredPreAuthKeyRecord {
  if (!isValidStoredPreAuthKeyRecord(value, deviceId)) return false
  if (value.expiresAt <= now) return false
  try {
    return (
      preAuthKeyKidForSpki(value.spki) === value.kid &&
      preAuthKeyFingerprint(value.spki) === value.fp
    )
  } catch {
    return false
  }
}

export interface PreAuthKeyGenerationOptions {
  provider?: P256Provider
  now?: number
  ttlMs?: number
}

/**
 * 生成一把新的设备 pre-auth P-256 key（`extractable:false`）并返回待持久化记录。
 * `kid` 用 `pk1-` 派生（provider 自带 kid 是 `sk1-` 域，不复用）；`material` 为不可导出句柄。
 */
export async function generatePreAuthKeyRecord(
  deviceId: string,
  options: PreAuthKeyGenerationOptions = {},
): Promise<StoredPreAuthKeyRecord> {
  if (typeof deviceId !== 'string' || deviceId === '')
    throw new Error('[preauth] deviceId required')
  const provider = options.provider ?? createP256Provider()
  const pair = await provider.generateKeyPair({ extractablePrivate: false })
  const privateHandle = pair.privateKey as unknown as { extractable?: unknown } | undefined
  if (
    privateHandle === undefined ||
    privateHandle === null ||
    privateHandle.extractable !== false
  ) {
    throw new Error('[preauth] p256 keygen did not return a non-extractable private key')
  }
  const spki = pair.spki
  const kid = preAuthKeyKidForSpki(spki)
  const fp = preAuthKeyFingerprint(spki)
  const now = options.now ?? Date.now()
  const ttlMs = options.ttlMs ?? PREAUTH_KEY_TTL_MS
  return {
    v: PREAUTH_KEY_VERSION,
    deviceId,
    kid,
    alg: PREAUTH_KEY_ALG,
    spki,
    fp,
    material: pair.privateKey,
    createdAt: now,
    expiresAt: now + ttlMs,
  }
}

export interface PreAuthKeyPopInput {
  kid: string
  fp: string
  material: unknown
  deviceId: string
  challengeId: string
  /** 设备 RSA 私钥解出的明文 nonce（base64url） */
  nonce: string
  issuedAt: number
  expiresAt: number
  provider?: P256Provider
}

/** 对 `walnut-preauth-key-pop-v1` 原文做 ES256 签名（base64url 64B r||s，86 字符）。 */
export async function signPreAuthKeyPop(input: PreAuthKeyPopInput): Promise<string> {
  const raw = buildPreAuthKeyPopRaw({
    purpose: 'register',
    deviceId: input.deviceId,
    kid: input.kid,
    alg: 'ES256',
    spkiSha256Hex: input.fp,
    challengeId: input.challengeId,
    nonce: input.nonce,
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
  })
  const provider = input.provider ?? createP256Provider()
  const signature = await provider.sign({
    privateKey: input.material as P256PrivateKeyInput,
    message: raw,
  })
  if (typeof signature !== 'string' || !/^[\w-]{86}$/.test(signature)) {
    throw new Error('[preauth] invalid pre-auth PoP signature')
  }
  return signature
}

export interface AdminPreAuthRequestSignerOptions {
  /** 当前设备 deviceId（服务端签名 DEVICE_ID cookie 原值；由组合根从 device store 读取）。 */
  getDeviceId: () => string | null
  /** 读取本地 pre-auth key（返回未知值；由本模块校验）。 */
  loadKey: (deviceId: string) => Promise<unknown>
  /** 进入 canonical 的 UA（admin/desktop 实际 navigator.userAgent）。 */
  getUa?: () => string
  now?: () => number
  nonce?: () => string
  provider?: P256Provider
}

export interface AdminPreAuthRequestSigner {
  /** 成功返回 v3-pre 四头；无 deviceId / 无可用 key / 无 WebCrypto → null（调用方回 v2）。 */
  sign: (input: SessionKeySignInput) => Promise<Record<string, string> | null>
}

/** 每次调用新 timestamp + nonce；只返回 4 个签名头（不篡改 wire 请求）。 */
export function createPreAuthRequestSigner(
  options: AdminPreAuthRequestSignerOptions,
): AdminPreAuthRequestSigner {
  const clock = options.now ?? Date.now
  const makeNonce = options.nonce ?? generateNonce
  const uaOf = options.getUa ?? (() => navigator.userAgent)
  return {
    async sign(input: SessionKeySignInput): Promise<Record<string, string> | null> {
      const deviceId = options.getDeviceId()
      if (typeof deviceId !== 'string' || deviceId === '') return null

      let raw: unknown
      try {
        raw = await options.loadKey(deviceId)
      } catch {
        return null
      }
      const now = clock()
      if (!isUsablePreAuthKeyRecord(raw, deviceId, now)) return null

      let provider: P256Provider
      try {
        provider = options.provider ?? createP256Provider()
      } catch {
        return null
      }

      const timestamp = input.now ?? now
      const nonce = input.nonce ?? makeNonce()
      const ua = input.ua ?? uaOf()
      const wireBodyPart =
        input.wireBody !== undefined
          ? { wireBody: input.wireBody }
          : input.body !== undefined
            ? { body: input.body }
            : {}
      const prepared = prepareSignV3PreRequest(
        {
          method: input.method,
          path: input.path,
          ...(input.query === undefined ? {} : { query: input.query }),
          ...wireBodyPart,
          ...(input.headers === undefined ? {} : { headers: input.headers }),
        },
        { timestamp, nonce, kid: raw.kid, deviceId },
        ua,
      )
      const signature = await provider.sign({
        privateKey: raw.material as P256PrivateKeyInput,
        message: prepared.raw,
      })
      const headers = buildSignV3PreRequestHeaders(prepared, signature)
      return {
        'X-Sign-Version': headers['X-Sign-Version'],
        'X-Sign': headers['X-Sign'],
        'X-Timestamp': headers['X-Timestamp'],
        'X-Nonce': headers['X-Nonce'],
      }
    },
  }
}

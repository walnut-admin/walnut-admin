import { Buffer } from 'node:buffer'
import {
  constants,
  createHash,
  createPublicKey,
  publicEncrypt,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'

/**
 * `/security/sign/initial` 持有证明（PoP）原语（R2，用户拍板方案 A）。
 * 用 **RSA-OAEP-SHA256 挑战-响应**（不是 PSS/PKCS1 签名）：Web/Desktop 设备私钥是 WebCrypto
 * non-extractable RSA-OAEP（只能 encrypt/decrypt，不能改做 RSASSA）；解出「提交公钥加密的随机
 * nonce」= 持有能打开 `/sign/aes-key` 信封的同一把私钥，纯 JS fallback 也只需 RSA-OAEP 解密。
 * 边界（R2-B）：绑定 deviceId + 新旧公钥指纹 + force、GETDEL 一次性、TTL 120s。`force` 覆盖
 * 已登记且不同的公钥时，同一份 challenge 还带旧公钥密文 `previousChallenge`：解出 `previousNonce`
 * 才证明同时持有旧私钥（拿到签名 cookie 者不能再用自己的 keypair 顶替）。首次 / 同钥不要求旧 proof；
 * 旧私钥丢失走 `POST /security/sign/reset`（已认证 + 高敏验证 / 重新登录证明）安全重置。
 */

/** challenge 记录 TTL（秒）：足够一次浏览器往返 + 网络抖动；过期即失效，客户端重取即可。 */
export const SIGN_INITIAL_CHALLENGE_TTL_SECONDS = 2 * 60

/** 随机 nonce 字节数（base64url 后 43 字符；RSA-OAEP-SHA256 明文上限 190 字节，充裕） */
export const SIGN_INITIAL_NONCE_BYTES = 32

/** challengeId 字节数（base64url 后 22 字符；不可猜、不可复用） */
export const SIGN_INITIAL_CHALLENGE_ID_BYTES = 16

/** 公钥形态校验：只接受 RSA SPKI PEM，模数 2048–4096（WebCrypto 生成的是 2048） */
export const SIGN_INITIAL_RSA_MIN_MODULUS_BITS = 2048
export const SIGN_INITIAL_RSA_MAX_MODULUS_BITS = 4096

/** 公钥 PEM 长度上限（2048 位 SPKI PEM ≈ 450 字节；4096 ≈ 800） */
export const SIGN_INITIAL_RSA_KEY_MAX_LENGTH = 8192

/** challengeId 形态：base64url，长度 16–64（16 字节 → 22 字符） */
const SIGN_INITIAL_CHALLENGE_ID_PATTERN = /^[\w-]{16,64}$/

export interface ISignInitialRsaPublicKey {
  /** 原样保留（就是后续 `encryptResponseValueWithClientRsaPubKey` 用的 PEM） */
  publicKeyPem: string
  /** `sha256(SPKI DER)` hex：等价公钥判定用（PEM 文本格式差异不算换钥） */
  fingerprint: string
}

/** challenge 记录（缓存 value；不落任何密钥明文） */
export interface ISignInitialChallengeRecord {
  deviceId: string
  pubkeyFingerprint: string
  force: boolean
  nonce: string
  issuedAt: number
  /** 本次 challenge 的过期时刻（ms）——与响应 `expiresAt` 同一值，供 pre-auth PoP 原文重建。 */
  expiresAt?: number
  /**
   * pre-auth B2：challenge 绑定的设备级 P-256 公钥（只有请求带 `preAuthKey` 时出现）。
   * 服务端在 initial 时核对提交的 P-256 材料与这里逐项一致，再验 P-256 PoP。
   */
  preAuth?: {
    kid: string
    alg: 'ES256'
    spki: string
    spkiSha256Hex: string
  }
  /**
   * R2-B：仅当 `force && 已登记旧公钥 && 旧公钥指纹 != 新公钥指纹` 时出现。
   * 旧公钥加密的 `previousNonce` 与旧公钥指纹一起绑定在这份一次性记录里 ——
   * 新/旧两份证明必须来自**同一个 challengeId**，`GETDEL` 一次性消费。
   */
  previous?: {
    pubkeyFingerprint: string
    nonce: string
  }
}

/**
 * 校验并归一化客户端提交的 RSA 公钥。非法返回 `null`（调用方转受控 40099）。
 * 拒绝：非 SPKI PEM / 私钥材料 / 非 RSA / 模数过小或过大 / 非标准公钥格式。
 */
export function parseSignInitialRsaPubKey(input: unknown): ISignInitialRsaPublicKey | null {
  if (typeof input !== 'string') return null

  const publicKeyPem = input.trim()
  if (
    publicKeyPem.length < 100 ||
    publicKeyPem.length > SIGN_INITIAL_RSA_KEY_MAX_LENGTH ||
    !publicKeyPem.startsWith('-----BEGIN PUBLIC KEY-----') ||
    !publicKeyPem.endsWith('-----END PUBLIC KEY-----') ||
    publicKeyPem.includes('PRIVATE KEY')
  ) {
    return null
  }

  try {
    const key = createPublicKey({ key: publicKeyPem, format: 'pem' })
    if (key.asymmetricKeyType !== 'rsa') return null

    const modulusBits = key.asymmetricKeyDetails?.modulusLength ?? 0
    if (
      modulusBits < SIGN_INITIAL_RSA_MIN_MODULUS_BITS ||
      modulusBits > SIGN_INITIAL_RSA_MAX_MODULUS_BITS
    ) {
      return null
    }

    // 只接受 e=65537（WebCrypto 生成口径）；e=3 之类的弱公钥一律拒绝。
    const publicExponent = key.asymmetricKeyDetails?.publicExponent
    if (publicExponent !== undefined && publicExponent !== 65537n) return null

    const publicKeyDer = key.export({ type: 'spki', format: 'der' })
    const fingerprint = createHash('sha256').update(publicKeyDer).digest('hex')

    return { publicKeyPem, fingerprint }
  } catch {
    return null
  }
}

/**
 * 已登记公钥的指纹（等价公钥判定）。缓存里旧数据若无法解析 → `null`（不能当作「同钥」）。
 */
export function signInitialKeyFingerprint(pem: string | null | undefined): string | null {
  if (typeof pem !== 'string') return null
  return parseSignInitialRsaPubKey(pem)?.fingerprint ?? null
}

export function generateSignInitialChallengeId(): string {
  return randomBytes(SIGN_INITIAL_CHALLENGE_ID_BYTES).toString('base64url')
}

export function generateSignInitialNonce(): string {
  return randomBytes(SIGN_INITIAL_NONCE_BYTES).toString('base64url')
}

export function isSignInitialChallengeId(value: unknown): value is string {
  return typeof value === 'string' && SIGN_INITIAL_CHALLENGE_ID_PATTERN.test(value)
}

/**
 * 用目标 RSA 公钥（SPKI PEM）加密 challenge 明文（RSA-OAEP-SHA256）。
 * 与 `/sign/aes-key` 响应信封同一套 RSA-OAEP-SHA256 口径（WebCrypto 互通）。
 */
export function encryptSignInitialChallenge(publicKeyPem: string, nonce: string): string {
  const ciphertext = publicEncrypt(
    {
      key: publicKeyPem,
      padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
    },
    Buffer.from(nonce, 'utf8'),
  )

  return ciphertext.toString('base64')
}

/** 常量时间比较（nonce 为服务端随机 32B base64url，长度不等直接 false 不泄露内容）。 */
export function signInitialNonceEquals(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false

  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')

  if (left.length !== right.length || left.length === 0) return false

  return timingSafeEqual(left, right)
}

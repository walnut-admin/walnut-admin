import { Buffer } from 'node:buffer'
import {
  constants,
  createDecipheriv,
  createHash,
  createHmac,
  generateKeyPairSync,
  hkdfSync,
  privateDecrypt,
  randomBytes,
} from 'node:crypto'

import type { CipherResponseEnvelope } from '@walnut/contract/crypto-wire'
import {
  buildSignV2Raw,
  SIGN_V2_EPOCH_MS,
  splitPathAndQuery,
  stripApiPrefix,
} from '@walnut/utils/sign-raw'

/**
 * 签名握手与 HMAC 计算的**客户端侧复刻**（API 级测试助手）。
 * 规则逐条对照服务端实现抄写，不 mock 服务端：
 * 请求签名只走 **v2**（`X-Sign-Version: 2` + `v2.<kid>.<hmac>`，canonical 由 `@walnut/utils/sign-raw` 的
 * `buildSignV2Raw` 共享真源产出）；v1 裸 64hex / 旧双因子派生已随 server legacy 删除；
 * 握手第二步的 aesKey 信封解密：对照 `libs/rsa/src/rsa.service.ts` 的 `encryptResponseValueWithClientRsaPubKey` —— 服务端用客户端 RSA 公钥（握手 initial 提交的）包一层一次性 AES-256-GCM（key|iv|tag 60 字节 blob，RSA-OAEP-SHA256），客户端用配套私钥还原；
 * CAP PoW 求解：对照 `@cap.js/server` 的 `prng`（fnv1a + xorshift32 → hex 串）与 `redeemChallenge` 的校验式 `sha256(salt + n).startsWith(target)` —— challenge 响应只给 `{c,s,d}` 参数，salt/target 由 token 确定性推导，客户端自算解。
 */

/** 与白名单兼容的真实浏览器 UA（security.guard 校验 os/browser 白名单，缺 UA 直接判 suspicious） */
export const WALNUT_TEST_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

export interface WalnutClientRsaKeyPair {
  publicKeyPem: string
  privateKeyPem: string
}

export function generateClientRsaKeyPair(): WalnutClientRsaKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  return { publicKeyPem: publicKey, privateKeyPem: privateKey }
}

/** 32 位十六进制 nonce（sign.guard 的 NONCE_REGEX） */
export function generateNonce(): string {
  return randomBytes(16).toString('hex')
}

/* -------------------------------------------------------------------------- */
/* Sign v2 测试侧复刻（与 `@walnut/utils/sign-raw` + 服务端 sign-v2.ts 同口径）    */
/* -------------------------------------------------------------------------- */

/** v2 的 body 文本（与 supertest / axios 的 JSON wire 一致：普通对象/数组 → JSON.stringify；字符串原样）。 */
export function signV2BodyText(body: unknown): string | null {
  if (body === undefined || body === null || body === '') return null
  return typeof body === 'string' ? body : JSON.stringify(body)
}

export function signV2BodySha256Hex(body: unknown): string {
  return createHash('sha256')
    .update(signV2BodyText(body) ?? '', 'utf8')
    .digest('hex')
}

/**
 * v2 请求签名 key（Node crypto 独立实现，不与服务端代码共享）：
 * - 已登录：HKDF(ikm=sha256(sessionKeyBytes), salt=UTF8(aesKey), info="walnut-reqsign-v2:req:<epoch>")
 * - 未登录：HKDF(ikm=sha256(UTF8(aesKey)), salt=UTF8(aesKey), info="...anon:req:<epoch>")
 */
export function deriveSignV2TestKey(
  sessionKeyBase64: string | null | undefined,
  aesKey: string,
  epoch: number,
): Buffer {
  const dual = typeof sessionKeyBase64 === 'string' && sessionKeyBase64 !== ''
  const info = dual ? `walnut-reqsign-v2:req:${epoch}` : `walnut-reqsign-v2:anon:req:${epoch}`
  if (dual) {
    const sessionKeyHash = createHash('sha256')
      .update(Buffer.from(sessionKeyBase64, 'base64'))
      .digest()
    return Buffer.from(
      hkdfSync(
        'sha256',
        sessionKeyHash,
        Buffer.from(aesKey, 'utf8'),
        Buffer.from(info, 'utf8'),
        32,
      ),
    )
  }
  const aesKeyBytes = Buffer.from(aesKey, 'utf8')
  const ikm = createHash('sha256').update(aesKeyBytes).digest()
  return Buffer.from(hkdfSync('sha256', ikm, aesKeyBytes, Buffer.from(info, 'utf8'), 32))
}

export function computeSignV2Sign(
  raw: string,
  sessionKeyBase64: string | null | undefined,
  aesKey: string,
  epoch: number,
): string {
  return createHmac('sha256', deriveSignV2TestKey(sessionKeyBase64, aesKey, epoch))
    .update(raw, 'utf8')
    .digest('hex')
}

export interface SignV2TestHeaders {
  headers: Record<string, string>
  raw: string
  epoch: number
  kid: string
}

/**
 * 手工构造 v2 签名头（API spec 负路径 / 自定义 UA / 指定 timestamp 用）。
 * `url` 传完整 URL（含 API 前缀与 query）；`ua` 必须与真正发出的 User-Agent 一致。
 */
export function buildSignV2TestHeaders(options: {
  method: string
  url: string
  body?: unknown
  sessionKey?: string | null
  aesKey: string
  timestamp?: number
  nonce?: string
  /**
   * 覆盖 kid / key 派生用的 epoch（默认 = floor(timestamp / 12h)）。
   * 只给「跨 epoch 白名单边界」用例：签名 key 与 canonical kid 都跟这个 epoch 走，
   * 这样「kid 不在服务端白名单」才是唯一拒绝原因（签名本身对该 kid 合法）。
   */
  epochOverride?: number
  ticketId?: string
  ua: string
  apiPrefix: string
  apiVersion: string | number
}): SignV2TestHeaders {
  const timestamp = options.timestamp ?? Date.now()
  const nonce = options.nonce ?? generateNonce()
  const routePath = stripApiPrefix(options.url, options.apiPrefix, options.apiVersion) || '/'
  const { path, query } = splitPathAndQuery(routePath)
  const epoch = options.epochOverride ?? Math.floor(timestamp / SIGN_V2_EPOCH_MS)
  const kid = `e${epoch}`
  const bodyText = signV2BodyText(options.body)
  const raw = buildSignV2Raw({
    method: options.method,
    path: path || '/',
    ...(query === undefined ? {} : { query }),
    ...(bodyText === null ? {} : { contentType: 'application/json' }),
    bodySha256Hex: signV2BodySha256Hex(options.body),
    timestamp,
    nonce,
    kid,
    ...(options.ticketId === undefined ? {} : { ticketId: options.ticketId }),
    ua: options.ua,
  })
  const signature = computeSignV2Sign(raw, options.sessionKey ?? null, options.aesKey, epoch)

  return {
    raw,
    epoch,
    kid,
    headers: {
      'X-Sign-Version': '2',
      'X-Sign': `v2.${kid}.${signature}`,
      'X-Timestamp': String(timestamp),
      'X-Nonce': nonce,
      ...(options.ticketId === undefined ? {} : { 'X-Sign-Ticket': options.ticketId }),
    },
  }
}

/**
 * 解握手第二步的 aesKey 信封（rsa.service encryptResponseValueWithClientRsaPubKey 的逆）：
 * envelope = base64(JSON{ cipher: base64, key: base64 })，key = RSA-OAEP-SHA256(aesKey|iv|tag)
 */
export function decryptAesKeyEnvelope(privateKeyPem: string, envelopeBase64: string): string {
  const payload = JSON.parse(
    Buffer.from(envelopeBase64, 'base64').toString('utf8'),
  ) as CipherResponseEnvelope

  const keyBlob = privateDecrypt(
    {
      key: privateKeyPem,
      padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
    },
    Buffer.from(payload.key, 'base64'),
  )

  // 60 字节 blob：aesKey(32) | iv(12) | tag(16)
  const aesKeyBytes = keyBlob.subarray(0, 32)
  const iv = keyBlob.subarray(32, 44)
  const tag = keyBlob.subarray(44, 60)

  const decipher = createDecipheriv('aes-256-gcm', aesKeyBytes, iv)
  decipher.setAuthTag(tag)

  return Buffer.concat([
    decipher.update(Buffer.from(payload.cipher, 'base64')),
    decipher.final(),
  ]).toString('utf8')
}

/**
 * 解 R2 `/security/sign/challenge` 下发的 RSA-OAEP-SHA256 挑战密文（新公钥 / 旧公钥同口径）。
 * 伪客户端（测试 helper）用设备 RSA 私钥还原明文 nonce，再回传 `/security/sign/initial` 证明持有。
 */
export function decryptSignInitialChallenge(
  privateKeyPem: string,
  challengeBase64: string,
): string {
  return privateDecrypt(
    {
      key: privateKeyPem,
      padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
    },
    Buffer.from(challengeBase64, 'base64'),
  ).toString('utf8')
}

/** cap.js prng 复刻：fnv1a 种子 + xorshift32，hex 拼接后截断 */
function capPrng(seed: string, length: number): string {
  function fnv1a(str: string): number {
    let hash = 2166136261
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i)
      hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24)
    }
    return hash >>> 0
  }

  let state = fnv1a(seed)
  let result = ''

  const next = () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return state >>> 0
  }

  while (result.length < length) {
    const rnd = next()
    result += rnd.toString(16).padStart(8, '0')
  }

  return result.substring(0, length)
}

/**
 * CAP challenge PoW 求解（对照 @cap.js/server redeemChallenge 的校验式）：
 * 第 i 问 salt = prng(token+i, s)、target = prng(token+i+'d', d)，
 * 求最小 n 使 sha256(salt + n) 的 hex 以 target 开头。
 */
export function solveCapChallenge(
  challenge: { c: number; s: number; d: number },
  token: string,
): number[] {
  const solutions: number[] = []

  for (let i = 1; i <= challenge.c; i++) {
    const salt = capPrng(`${token}${i}`, challenge.s)
    const target = capPrng(`${token}${i}d`, challenge.d)

    let n = 0
    for (;;) {
      const hash = createHash('sha256')
        .update(salt + String(n))
        .digest('hex')
      if (hash.startsWith(target)) {
        solutions.push(n)
        break
      }
      n++
    }
  }

  return solutions
}

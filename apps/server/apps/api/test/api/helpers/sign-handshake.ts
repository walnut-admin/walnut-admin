import type { KeyObject } from 'node:crypto'
import { Buffer } from 'node:buffer'
import {
  constants,
  createDecipheriv,
  createHash,
  generateKeyPairSync,
  privateDecrypt,
  randomBytes,
  sign as signBytes,
} from 'node:crypto'
import {
  buildPreAuthKeyPopRaw,
  buildSessionKeyPopRaw,
  buildSignV3PreRequestHeaders,
  buildSignV3RequestHeaders,
  preAuthKeyFingerprint,
  preAuthKeyKidForSpki,
  prepareSignV3PreRequest,
  prepareSignV3Request,
  sessionKeyFingerprint,
  sessionKeyKidForSpki,
} from '@walnut/sign-sdk/protocol'

import type { CipherResponseEnvelope } from '@walnut/contract/crypto-wire'
import { stripApiPrefix } from '@walnut/utils/sign-raw'

/**
 * 签名握手与 v3 / v3-pre 请求签的**客户端侧复刻**（API 级测试助手）。
 * 规则逐条对照服务端实现抄写，不 mock 服务端：
 * 请求签名 v3-only：已认证走 `v3.<sk1>.<sig>`（canonical 含 `sid`），未登录 / MFA-pending 走
 * `v3.<pk1>.<sig>`（canonical 含 `deviceId`）；canonical / 头装配复用 `@walnut/sign-sdk/protocol`；
 * 测试侧 sk1 登记走真实 `challenge → PoP → register`；v1 / v2 请求签与旧双因子派生已删除；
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
/* Sign v3 / v3-pre 测试侧 P-256 key 与签名（API spec / WalnutApiClient 共用）      */
/* -------------------------------------------------------------------------- */

export interface WalnutTestP256Key {
  kind: 'session' | 'preauth'
  privateKey: KeyObject
  spki: string
  kid: string
  fp: string
}

/**
 * 生成测试侧 P-256 key（Node crypto）：`session` = `sk1-`（v3 已登录），`preauth` = `pk1-`（v3-pre）。
 * kid / fp 走共享 `@walnut/sign-sdk/protocol`（与服务端重算一致）。
 */
export function generateTestP256Key(kind: 'session' | 'preauth'): WalnutTestP256Key {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
  return {
    kind,
    privateKey,
    spki,
    kid: kind === 'session' ? sessionKeyKidForSpki(spki) : preAuthKeyKidForSpki(spki),
    fp: kind === 'session' ? sessionKeyFingerprint(spki) : preAuthKeyFingerprint(spki),
  }
}

/** ES256（IEEE P1363 r||s → base64url 86 字符），与 shared protocol 的签名形态一致。 */
export function signTestP256(key: Pick<WalnutTestP256Key, 'privateKey'>, raw: string): string {
  return signBytes('sha256', Buffer.from(raw, 'utf8'), {
    key: key.privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url')
}

/**
 * 只读解码 AT payload 里的 `sid` / `userId`（测试侧不验签；服务端仍以 JWT 校验结果为准）。
 * v3 请求签的 canonical 用 `sid`；登记 sk1 的 PoP 用 `sid` + `userId`。
 */
export function decodeTestAccessToken(accessToken: string): { sid: string; userId: string } | null {
  try {
    const payload = JSON.parse(
      Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as { sid?: unknown; userId?: unknown }
    const sid = typeof payload.sid === 'string' ? payload.sid.toLowerCase() : ''
    if (!/^[0-9a-f]{32}$/.test(sid)) return null
    return { sid, userId: typeof payload.userId === 'string' ? payload.userId : '' }
  } catch {
    return null
  }
}

export interface SignV3TestHeaders {
  headers: Record<string, string>
  raw: string
  timestamp: number
  nonce: string
  key: WalnutTestP256Key
}

/**
 * 手工构造 Sign v3 / v3-pre 请求头（API spec 负路径 / 自定义 UA / 指定 timestamp 用）。
 * 传 `sid` → 已认证 v3（`sk1-`）；否则传 `deviceId` → 匿名 / MFA-pending v3-pre（`pk1-`）。
 * `ua` 必须与服务端验签口径一致（native 固定 `MINIAPP_SIGN_UA`）；`nonce` 形态非法时仍按合法
 * nonce 签、再把非法值写回 `X-Nonce`（负路径用）。`url` 传含 API 前缀与 query 的完整 URL。
 */
export function buildSignV3TestHeaders(options: {
  method: string
  url: string
  body?: unknown
  key: WalnutTestP256Key
  sid?: string
  deviceId?: string
  timestamp?: number
  nonce?: string
  ticketId?: string
  ua: string
  apiPrefix: string
  apiVersion: string | number
}): SignV3TestHeaders {
  const timestamp = options.timestamp ?? Date.now()
  const requestedNonce = options.nonce ?? generateNonce()
  const nonce = /^[0-9a-f]{32}$/i.test(requestedNonce) ? requestedNonce : generateNonce()
  const routePath = stripApiPrefix(options.url, options.apiPrefix, options.apiVersion) || '/'
  const wireBody =
    options.body === undefined || options.body === null || options.body === ''
      ? undefined
      : typeof options.body === 'string'
        ? options.body
        : JSON.stringify(options.body)
  const request = {
    method: options.method,
    path: routePath,
    ...(wireBody === undefined ? {} : { wireBody }),
    ...(options.ticketId === undefined || options.ticketId === ''
      ? {}
      : { headers: { 'X-Sign-Ticket': options.ticketId } }),
  }

  let preparedRaw: string
  let headers: Record<string, string>
  if (options.sid !== undefined && options.sid !== '') {
    const prepared = prepareSignV3Request(
      request,
      { timestamp, nonce, kid: options.key.kid, sid: options.sid },
      options.ua,
    )
    preparedRaw = prepared.raw
    headers = { ...buildSignV3RequestHeaders(prepared, signTestP256(options.key, prepared.raw)) }
  } else {
    if (options.deviceId === undefined || options.deviceId === '') {
      throw new Error('[sign-handshake] v3-pre headers require deviceId when sid is absent')
    }
    const prepared = prepareSignV3PreRequest(
      request,
      { timestamp, nonce, kid: options.key.kid, deviceId: options.deviceId },
      options.ua,
    )
    preparedRaw = prepared.raw
    headers = {
      ...buildSignV3PreRequestHeaders(prepared, signTestP256(options.key, prepared.raw)),
    }
  }
  if (options.ticketId !== undefined && options.ticketId !== '') {
    headers['X-Sign-Ticket'] = options.ticketId
  }
  if (nonce !== requestedNonce) headers['X-Nonce'] = requestedNonce

  return { headers, raw: preparedRaw, timestamp, nonce, key: options.key }
}

export interface TestSessionKeyRegistration {
  key: WalnutTestP256Key
  sid: string
  userId: string
}

/**
 * 走真实 `challenge → PoP → register` 登记一把会话 P-256（sk1），供 v3 自签 API spec 用。
 * `call` 由调用方提供传输（supertest 客户端 / 真实 fetch / 原生无 cookie 通道）；
 * 返回 null 表示登记被拒（例如 MFA-pending 会话），调用方可按 v3-pre 处理。
 */
export async function registerTestSessionKey(options: {
  accessToken: string
  deviceId: string
  call: (method: 'POST', path: string, body?: unknown) => Promise<{ status: number; body: unknown }>
}): Promise<TestSessionKeyRegistration | null> {
  const claims = decodeTestAccessToken(options.accessToken)
  if (claims === null) return null

  const challengeRes = await options.call('POST', '/auth/session-key/challenge', {
    purpose: 'register',
  })
  const challengeBody = challengeRes.body as {
    code?: number
    data?: { challengeId: string; challenge: string; issuedAt: number; expiresAt: number }
  }
  if (
    challengeRes.status !== 200 ||
    challengeBody?.code !== 20000 ||
    challengeBody.data === undefined
  ) {
    return null
  }
  const { challengeId, challenge, issuedAt, expiresAt } = challengeBody.data
  const key = generateTestP256Key('session')
  const popRaw = buildSessionKeyPopRaw({
    purpose: 'register',
    sid: claims.sid,
    userId: claims.userId,
    deviceId: options.deviceId,
    kid: key.kid,
    alg: 'ES256',
    spkiSha256Hex: key.fp,
    previousKid: '',
    challengeId,
    challenge,
    issuedAt,
    expiresAt,
  })
  const registerRes = await options.call('POST', '/auth/session-key/register', {
    challengeId,
    kid: key.kid,
    alg: 'ES256',
    publicKey: key.spki,
    signature: signTestP256(key, popRaw),
  })
  const registerBody = registerRes.body as { code?: number }
  if (registerRes.status !== 200 || registerBody?.code !== 20000) return null

  return { key, sid: claims.sid, userId: claims.userId }
}

/**
 * 设备级 pre-auth P-256（pk1）登记 PoP 的 `initial.preAuthKey` 载荷（server-e2e 握手用）。
 * 与 `api-client` 的 preAuthKey 登记同口径：challenge 带 `{kid,alg,publicKey}`，initial 带 signature。
 */
export function buildTestPreAuthKeyRegistration(options: {
  key: WalnutTestP256Key
  deviceId: string
  challengeId: string
  nonce: string
  issuedAt: number
  expiresAt: number
}): { kid: string; alg: 'ES256'; publicKey: string; signature: string } {
  const popRaw = buildPreAuthKeyPopRaw({
    purpose: 'register',
    deviceId: options.deviceId,
    kid: options.key.kid,
    alg: 'ES256',
    spkiSha256Hex: options.key.fp,
    challengeId: options.challengeId,
    nonce: options.nonce,
    issuedAt: options.issuedAt,
    expiresAt: options.expiresAt,
  })
  return {
    kid: options.key.kid,
    alg: 'ES256',
    publicKey: options.key.spki,
    signature: signTestP256(options.key, popRaw),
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

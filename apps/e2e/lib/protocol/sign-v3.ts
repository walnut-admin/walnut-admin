/**
 * E2E 协议客户端 **Sign v3 / v3-pre 请求头装配**（v3-only；v2 请求签已删除）：
 * - 已认证：`X-Sign-Version: 3` + `X-Sign: v3.sk1-….…`（sid 来自 AT；canonical 用
 *   `@walnut/sign-sdk/protocol#prepareSignV3Request`，body / query / content-type / ticket 同源）；
 * - 未登录 / MFA-pending：v3-pre（`v3.pk1-…`，canonical 含 deviceId；`prepareSignV3PreRequest`）。
 * PoP（preAuthKey / session key 登记）原文由 `@walnut/sign-sdk/protocol` 的 `build*PopRaw` 生成。
 */
import type { KeyObject } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { generateKeyPairSync, sign as nodeSign } from 'node:crypto'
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

export interface ProtocolP256Key {
  /** `pk1-…`（设备 pre-auth）或 `sk1-…`（会话） */
  kid: string
  /** SPKI DER 的 SHA-256 hex（PoP `spkiSha256Hex`） */
  fp: string
  /** SPKI DER base64url（服务端 `publicKey` 字段） */
  spki: string
  privateKey: KeyObject
}

/** 生成一把协议侧 P-256 key（preauth = 设备级 pk1；session = 会话级 sk1）。 */
export function createProtocolP256Key(kind: 'preauth' | 'session'): ProtocolP256Key {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
  return {
    privateKey: privateKey as KeyObject,
    spki,
    kid: kind === 'preauth' ? preAuthKeyKidForSpki(spki) : sessionKeyKidForSpki(spki),
    fp: kind === 'preauth' ? preAuthKeyFingerprint(spki) : sessionKeyFingerprint(spki),
  }
}

/** ES256（ieee-p1363 → base64url）签一段 canonical / PoP 原文。 */
export function signProtocolP256(key: ProtocolP256Key, message: string): string {
  return nodeSign('sha256', Buffer.from(message, 'utf8'), {
    key: key.privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url')
}

interface SignV3HeaderBaseInput {
  method: string
  /** 已剥掉 `/{prefix}/v{version}` 的业务路由（可含 query 原文） */
  routePath: string
  /** 实际发送的 wire body 文本（`null` = 无 body）；必须与 fetch 的 body 逐字节一致 */
  wireBody: string | null
  timestamp: number
  nonce: string
  /** 进入 canonical 的 UA：必须与真实请求头 `user-agent` 逐字一致（SIGN_USER_AGENT） */
  ua: string
  /** `X-Sign-Ticket` 原值（一次性 step-up ticket；有则进 canonical） */
  ticketId?: string
}

export interface SignV3HeaderInput extends SignV3HeaderBaseInput {
  key: ProtocolP256Key
  sid: string
}

export interface SignV3PreHeaderInput extends SignV3HeaderBaseInput {
  key: ProtocolP256Key
  deviceId: string
}

function requestForCanonical(input: SignV3HeaderBaseInput): {
  method: string
  path: string
  wireBody: string | null
  headers: Record<string, string>
} {
  const headers: Record<string, string> = {}
  if (input.wireBody !== null) headers['content-type'] = 'application/json'
  if (input.ticketId !== undefined && input.ticketId !== '') {
    headers['x-sign-ticket'] = input.ticketId
  }
  return { method: input.method, path: input.routePath, wireBody: input.wireBody, headers }
}

/** 已认证 v3 请求头（`sk1-`）。 */
export function buildProtocolSignV3RequestHeaders(
  input: SignV3HeaderInput,
): Record<string, string> {
  const prepared = prepareSignV3Request(
    requestForCanonical(input),
    {
      timestamp: input.timestamp,
      nonce: input.nonce,
      kid: input.key.kid,
      sid: input.sid,
    },
    input.ua,
  )
  return { ...buildSignV3RequestHeaders(prepared, signProtocolP256(input.key, prepared.raw)) }
}

/** 未登录 / MFA-pending v3-pre 请求头（`pk1-`）。 */
export function buildProtocolSignV3PreRequestHeaders(
  input: SignV3PreHeaderInput,
): Record<string, string> {
  const prepared = prepareSignV3PreRequest(
    requestForCanonical(input),
    {
      timestamp: input.timestamp,
      nonce: input.nonce,
      kid: input.key.kid,
      deviceId: input.deviceId,
    },
    input.ua,
  )
  return { ...buildSignV3PreRequestHeaders(prepared, signProtocolP256(input.key, prepared.raw)) }
}

/** preAuthKey 登记 PoP 输入（challenge/initial 同源字段）。 */
export function buildPreAuthRegisterPop(input: {
  deviceId: string
  key: ProtocolP256Key
  challengeId: string
  nonce: string
  issuedAt: number
  expiresAt: number
}): string {
  return buildPreAuthKeyPopRaw({
    purpose: 'register',
    deviceId: input.deviceId,
    kid: input.key.kid,
    alg: 'ES256',
    spkiSha256Hex: input.key.fp,
    challengeId: input.challengeId,
    nonce: input.nonce,
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
  })
}

/** 会话 key 登记 PoP 输入（sid / userId / deviceId 来自 AT 与设备）。 */
export function buildSessionRegisterPop(input: {
  sid: string
  userId: string
  deviceId: string
  key: ProtocolP256Key
  challengeId: string
  challenge: string
  issuedAt: number
  expiresAt: number
}): string {
  return buildSessionKeyPopRaw({
    purpose: 'register',
    sid: input.sid,
    userId: input.userId,
    deviceId: input.deviceId,
    kid: input.key.kid,
    alg: 'ES256',
    spkiSha256Hex: input.key.fp,
    challengeId: input.challengeId,
    challenge: input.challenge,
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
  })
}

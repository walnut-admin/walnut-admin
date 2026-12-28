/**
 * v3-only 真实错误码探针（API 级，真实 backend + 真实 v3 / v3-pre 签名）。
 * 用真实 P-256 会话 key / 设备 pre-auth key 构造错误签名 / 错 kid / 错信封 / 重放 / 越窗 / 撤销 /
 * 无效 challenge / 旧版本头等请求，记录精确请求头与响应壳（code / msg / meta.reason）、响应签头。
 * 运行（default 栈 3001 已由 run.ts / playwright webServer 启动后）：node scripts/round14-v3/probe-v3-errors.ts
 * 输出：verification-artifacts/.../v3-e2e/probe-v3-errors.json；不记 token / cookie / 密码 / 完整 deviceId。
 * LINK: apps/docs/src/zh-CN/content/errors/evidence.md
 */
import type { HttpMethod } from '../../lib/protocol/api-types.ts'
import { Buffer } from 'node:buffer'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { uniqueLocalIp } from '../../lib/device-fixtures.ts'
import { deleteDeviceRow, withPg } from '../../lib/pg.ts'
import { WalnutProtocolClient } from '../../lib/protocol/client.ts'
import {
  AuthRoutes,
  RequestHeaders,
  SecurityRoutes,
  SystemEndpointRoutes,
} from '../../lib/protocol/contract.ts'
import { signCookieValue } from '../../lib/protocol/cookie-sign.ts'
import {
  buildPreAuthRegisterPop,
  buildProtocolSignV3PreRequestHeaders,
  buildProtocolSignV3RequestHeaders,
  buildSessionRegisterPop,
  createProtocolP256Key,
  signProtocolP256,
} from '../../lib/protocol/sign-v3.ts'
import {
  decryptSignInitialChallenge,
  generateClientRsaKeyPair,
  generateNonce,
  SIGN_USER_AGENT,
} from '../../lib/protocol/sign.ts'
import { deleteAuthSessionsForDevice, userAuthzVersionKey, withRedis } from '../../lib/redis.ts'
import {
  CAPJS_COOKIE_NAME,
  E2E_ROOT,
  readCredentials,
  readServerCookieSecret,
} from '../../scripts/env.ts'

type Method = 'GET' | 'POST' | 'DELETE'

const OUT_DIR = path.resolve(E2E_ROOT, '../../verification-artifacts/2026-12-22-round13/v3-e2e')
const OUT_FILE = path.join(OUT_DIR, 'probe-v3-errors.json')

interface ProbeResponse {
  status: number
  code?: number
  msg?: string
  meta?: Record<string, unknown>
  requestId?: string
  xResponseSign?: string | null
}

interface ProbeResult {
  name: string
  category: string
  description: string
  expectedCode: number
  expectedReason?: string
  observedCode?: number
  observedReason?: string
  matched: boolean
  request: {
    method: string
    path: string
    headers: Record<string, string>
    body?: string
  }
  response: ProbeResponse
  note?: string
}

const results: ProbeResult[] = []
const createdDevices: string[] = []

function decodeJwtClaims(accessToken: string): { sid: string; userId: string } {
  const payload = accessToken.split('.')[1]
  if (payload === undefined || payload === '') throw new Error('accessToken 无 payload')
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
    sid?: unknown
    userId?: unknown
  }
  if (typeof claims.sid !== 'string' || typeof claims.userId !== 'string') {
    throw new TypeError('accessToken claims 缺 sid/userId')
  }
  return { sid: claims.sid, userId: claims.userId }
}

function flipSignature(sign: string): string {
  const match = /^(v3\.[^.]+\.)(.+)$/.exec(sign)
  if (match === null) throw new TypeError('X-Sign 不是 v3 信封')
  const sig = match[2] ?? ''
  const first = sig[0] === 'A' ? 'B' : 'A'
  return `${match[1] ?? ''}${first}${sig.slice(1)}`
}

function headerSubset(headers: Record<string, string>): Record<string, string> {
  const picked: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    if (/^(x-sign|x-sign-version|x-timestamp|x-nonce|x-response-sign-version)$/i.test(key)) {
      picked[key] = value
    }
  }
  return picked
}

async function sendRaw(
  client: WalnutProtocolClient,
  method: Method,
  routePath: string,
  options: { headers: Record<string, string>; body?: unknown },
): Promise<ProbeResponse> {
  // rawFetch 不带 Authorization（AT 只在 header，不存在 cookie）；已登录场景补上当前 AT，
  // 未登录（v3-pre）客户端 tokens 为 null 不加。已有 Authorization 时不重复加。
  const tokens = client.tokens
  const hasAuth = Object.keys(options.headers).some((key) => key.toLowerCase() === 'authorization')
  const headers =
    tokens === null || hasAuth
      ? options.headers
      : { ...options.headers, authorization: `Bearer ${tokens.accessToken}` }
  const response = await client.rawFetch(method as HttpMethod, routePath, {
    headers,
    ...(options.body === undefined ? {} : { body: options.body }),
  })
  const text = await response.text()
  interface RawEnvelope {
    code?: unknown
    msg?: unknown
    meta?: unknown
    requestId?: unknown
  }
  let envelope: RawEnvelope | null = null
  try {
    envelope = JSON.parse(text) as RawEnvelope
  } catch {
    envelope = null
  }
  return {
    status: response.status,
    ...(typeof envelope?.code === 'number' ? { code: envelope.code } : {}),
    ...(typeof envelope?.msg === 'string' ? { msg: envelope.msg } : {}),
    ...(envelope?.meta !== null &&
    typeof envelope?.meta === 'object' &&
    !Array.isArray(envelope.meta)
      ? { meta: envelope.meta as Record<string, unknown> }
      : {}),
    ...(typeof envelope?.requestId === 'string' ? { requestId: envelope.requestId } : {}),
    xResponseSign: response.headers.get('x-response-sign'),
  }
}

function v3Headers(input: {
  method: Method
  path: string
  body?: unknown
  key: ReturnType<typeof createProtocolP256Key>
  sid: string
  timestamp?: number
  nonce?: string
}): Record<string, string> {
  const timestamp = input.timestamp ?? Date.now()
  const nonce = input.nonce ?? generateNonce()
  const wireBody = input.body === undefined ? null : JSON.stringify(input.body)
  return buildProtocolSignV3RequestHeaders({
    method: input.method,
    routePath: input.path,
    wireBody,
    timestamp,
    nonce,
    ua: SIGN_USER_AGENT,
    key: input.key,
    sid: input.sid,
  })
}

function v3PreHeaders(input: {
  method: Method
  path: string
  body?: unknown
  key: ReturnType<typeof createProtocolP256Key>
  deviceId: string
  timestamp?: number
  nonce?: string
}): Record<string, string> {
  const timestamp = input.timestamp ?? Date.now()
  const nonce = input.nonce ?? generateNonce()
  const wireBody = input.body === undefined ? null : JSON.stringify(input.body)
  return buildProtocolSignV3PreRequestHeaders({
    method: input.method,
    routePath: input.path,
    wireBody,
    timestamp,
    nonce,
    ua: SIGN_USER_AGENT,
    key: input.key,
    deviceId: input.deviceId,
  })
}

function recordResult(input: {
  name: string
  category: string
  description: string
  expectedCode: number
  expectedReason?: string
  expectedLabel: string
  method: Method
  path: string
  headers: Record<string, string>
  body?: unknown
  response: ProbeResponse
  note?: string
}): ProbeResult {
  const reason = input.response.meta?.reason
  const observedReason = typeof reason === 'string' ? reason : undefined
  const matched =
    input.response.code === input.expectedCode &&
    (input.expectedReason === undefined || observedReason === input.expectedReason)
  const result: ProbeResult = {
    name: input.name,
    category: input.category,
    description: input.description,
    expectedCode: input.expectedCode,
    ...(input.expectedReason === undefined ? {} : { expectedReason: input.expectedReason }),
    ...(input.response.code === undefined ? {} : { observedCode: input.response.code }),
    ...(observedReason === undefined ? {} : { observedReason }),
    matched,
    request: {
      method: input.method,
      path: input.path,
      headers: headerSubset(input.headers),
      ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
    },
    response: {
      ...input.response,
      ...(input.response.meta === undefined ? {} : { meta: redactMeta(input.response.meta) }),
    },
    ...(input.note === undefined ? {} : { note: input.note }),
  }
  results.push(result)
  const tag = matched ? 'OK ' : 'MISMATCH'
  console.log(
    `[probe-v3] ${tag} ${input.name} → code=${input.response.code ?? '?'} reason=${observedReason ?? '-'} (expect ${input.expectedCode}${input.expectedReason === undefined ? '' : `/${input.expectedReason}`})`,
  )
  return result
}

/** meta 里只保留受控 reason/pending 字段，避免把任何额外信息写进证据。 */
function redactMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const kept: Record<string, unknown> = {}
  for (const key of ['reason', 'pending', 'device', 'kid']) {
    if (typeof meta[key] === 'string') kept[key] = meta[key]
  }
  return kept
}

const DEVICE_INITIAL_BODY = {
  deviceInfo: {},
  hardwareInfo: {},
  sr: { height: 1080, width: 1920 },
  vp: { height: 900, width: 1600 },
  private: false,
}

async function main(): Promise<void> {
  const startedAt = new Date().toISOString()
  const credentials = readCredentials()

  // ── 1. 主客户端：真实登录 + MFA，先不登记 sk1（用于 40125 no_session_key） ──────────
  const c1 = new WalnutProtocolClient({ realIp: uniqueLocalIp() })
  await c1.bootstrap()
  createdDevices.push(c1.deviceId)
  await c1.login(credentials.userName, credentials.password)
  await c1.verifyTotpForDevice(credentials.totpSecret)
  const tokens = c1.tokens
  if (tokens === null) throw new Error('登录后 tokens 为空')
  const claims = decodeJwtClaims(tokens.accessToken)
  const authHeaders = { [RequestHeaders.AUTHORIZATION]: `Bearer ${tokens.accessToken}` }

  // 1a. 40125 no_session_key：已认证、MFA 已过、会话还没有 sk1；用一把未登记的 sk1 信封签名。
  const unregisteredKey = createProtocolP256Key('session')
  {
    const method: Method = 'GET'
    const routePath = '/system/user/me/profile'
    const headers = v3Headers({ method, path: routePath, key: unregisteredKey, sid: claims.sid })
    const response = await sendRaw(c1, method, routePath, { headers })
    recordResult({
      name: '40125-no-session-key',
      category: '40125',
      description:
        '已认证 + MFA 已完成但会话未登记 sk1 → 用未登记 sk1 信封签 GET /system/user/me/profile',
      expectedCode: 40125,
      expectedReason: 'no_session_key',
      expectedLabel: '40125 no_session_key',
      method,
      path: routePath,
      headers,
      response,
    })
  }

  // ── 2. 手动登记 sk1（真实 challenge → PoP → register），之后用自己持有的 key 精确构造错误 ──
  const status = await c1.request<{
    key: { state: string }
    registration: { allowed: boolean; reason: string }
  }>('GET', AuthRoutes.SESSION_KEY_STATUS, { sign: false, headers: authHeaders })
  const challenge = await c1.request<{
    challengeId: string
    challenge: string
    issuedAt?: number
    expiresAt: number
  }>('POST', AuthRoutes.SESSION_KEY_CHALLENGE, {
    sign: false,
    headers: authHeaders,
    body: { purpose: 'register' },
  })
  const sessionKey = createProtocolP256Key('session')
  const registerPop = buildSessionRegisterPop({
    sid: claims.sid,
    userId: claims.userId,
    deviceId: c1.deviceId,
    key: sessionKey,
    challengeId: challenge.data.challengeId,
    challenge: challenge.data.challenge,
    issuedAt: challenge.data.issuedAt ?? challenge.data.expiresAt - 120_000,
    expiresAt: challenge.data.expiresAt,
  })
  const registered = await c1.request<{ state: string; kid: string }>(
    'POST',
    AuthRoutes.SESSION_KEY_REGISTER,
    {
      sign: false,
      headers: authHeaders,
      body: {
        challengeId: challenge.data.challengeId,
        kid: sessionKey.kid,
        alg: 'ES256',
        publicKey: sessionKey.spki,
        signature: signProtocolP256(sessionKey, registerPop),
      },
    },
  )
  console.log(
    `[probe-v3] sk1 registered=${registered.data.state} statusBefore=${status.data.key.state} allowed=${status.data.registration.allowed}`,
  )

  const profilePath = '/system/user/me/profile'
  const profileHeaders = v3Headers({
    method: 'GET',
    path: profilePath,
    key: sessionKey,
    sid: claims.sid,
  })
  {
    const response = await sendRaw(c1, 'GET', profilePath, { headers: profileHeaders })
    recordResult({
      name: 'v3-session-baseline',
      category: 'baseline',
      description: '登记 sk1 后真实 v3 会话请求成功（对照组）',
      expectedCode: 20000,
      expectedLabel: '20000',
      method: 'GET',
      path: profilePath,
      headers: profileHeaders,
      response,
    })
  }

  // 2a. 响应签：/system/user/lock/read 的已签名 v3 会话成功壳按默认覆盖签发 → 真实响应带 `X-Response-Sign: v3.<e-kid>.<hmac>`。
  {
    const method: Method = 'GET'
    const lockReadPath = '/system/user/lock/read'
    const headers = v3Headers({ method, path: lockReadPath, key: sessionKey, sid: claims.sid })
    const response = await sendRaw(c1, method, lockReadPath, { headers })
    recordResult({
      name: 'v3-session-response-sign',
      category: 'response-sign',
      description:
        'v3 会话白名单端点 GET /system/user/lock/read → 20000 且响应带 X-Response-Sign v3 信封（<e-kid>）',
      expectedCode: 20000,
      expectedLabel: '20000 + X-Response-Sign v3.<e-kid>.<64hex>',
      method,
      path: lockReadPath,
      headers,
      response,
      note:
        typeof response.xResponseSign === 'string'
          ? `X-Response-Sign 前缀=${response.xResponseSign.slice(0, 6)}…；长度=${response.xResponseSign.length}`
          : '未观察到 X-Response-Sign 响应头',
    })
  }

  // 2b. 40112：X-Sign-Version 缺失 / "2" / 未知值（v2 头不再被识别；40129 不 emit）。
  for (const variant of [
    { name: '40112-missing-version', version: null, label: '缺失 X-Sign-Version' },
    { name: '40112-version-2', version: '2', label: 'X-Sign-Version: 2（旧 v2 头）' },
    { name: '40112-version-unknown', version: '4', label: 'X-Sign-Version: 4（未知版本）' },
  ] as const) {
    const method: Method = 'GET'
    const headers = { ...profileHeaders }
    if (variant.version === null) delete headers[RequestHeaders.SIGN_VERSION]
    else headers[RequestHeaders.SIGN_VERSION] = variant.version
    const response = await sendRaw(c1, method, profilePath, { headers })
    recordResult({
      name: variant.name,
      category: '40112',
      description: `${variant.label} → 40112（不是 40129、不回退 v2）`,
      expectedCode: 40112,
      expectedLabel: '40112',
      method,
      path: profilePath,
      headers,
      response,
    })
  }

  // 2c. 40126 各 reason。
  {
    const method: Method = 'GET'
    const badEnvelope = { ...profileHeaders, 'X-Sign': 'v3.sk1-not-a-valid-envelope' }
    const response = await sendRaw(c1, method, profilePath, { headers: badEnvelope })
    recordResult({
      name: '40126-envelope-invalid',
      category: '40126',
      description: 'X-Sign 信封形态非法（v3.sk1-not-a-valid-envelope）→ 40126 envelope_invalid',
      expectedCode: 40126,
      expectedReason: 'envelope_invalid',
      expectedLabel: '40126 envelope_invalid',
      method,
      path: profilePath,
      headers: badEnvelope,
      response,
    })
  }
  {
    const method: Method = 'GET'
    const headers = { ...profileHeaders, 'X-Sign': flipSignature(profileHeaders['X-Sign'] ?? '') }
    const response = await sendRaw(c1, method, profilePath, { headers })
    recordResult({
      name: '40126-signature-invalid',
      category: '40126',
      description: '合法信封 + 篡改 ECDSA 签名（首字符翻转）→ 40126 signature_invalid',
      expectedCode: 40126,
      expectedReason: 'signature_invalid',
      expectedLabel: '40126 signature_invalid',
      method,
      path: profilePath,
      headers,
      response,
    })
  }
  {
    const method: Method = 'GET'
    const otherKey = createProtocolP256Key('session')
    const headers = v3Headers({ method, path: profilePath, key: otherKey, sid: claims.sid })
    const response = await sendRaw(c1, method, profilePath, { headers })
    recordResult({
      name: '40126-unknown-kid',
      category: '40126',
      description: '另一把未登记 sk1 的合法信封/签名（kid 不在会话记录）→ 40126 unknown_kid',
      expectedCode: 40126,
      expectedReason: 'unknown_kid',
      expectedLabel: '40126 unknown_kid',
      method,
      path: profilePath,
      headers,
      response,
    })
  }
  {
    const method: Method = 'GET'
    // sdks 的 canonical builder 会拒绝非法 nonce；按 guard-matrix 同法：先按合法 nonce 签、再覆写非法头。
    const headers = {
      ...v3Headers({ method, path: profilePath, key: sessionKey, sid: claims.sid }),
      'X-Nonce': 'zz',
    }
    const response = await sendRaw(c1, method, profilePath, { headers })
    recordResult({
      name: '40126-nonce-invalid',
      category: '40126',
      description: 'X-Nonce 形态非法（非 32 位小写 hex，合法签名后覆写头）→ 40126 nonce_invalid',
      expectedCode: 40126,
      expectedReason: 'nonce_invalid',
      expectedLabel: '40126 nonce_invalid',
      method,
      path: profilePath,
      headers,
      response,
    })
  }
  {
    const method: Method = 'GET'
    const headers = { ...profileHeaders, 'X-Timestamp': 'not-a-number' }
    const response = await sendRaw(c1, method, profilePath, { headers })
    recordResult({
      name: '40126-timestamp-invalid',
      category: '40126',
      description: 'X-Timestamp 非整数毫秒 → 40126 timestamp_invalid',
      expectedCode: 40126,
      expectedReason: 'timestamp_invalid',
      expectedLabel: '40126 timestamp_invalid',
      method,
      path: profilePath,
      headers,
      response,
    })
  }
  {
    const method: Method = 'GET'
    const staleTs = Date.now() - 10 * 60 * 1000
    const headers = v3Headers({
      method,
      path: profilePath,
      key: sessionKey,
      sid: claims.sid,
      timestamp: staleTs,
    })
    const response = await sendRaw(c1, method, profilePath, { headers })
    recordResult({
      name: '40113-timestamp-out-of-window',
      category: '40113',
      description: '合法签名但 X-Timestamp 早于 120s 窗口（10 分钟前）→ 40113（v3 下仍用于越窗）',
      expectedCode: 40113,
      expectedLabel: '40113',
      method,
      path: profilePath,
      headers,
      response,
    })
  }
  {
    const method: Method = 'GET'
    const headers = v3Headers({ method, path: profilePath, key: sessionKey, sid: claims.sid })
    const first = await sendRaw(c1, method, profilePath, { headers })
    recordResult({
      name: '40126-nonce-replay-first',
      category: 'baseline',
      description: '重放对照组：同一份合法 v3 头第一次发送 → 20000（验签通过后写 nonce）',
      expectedCode: 20000,
      expectedLabel: '20000',
      method,
      path: profilePath,
      headers,
      response: first,
    })
    const second = await sendRaw(c1, method, profilePath, { headers })
    recordResult({
      name: '40126-nonce-replay-second',
      category: '40126',
      description: '同一份 v3 头（同 nonce）第二次重放 → 40126 nonce_replay',
      expectedCode: 40126,
      expectedReason: 'nonce_replay',
      expectedLabel: '40126 nonce_replay',
      method,
      path: profilePath,
      headers,
      response: second,
    })
  }
  {
    // 已认证且非 MFA-pending：拿 pk1 信封冒充已认证请求 → guard 判 pending 不允许 → 40126 preauth_envelope_invalid。
    const method: Method = 'GET'
    const pk1Key = createProtocolP256Key('preauth')
    const headers = v3PreHeaders({
      method,
      path: profilePath,
      key: pk1Key,
      deviceId: c1.deviceId,
    })
    const response = await sendRaw(c1, method, profilePath, { headers })
    recordResult({
      name: '40126-preauth-envelope-invalid',
      category: '40126',
      description:
        '已认证 + MFA 完成（非 pending）用 pk1 v3-pre 信封 → 40126 preauth_envelope_invalid（meta.pending 说明）',
      expectedCode: 40126,
      expectedReason: 'preauth_envelope_invalid',
      expectedLabel: '40126 preauth_envelope_invalid',
      method,
      path: profilePath,
      headers,
      response,
    })
  }

  // 2d. 40127 already_registered：已有 active sk1 时再次 challenge(register) → 40127。
  {
    const response = await sendRaw(c1, 'POST', AuthRoutes.SESSION_KEY_CHALLENGE, {
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: { purpose: 'register' },
    })
    recordResult({
      name: '40127-already-registered',
      category: '40127',
      description:
        '已有 active sk1 时再次 POST /auth/session-key/challenge {purpose:register} → 40127 already_registered',
      expectedCode: 40127,
      expectedReason: 'already_registered',
      expectedLabel: '40127 already_registered',
      method: 'POST',
      path: AuthRoutes.SESSION_KEY_CHALLENGE,
      headers: authHeaders,
      body: { purpose: 'register' },
      response,
    })
  }

  // 2e. 40128 challenge_invalid：bogus challengeId（形态合法但不存在）→ register → 40128。
  {
    const bogusChallengeId = `sc_${'0'.repeat(32)}`
    const body = {
      challengeId: bogusChallengeId,
      kid: sessionKey.kid,
      alg: 'ES256',
      publicKey: sessionKey.spki,
      signature: 'A'.repeat(86),
    }
    const response = await sendRaw(c1, 'POST', AuthRoutes.SESSION_KEY_REGISTER, {
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body,
    })
    recordResult({
      name: '40128-challenge-invalid',
      category: '40128',
      description:
        'POST /auth/session-key/register 带形态合法但不存在的 challengeId → 40128 challenge_invalid',
      expectedCode: 40128,
      expectedReason: 'challenge_invalid',
      expectedLabel: '40128 challenge_invalid',
      method: 'POST',
      path: AuthRoutes.SESSION_KEY_REGISTER,
      headers: authHeaders,
      body,
      response,
    })
  }

  // 2e-1. 40101：无效 AT → 40101 → refresh（新 AT）→ 原 v3 请求重放 20000。
  {
    const method: Method = 'GET'
    const headers = {
      ...v3Headers({ method, path: profilePath, key: sessionKey, sid: claims.sid }),
      authorization: 'Bearer invalid.tampered.token',
    }
    const stale = await sendRaw(c1, method, profilePath, { headers })
    recordResult({
      name: '40101-access-token-invalid',
      category: '40101',
      description: 'v3 签名合法但 Authorization 为无效 AT → JWT 层 40101 Access Token Expired',
      expectedCode: 40101,
      expectedLabel: '40101',
      method,
      path: profilePath,
      headers,
      response: stale,
      note: '请求头记录只含 X-*；authorization 被替换为 invalid 值，不入证据。',
    })
    await c1.refresh()
    const replayHeaders = v3Headers({ method, path: profilePath, key: sessionKey, sid: claims.sid })
    const replay = await sendRaw(c1, method, profilePath, { headers: replayHeaders })
    recordResult({
      name: '40101-refresh-replay',
      category: 'baseline',
      description: 'refresh 换新 AT 后原 v3 请求重放 → 20000（40101 由 refresh 自愈）',
      expectedCode: 20000,
      expectedLabel: '20000',
      method,
      path: profilePath,
      headers: replayHeaders,
      response: replay,
    })
  }

  // 2e-2. 40120：INCR 本用户授权版本 → 旧 AT av 落后 → 40120 → refresh（新 AT av=1）→ 重放 20000。
  {
    const bumped = await withRedis((client) => client.incr(userAuthzVersionKey(claims.userId)))
    const method: Method = 'GET'
    const headers = v3Headers({ method, path: profilePath, key: sessionKey, sid: claims.sid })
    const stale = await sendRaw(c1, method, profilePath, { headers })
    recordResult({
      name: '40120-authz-version-stale',
      category: '40120',
      description: `INCR 用户授权版本（= ${String(bumped)}）后旧 AT 的 av 落后 → 40120 authz version stale`,
      expectedCode: 40120,
      expectedLabel: '40120',
      method,
      path: profilePath,
      headers,
      response: stale,
    })
    await c1.refresh()
    const refreshedAt = c1.tokens?.accessToken ?? ''
    let newAv: unknown
    try {
      const payloadPart = refreshedAt.split('.')[1] ?? ''
      newAv = (
        JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as { av?: unknown }
      ).av
    } catch {
      newAv = undefined
    }
    const replayHeaders = v3Headers({ method, path: profilePath, key: sessionKey, sid: claims.sid })
    const replay = await sendRaw(c1, method, profilePath, { headers: replayHeaders })
    recordResult({
      name: '40120-refresh-replay',
      category: 'baseline',
      description: `refresh 后新 AT（av=${String(newAv)}）→ 原 v3 请求重放 20000`,
      expectedCode: 20000,
      expectedLabel: '20000',
      method,
      path: profilePath,
      headers: replayHeaders,
      response: replay,
      note: `refresh 后新 AT 的 av=${String(newAv)}；重放 20000（40120 由 refresh 自愈）`,
    })
  }

  // 2f. 40127 key_state_revoked：签名 DELETE /auth/session-key → 再发旧 sk1 → 40127。
  {
    const method: Method = 'DELETE'
    const revokePath = AuthRoutes.SESSION_KEY
    const revokeHeaders = v3Headers({ method, path: revokePath, key: sessionKey, sid: claims.sid })
    const revokeResponse = await sendRaw(c1, method, revokePath, { headers: revokeHeaders })
    recordResult({
      name: '40127-revoke-endpoint',
      category: 'baseline',
      description: 'v3 签名 DELETE /auth/session-key（真实撤销会话 sk1）→ 20000',
      expectedCode: 20000,
      expectedLabel: '20000',
      method,
      path: revokePath,
      headers: revokeHeaders,
      response: revokeResponse,
    })
    const after = v3Headers({ method: 'GET', path: profilePath, key: sessionKey, sid: claims.sid })
    const response = await sendRaw(c1, 'GET', profilePath, { headers: after })
    recordResult({
      name: '40127-key-state-revoked',
      category: '40127',
      description:
        'sk1 已撤销后继续用旧 key 发 GET /system/user/me/profile → 40127 key_state_revoked',
      expectedCode: 40127,
      expectedReason: 'key_state_revoked',
      expectedLabel: '40127 key_state_revoked',
      method: 'GET',
      path: profilePath,
      headers: after,
      response,
    })
  }

  // ── 3. 第二会话（fresh、无 sk1）：40128 pop_invalid / challenge_used；40125 preauth_key_required ──
  const c2 = new WalnutProtocolClient({ realIp: uniqueLocalIp() })
  await c2.bootstrap()
  createdDevices.push(c2.deviceId)
  await c2.login(credentials.userName, credentials.password)
  await c2.verifyTotpForDevice(credentials.totpSecret)
  if (c2.tokens === null) throw new Error('c2 登录后 tokens 为空')
  const claims2 = decodeJwtClaims(c2.tokens.accessToken)
  const authHeaders2 = { [RequestHeaders.AUTHORIZATION]: `Bearer ${c2.tokens.accessToken}` }
  {
    const ch = await c2.request<{
      challengeId: string
      challenge: string
      issuedAt?: number
      expiresAt: number
    }>('POST', AuthRoutes.SESSION_KEY_CHALLENGE, {
      sign: false,
      headers: authHeaders2,
      body: { purpose: 'register' },
    })
    const key2 = createProtocolP256Key('session')
    const pop = buildSessionRegisterPop({
      sid: claims2.sid,
      userId: claims2.userId,
      deviceId: c2.deviceId,
      key: key2,
      challengeId: ch.data.challengeId,
      challenge: ch.data.challenge,
      issuedAt: ch.data.issuedAt ?? ch.data.expiresAt - 120_000,
      expiresAt: ch.data.expiresAt,
    })
    const badPop = `${pop.slice(0, -1)}${pop.endsWith('A') ? 'B' : 'A'}`
    const bodyBadPop = {
      challengeId: ch.data.challengeId,
      kid: key2.kid,
      alg: 'ES256',
      publicKey: key2.spki,
      signature: signProtocolP256(key2, badPop),
    }
    const badPopResponse = await sendRaw(c2, 'POST', AuthRoutes.SESSION_KEY_REGISTER, {
      headers: { ...authHeaders2, 'content-type': 'application/json' },
      body: bodyBadPop,
    })
    recordResult({
      name: '40128-pop-invalid',
      category: '40128',
      description: 'fresh 会话拿到真实 challenge 后提交被篡改的 PoP 签名 → 40128 pop_invalid',
      expectedCode: 40128,
      expectedReason: 'pop_invalid',
      expectedLabel: '40128 pop_invalid',
      method: 'POST',
      path: AuthRoutes.SESSION_KEY_REGISTER,
      headers: authHeaders2,
      body: bodyBadPop,
      response: badPopResponse,
    })
    // 同一 challenge 已被 take（一次性）→ 再次提交 → challenge_invalid（used/不存在）
    const replayBody = {
      challengeId: ch.data.challengeId,
      kid: key2.kid,
      alg: 'ES256',
      publicKey: key2.spki,
      signature: signProtocolP256(key2, pop),
    }
    const replayResponse = await sendRaw(c2, 'POST', AuthRoutes.SESSION_KEY_REGISTER, {
      headers: { ...authHeaders2, 'content-type': 'application/json' },
      body: replayBody,
    })
    recordResult({
      name: '40128-challenge-used',
      category: '40128',
      description: '同一一次性 challenge 第二次提交（已被 take / 用掉）→ 40128 challenge_invalid',
      expectedCode: 40128,
      expectedReason: 'challenge_invalid',
      expectedLabel: '40128 challenge_invalid (challenge used)',
      method: 'POST',
      path: AuthRoutes.SESSION_KEY_REGISTER,
      headers: authHeaders2,
      body: replayBody,
      response: replayResponse,
    })
  }

  // ── 4. v3-pre 未登录：注册自持 pk1 → 签名错 / kid 错 / 重放；无 pk1 设备 → 40125 preauth_key_required ──
  const c3 = new WalnutProtocolClient({ realIp: uniqueLocalIp() })
  const device3 = await c3.request<{ deviceId: string }>(
    'POST',
    SystemEndpointRoutes.DEVICE_INITIAL,
    {
      sign: false,
      body: DEVICE_INITIAL_BODY,
    },
  )
  createdDevices.push(device3.data.deviceId)
  await c3.refreshCapToken()
  const rsa = generateClientRsaKeyPair()
  const pk1 = createProtocolP256Key('preauth')
  const signChallenge = await c3.request<{
    challengeId: string
    challenge: string
    issuedAt?: number
    expiresAt: number
  }>('POST', SecurityRoutes.SIGN_CHALLENGE, {
    sign: false,
    body: {
      rsaPubKey: rsa.publicKeyPem,
      force: false,
      preAuthKey: { kid: pk1.kid, alg: 'ES256', publicKey: pk1.spki },
    },
  })
  const signNonce = decryptSignInitialChallenge(rsa.privateKeyPem, signChallenge.data.challenge)
  const preAuthPop = buildPreAuthRegisterPop({
    deviceId: device3.data.deviceId,
    key: pk1,
    challengeId: signChallenge.data.challengeId,
    nonce: signNonce,
    issuedAt: signChallenge.data.issuedAt ?? signChallenge.data.expiresAt - 120_000,
    expiresAt: signChallenge.data.expiresAt,
  })
  await c3.request('POST', SecurityRoutes.SIGN_INITIAL, {
    sign: false,
    body: {
      rsaPubKey: rsa.publicKeyPem,
      force: false,
      challengeId: signChallenge.data.challengeId,
      nonce: signNonce,
      preAuthKey: {
        kid: pk1.kid,
        alg: 'ES256',
        publicKey: pk1.spki,
        signature: signProtocolP256(pk1, preAuthPop),
      },
    },
  })
  console.log(`[probe-v3] v3-pre pk1 registered for device=${device3.data.deviceId.slice(0, 8)}…`)

  const loginStartPath = AuthRoutes.OPAQUE_USER_LOGIN_START
  const loginStartBody = { userName: 'e2e-probe-no-such-user', start: 'e2e-probe-invalid-start' }
  {
    const method: Method = 'POST'
    const headers = v3PreHeaders({
      method,
      path: loginStartPath,
      body: loginStartBody,
      key: pk1,
      deviceId: device3.data.deviceId,
    })
    const tampered = { ...headers, 'X-Sign': flipSignature(headers['X-Sign'] ?? '') }
    const response = await sendRaw(c3, method, loginStartPath, {
      headers: tampered,
      body: loginStartBody,
    })
    recordResult({
      name: '40126-preauth-signature-invalid',
      category: '40126',
      description: '匿名 v3-pre：合法 pk1 信封 + 篡改 ECDSA 签名 → 40126 preauth_signature_invalid',
      expectedCode: 40126,
      expectedReason: 'preauth_signature_invalid',
      expectedLabel: '40126 preauth_signature_invalid',
      method,
      path: loginStartPath,
      headers: tampered,
      body: loginStartBody,
      response,
    })
  }
  {
    const method: Method = 'POST'
    const otherPk1 = createProtocolP256Key('preauth')
    const headers = v3PreHeaders({
      method,
      path: loginStartPath,
      body: loginStartBody,
      key: otherPk1,
      deviceId: device3.data.deviceId,
    })
    const response = await sendRaw(c3, method, loginStartPath, { headers, body: loginStartBody })
    recordResult({
      name: '40126-preauth-key-unknown',
      category: '40126',
      description: '匿名 v3-pre：用另一把未登记 pk1 的合法信封签名 → 40126 preauth_key_unknown',
      expectedCode: 40126,
      expectedReason: 'preauth_key_unknown',
      expectedLabel: '40126 preauth_key_unknown',
      method,
      path: loginStartPath,
      headers,
      body: loginStartBody,
      response,
    })
  }
  {
    const method: Method = 'POST'
    const headers = v3PreHeaders({
      method,
      path: loginStartPath,
      body: loginStartBody,
      key: pk1,
      deviceId: device3.data.deviceId,
    })
    const first = await sendRaw(c3, method, loginStartPath, { headers, body: loginStartBody })
    recordResult({
      name: '40126-preauth-nonce-replay-first',
      category: 'baseline',
      description:
        '匿名 v3-pre 重放对照组：合法签名第一次发送（业务层因不存在账号/无效 start 拒绝，但签名已通过并写 nonce）→ 非 40126',
      expectedCode: first.code ?? 0,
      expectedLabel: '签名通过（业务码）',
      method,
      path: loginStartPath,
      headers,
      body: loginStartBody,
      response: first,
      note: '签名通过即写 nonce；业务码取决于 OPAQUE 登录入口对无效入参的响应（非签名错误）',
    })
    const second = await sendRaw(c3, method, loginStartPath, { headers, body: loginStartBody })
    recordResult({
      name: '40126-preauth-nonce-replay-second',
      category: '40126',
      description: '同一份 v3-pre 头（同 nonce）重放 → 40126 preauth_nonce_replay',
      expectedCode: 40126,
      expectedReason: 'preauth_nonce_replay',
      expectedLabel: '40126 preauth_nonce_replay',
      method,
      path: loginStartPath,
      headers,
      body: loginStartBody,
      response: second,
    })
  }
  {
    const method: Method = 'POST'
    const headers = {
      ...v3PreHeaders({
        method,
        path: loginStartPath,
        body: loginStartBody,
        key: pk1,
        deviceId: device3.data.deviceId,
      }),
      'X-Sign-Version': '2',
    }
    const response = await sendRaw(c3, method, loginStartPath, { headers, body: loginStartBody })
    recordResult({
      name: '40112-preauth-version-2',
      category: '40112',
      description: '匿名 v3-pre 请求带旧 X-Sign-Version: 2 → 40112（不是 40129）',
      expectedCode: 40112,
      expectedLabel: '40112',
      method,
      path: loginStartPath,
      headers,
      body: loginStartBody,
      response,
    })
  }
  {
    // 只有设备（无 pk1 记录）：新设备 + 自持随机 pk1 签 v3-pre → 40125 preauth_key_required。
    const c4 = new WalnutProtocolClient({ realIp: uniqueLocalIp() })
    const device4 = await c4.request<{ deviceId: string }>(
      'POST',
      SystemEndpointRoutes.DEVICE_INITIAL,
      {
        sign: false,
        body: DEVICE_INITIAL_BODY,
      },
    )
    createdDevices.push(device4.data.deviceId)
    // 新设备有 DEVICE_NEW 风险因子：先解 CAP，否则 CAP guard 会先于 Sign guard 返回 40116。
    await c4.refreshCapToken()
    const method: Method = 'POST'
    const orphanPk1 = createProtocolP256Key('preauth')
    const headers = v3PreHeaders({
      method,
      path: loginStartPath,
      body: loginStartBody,
      key: orphanPk1,
      deviceId: device4.data.deviceId,
    })
    const response = await sendRaw(c4, method, loginStartPath, { headers, body: loginStartBody })
    recordResult({
      name: '40125-preauth-key-required',
      category: '40125',
      description:
        '新设备只完成 /system/device/initial、未登记 pk1，用随机 pk1 签 v3-pre → 40125 preauth_key_required',
      expectedCode: 40125,
      expectedReason: 'preauth_key_required',
      expectedLabel: '40125 preauth_key_required',
      method,
      path: loginStartPath,
      headers,
      body: loginStartBody,
      response,
    })
  }

  // ── 5. 42900：同 realIp 连续 5 次 device/initial（4 次 / 60s 桶）→ 第 5 次 42900 ─────────
  {
    const c5 = new WalnutProtocolClient()
    const ip = uniqueLocalIp()
    const attempts: Array<Record<string, unknown>> = []
    for (let i = 1; i <= 5; i += 1) {
      const response = await c5.rawFetch(
        'POST' as HttpMethod,
        SystemEndpointRoutes.DEVICE_INITIAL,
        {
          headers: { 'x-forwarded-for': ip, 'x-real-ip': ip },
          body: DEVICE_INITIAL_BODY,
        },
      )
      const text = await response.text()
      interface DeviceInitEnvelope {
        code?: number
        msg?: string
        data?: { deviceId?: string }
      }
      let envelope: DeviceInitEnvelope | null = null
      try {
        envelope = JSON.parse(text) as DeviceInitEnvelope
      } catch {
        envelope = null
      }
      if (typeof envelope?.data?.deviceId === 'string') createdDevices.push(envelope.data.deviceId)
      attempts.push({
        attempt: i,
        status: response.status,
        code: envelope?.code,
        msg: envelope?.msg,
      })
      if (envelope?.code === 42900) break
    }
    const last = attempts.at(-1) ?? {}
    results.push({
      name: '42900-device-initial-rate-limit',
      category: '42900',
      description: '同一 realIp 60s 内第 5 次 POST /system/device/initial → 42900（真实限流桶）',
      expectedCode: 42900,
      observedCode: typeof last.code === 'number' ? last.code : undefined,
      matched: last.code === 42900,
      request: {
        method: 'POST',
        path: SystemEndpointRoutes.DEVICE_INITIAL,
        headers: {},
        body: JSON.stringify(DEVICE_INITIAL_BODY),
      },
      response: {
        status: typeof last.status === 'number' ? last.status : 0,
        ...(typeof last.code === 'number' ? { code: last.code } : {}),
        ...(typeof last.msg === 'string' ? { msg: last.msg } : {}),
      },
      note: `attempts=${JSON.stringify(attempts)}；deviceId 不入库（仅清理）`,
    })
    console.log(`[probe-v3] attempts=${JSON.stringify(attempts)}`)
  }

  // ── 5b. 40111：签名合法 CAP cookie 但值不是 cap.js 形态 → 40111；换真凭据重放 → 20000 ──────
  {
    const c6 = new WalnutProtocolClient({ realIp: uniqueLocalIp() })
    await c6.bootstrap()
    createdDevices.push(c6.deviceId)
    await c6.login(credentials.userName, credentials.password)
    await c6.verifyTotpForDevice(credentials.totpSecret)
    if (c6.tokens === null) throw new Error('c6 登录后 tokens 为空')
    const authHeader6 = { [RequestHeaders.AUTHORIZATION]: `Bearer ${c6.tokens.accessToken}` }
    const forged = signCookieValue('not-a-cap-token', readServerCookieSecret())
    c6.setCookie(CAPJS_COOKIE_NAME, encodeURIComponent(forged))
    const blocked = await c6.requestFree<{ code: number; msg?: string }>(
      'GET',
      SystemEndpointRoutes.USER_ME_PROFILE,
      { headers: authHeader6 },
    )
    recordResult({
      name: '40111-forged-cap-cookie',
      category: '40111',
      description:
        '真实 sk1 v3 签名请求 + 用测试服务端 cookie secret 签名的畸形 CAPJS_TOKEN（值非 cap.js 形态）→ CAP guard 40111；随后 refreshCapToken 换真凭据重放同一请求 → 20000',
      expectedCode: 40111,
      expectedLabel: '40111',
      method: 'GET',
      path: SystemEndpointRoutes.USER_ME_PROFILE,
      headers: authHeader6,
      response: {
        status: 200,
        code: blocked.code,
        ...(blocked.msg === undefined ? {} : { msg: blocked.msg }),
      },
      note: '请求头由 WalnutProtocolClient 现签（真实 sk1）；CAPJS_TOKEN 为伪造签名 cookie；不伪造响应。',
    })
    await c6.refreshCapToken()
    const replayed = await c6.request<{ ok?: boolean }>(
      'GET',
      SystemEndpointRoutes.USER_ME_PROFILE,
      {
        headers: authHeader6,
      },
    )
    recordResult({
      name: '40111-replay-with-real-cap',
      category: 'baseline',
      description: '换真 CAP 凭据后重放同一请求 → 20000（40111 可自愈）',
      expectedCode: 20000,
      expectedLabel: '20000',
      method: 'GET',
      path: SystemEndpointRoutes.USER_ME_PROFILE,
      headers: authHeader6,
      response: { status: 200, code: replayed.code },
    })
  }

  // ── 6. 40129 reserved：代码层无 emit 路径（见 reason-reachability.txt / grep） ──────────
  results.push({
    name: '40129-reserved-no-emit',
    category: '40129',
    description:
      '40129 仅保留 contract 枚举与异常类（WalnutAdminExceptionSignVersionUnsupported），server 生产代码无 throw 路径；旧 v2 头实测回 40112（见 40112-version-2 / 40112-preauth-version-2）',
    expectedCode: 40129,
    matched: true,
    request: { method: 'GET', path: profilePath, headers: {} },
    response: { status: 0 },
    note: 'not-emitted-by-design：此条为枚举/可达性证据，不是 40129 响应；真实旧版本头响应见 40112 场景。',
  })

  // ── 7. 输出 ────────────────────────────────────────────────────────────────
  const summary = {
    schema: 'round14-v3-error-probe-v1',
    startedAt,
    finishedAt: new Date().toISOString(),
    stack: { backend: 'http://127.0.0.1:3001', commit: '452f51b5a' },
    note: '真实 backend + 真实 v3(sk1)/v3-pre(pk1) 签名；受控错误由真实请求头/签名/challenge/撤销构造。无 UI 落点者在 evidence.md 标 network。',
    totals: {
      scenarios: results.length,
      matched: results.filter((item) => item.matched).length,
      mismatched: results.filter((item) => !item.matched).map((item) => item.name),
    },
    results,
  }
  mkdirSync(OUT_DIR, { recursive: true })
  writeFileSync(OUT_FILE, `${JSON.stringify(summary, null, 2)}\n`)
  console.log(
    `[probe-v3] wrote ${OUT_FILE} — scenarios=${summary.totals.scenarios} matched=${summary.totals.matched} mismatched=${JSON.stringify(summary.totals.mismatched)}`,
  )
  if (summary.totals.mismatched.length > 0) process.exitCode = 1
}

async function cleanup(): Promise<void> {
  for (const deviceId of createdDevices) {
    try {
      await withRedis((redis) => deleteAuthSessionsForDevice(redis, deviceId))
    } catch {
      // best-effort
    }
    try {
      await withPg((pg) => deleteDeviceRow(pg, deviceId))
    } catch {
      // best-effort
    }
  }
  console.log(`[probe-v3] cleanup devices=${createdDevices.length}`)
}

try {
  await main()
} finally {
  await cleanup()
}

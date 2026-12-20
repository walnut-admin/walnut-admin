import type { ErrorKind } from '@walnut/request/types'
import type { SignRecoveryRequirement } from './sign-recovery'
import { SecurityRoutes } from '@walnut/contract'
import { base64ToBytes, bytesToUtf8 } from '@walnut/crypto-sdk'
import { DEFAULT_BROWSER_SIGN_HKDF_INFO } from '@walnut/sign-sdk'
import { MiniAppHttpError } from '@/http/http-client'
import { ensureDeviceRsa, resetDeviceRsaModuleForTests } from '@/utils/device-rsa'
import { decryptV1ResponseField, V1EnvelopeError } from '@/utils/v1-envelope'
import { getAuthSession } from './auth-token'
import { readSignRecoveryRequirement } from './sign-recovery'

/**
 * miniapp 登录后握手（R2 PoP + `/aes-key`）与签名材料内存态：challenge(force) → 解 nonce → initial →
 * aes-key（v1 信封）→ 明文 aesKey；native `/sign/*` 需 AT + x-device-id。R2-B：challenge 带
 * previousChallenge → 解 previousNonce；旧私钥丢失 → 自动 `POST /security/sign/reset`（server 强制 AT
 * 绑定 + 高敏验证，缺证明 40119 原样抛出）→ 首次登记；只重试一次。40112/40113 清内存重握手。
 * reset 被拒（40119 / 40000 / 42900 / 会话类）→ 按 sessionKey 记住恢复需求，同一会话不再自动 reset，
 * 后续旧 proof 抛同形 `MiniAppHttpError`（path=reset + 原 meta）交恢复页；重新登录（新 sessionKey）
 * 或显式 `resetSigningKey` 成功后解除闸门。
 */

export interface SignHandshakeTransport {
  post: (config: { url: string; data?: unknown }) => Promise<unknown>
}

/** 握手所需的设备密钥端口（默认 = `utils/device-rsa.ts`；单测可注入假 RSA 避免真实 keygen）。 */
export interface SignHandshakeDeviceSession {
  readonly publicKeyPem: string
  /** base64 RSA-OAEP challenge → nonce 明文。 */
  decryptChallenge: (challengeBase64: string) => Promise<string>
  /** v1 响应信封（`/sign/aes-key` 的 aesKey 字段 / 字段加密响应）→ 明文。 */
  decryptResponseField: (encoded: string) => Promise<string>
}

export interface SignHandshakeDevicePort {
  ensure: () => Promise<SignHandshakeDeviceSession>
}

function createDefaultDevicePort(): SignHandshakeDevicePort {
  return {
    async ensure() {
      const session = await ensureDeviceRsa()
      return {
        publicKeyPem: session.publicKeyPem,
        async decryptChallenge(challengeBase64: string): Promise<string> {
          const plaintext = await session.provider.decryptOaep({
            privateKey: session.privateKey,
            ciphertext: base64ToBytes(challengeBase64),
          })
          return bytesToUtf8(plaintext)
        },
        async decryptResponseField(encoded: string): Promise<string> {
          return decryptV1ResponseField(encoded, session.provider, session.privateKey)
        },
      }
    },
  }
}

export interface SignHandshakeCredentials {
  readonly aesKey: string
  readonly hkdfInfo: string
}

export interface SignChallengeResponseLike {
  challengeId?: unknown
  challenge?: unknown
  previousChallenge?: unknown
  expiresAt?: unknown
}

export interface SignAesKeyResponseLike {
  aesKey?: unknown
  hkdfInfo?: unknown
}

export type SignHandshakeErrorCode =
  | 'transport-not-configured'
  | 'challenge-failed'
  | 'initial-failed'
  | 'aes-key-failed'
  | 'decrypt-failed'
  | 'malformed-response'
  | 'session-unavailable'
  | 'old-key-proof-required'

export class SignHandshakeError extends Error {
  readonly code: SignHandshakeErrorCode

  constructor(code: SignHandshakeErrorCode, message: string) {
    super(message)
    this.name = 'SignHandshakeError'
    this.code = code
  }
}

export type SignHandshakeStatus = 'idle' | 'loading' | 'ready' | 'error'

/** native 写公钥路径总是 force：首次登记 / 30d 换钥都必须写；同公钥时 server 幂等消费挑战。 */
export const MINIAPP_SIGN_HANDSHAKE_FORCE = true

let transport: SignHandshakeTransport | null = null
let devicePort: SignHandshakeDevicePort = createDefaultDevicePort()
let aesKey = ''
let hkdfInfo = ''
let pendingEnsure: Promise<SignHandshakeCredentials> | null = null
let pendingRegister: Promise<string> | null = null
let status: SignHandshakeStatus = 'idle'
const statusListeners = new Set<(status: SignHandshakeStatus) => void>()

interface BlockedAutoReset {
  readonly sessionKey: string
  readonly requirement: SignRecoveryRequirement
  readonly code: number
  readonly message: string
  readonly msg?: string
  readonly kind?: ErrorKind
  readonly meta?: Record<string, unknown>
  readonly path?: string
}

/**
 * 自动 reset 被拒后按会话记住恢复需求：同一会话内不再重复自动 reset（R2-B）。
 * 新登录（sessionKey 变化）或显式 reset 成功后清空；仅内存态，不落盘。
 */
let autoResetBlocked: BlockedAutoReset | null = null

/**
 * reset 成功但重新 challenge 仍带 previousChallenge（异常 / 并发）→ 第二次登记仍抛
 * `old-key-proof-required`：同样落会话级闸门，同会话后续 ensure 不再二次自动 reset
 * （否则每个请求都打一次 `SIGN_RESET`，烧 8 次/60s 限流）。新登录 / 显式 reset 成功才清。
 */
let oldKeyProofBlocked: { readonly sessionKey: string; readonly message: string } | null = null

function snapshotResetFailure(
  error: unknown,
  requirement: SignRecoveryRequirement,
  sessionKey: string,
): BlockedAutoReset | null {
  if (requirement.code === null) return null
  const record =
    error !== null && typeof error === 'object' ? (error as Record<string, unknown>) : {}
  const message =
    typeof record.message === 'string' && record.message !== ''
      ? record.message
      : 'sign key reset failed'
  const msg = typeof record.msg === 'string' ? record.msg : undefined
  const kind = typeof record.kind === 'string' ? (record.kind as ErrorKind) : undefined
  const meta =
    record.meta !== null && typeof record.meta === 'object'
      ? (record.meta as Record<string, unknown>)
      : undefined
  const path = typeof record.path === 'string' ? record.path : undefined
  return {
    sessionKey,
    requirement,
    code: requirement.code,
    message,
    ...(msg === undefined ? {} : { msg }),
    ...(kind === undefined ? {} : { kind }),
    ...(meta === undefined ? {} : { meta }),
    ...(path === undefined ? {} : { path }),
  }
}

/** 同一会话内再次需要旧 proof 时重放同形错误（path 固定 reset，供恢复 UI 识别）。 */
function blockedAutoResetError(state: BlockedAutoReset): MiniAppHttpError {
  return new MiniAppHttpError(state.code, state.message, {
    ...(state.msg === undefined ? {} : { msg: state.msg }),
    ...(state.kind === undefined ? {} : { kind: state.kind }),
    ...(state.meta === undefined ? {} : { meta: state.meta }),
    path: SecurityRoutes.SIGN_RESET,
  })
}

function setStatus(next: SignHandshakeStatus): void {
  status = next
  for (const listener of statusListeners) {
    try {
      listener(next)
    } catch {
      // 订阅方异常不能影响握手。
    }
  }
}

export function getSignHandshakeStatus(): SignHandshakeStatus {
  return status
}

export function subscribeSignHandshakeStatus(
  listener: (status: SignHandshakeStatus) => void,
): () => void {
  statusListeners.add(listener)
  return () => {
    statusListeners.delete(listener)
  }
}

/** 由组合根（`http/business/layer.ts`）注入 axios 传输；单测注入 fake transport / device port。 */
export function configureMiniAppSignHandshake(next: {
  post?: SignHandshakeTransport['post']
  devicePort?: SignHandshakeDevicePort
}): void {
  if (next.post !== undefined) transport = { post: next.post }
  if (next.devicePort !== undefined) devicePort = next.devicePort
}

/** 当前内存缓存（未握手 / 已失效为 null；不触发网络）。 */
export function getCachedSigningCredentials(): SignHandshakeCredentials | null {
  if (aesKey === '') return null
  return { aesKey, hkdfInfo }
}

/** 只丢内存里的 aesKey / hkdfInfo（onHide 零化 / 测试）；不动设备 RSA 与 server 状态。 */
export function clearSignHandshakeMemory(): void {
  aesKey = ''
  hkdfInfo = ''
  if (status === 'ready') setStatus('idle')
}

function readSessionKey(): string {
  return getAuthSession()?.sessionKey ?? ''
}

function requireTransport(): SignHandshakeTransport {
  if (transport === null) {
    throw new SignHandshakeError(
      'transport-not-configured',
      '[miniapp] sign handshake transport is not configured',
    )
  }
  return transport
}

function assertChallengeResponse(value: unknown): {
  challengeId: string
  challenge: string
  previousChallenge?: string
} {
  if (value === null || typeof value !== 'object') {
    throw new SignHandshakeError('malformed-response', '[miniapp] challenge response is malformed')
  }
  const candidate = value as SignChallengeResponseLike
  if (
    typeof candidate.challengeId !== 'string' ||
    candidate.challengeId === '' ||
    typeof candidate.challenge !== 'string' ||
    candidate.challenge === ''
  ) {
    throw new SignHandshakeError('malformed-response', '[miniapp] challenge response is malformed')
  }
  // `previousChallenge` 可选：响应 DTO 缺席时在线上可能是 `null`（全局 serializer）—— 两种都当没有。
  const previousChallenge =
    typeof candidate.previousChallenge === 'string' && candidate.previousChallenge !== ''
      ? candidate.previousChallenge
      : undefined
  return {
    challengeId: candidate.challengeId,
    challenge: candidate.challenge,
    ...(previousChallenge === undefined ? {} : { previousChallenge }),
  }
}

function assertAesKeyResponse(value: unknown): { aesKey: string; hkdfInfo: string } {
  if (value === null || typeof value !== 'object') {
    throw new SignHandshakeError('malformed-response', '[miniapp] aes-key response is malformed')
  }
  const candidate = value as SignAesKeyResponseLike
  if (typeof candidate.aesKey !== 'string' || candidate.aesKey === '') {
    throw new SignHandshakeError('malformed-response', '[miniapp] aes-key response is malformed')
  }
  const info =
    typeof candidate.hkdfInfo === 'string' && candidate.hkdfInfo !== ''
      ? candidate.hkdfInfo
      : DEFAULT_BROWSER_SIGN_HKDF_INFO
  return { aesKey: candidate.aesKey, hkdfInfo: info }
}

/** 明文 aesKey 是 server `randomBytes(32).toString('base64url')`（43 字符）；只接受 URL-safe base64。 */
function assertPlainAesKey(value: string): string {
  if (!/^[\w-]{16,128}$/.test(value)) {
    throw new SignHandshakeError('malformed-response', '[miniapp] aes-key plaintext is malformed')
  }
  return value
}

/**
 * 只做 PoP 登记（challenge → 解 nonce → initial），不取 aesKey。单飞：并发 40012 自愈只登记一次。
 * 成功后 server 公钥缓存 = 本机设备公钥（force 覆盖会清 server 旧 aesKey → 随后重取 `/aes-key`）。
 */
/**
 * 一轮 PoP 登记（challenge → 解新/旧 nonce → initial）。`previousChallenge` 出现时用**当前**
 * 设备私钥尝试解旧 nonce；解不开 → `old-key-proof-required`（旧私钥已丢失，调用方走 reset）。
 * 传输 / 业务错误（含 40122、40101 等）原样抛出；畸形响应归一成 SignHandshakeError。
 */
async function registerOnce(
  client: SignHandshakeTransport,
  device: SignHandshakeDeviceSession,
): Promise<string> {
  const challenge = assertChallengeResponse(
    await client.post({
      url: SecurityRoutes.SIGN_CHALLENGE,
      data: { rsaPubKey: device.publicKeyPem, force: MINIAPP_SIGN_HANDSHAKE_FORCE },
    }),
  )

  let nonce: string
  try {
    nonce = await device.decryptChallenge(challenge.challenge)
  } catch {
    throw new SignHandshakeError(
      'decrypt-failed',
      '[miniapp] sign challenge could not be decrypted',
    )
  }
  if (nonce === '') {
    throw new SignHandshakeError('decrypt-failed', '[miniapp] sign challenge nonce is empty')
  }

  // R2-B：force 换钥时同一份 challenge 里还有旧公钥密文。旧私钥仍在本机时可解出 previousNonce；
  // 旧私钥丢失 / 不匹配 → 解不开 → 交给 reset 流程（不降级成只证新钥）。
  let previousNonce: string | undefined
  if (challenge.previousChallenge !== undefined) {
    try {
      previousNonce = await device.decryptChallenge(challenge.previousChallenge)
    } catch {
      throw new SignHandshakeError(
        'old-key-proof-required',
        '[miniapp] the server requires proof of the previous signing key and the local private key cannot provide it',
      )
    }
    if (previousNonce === '') {
      throw new SignHandshakeError(
        'old-key-proof-required',
        '[miniapp] previous signing key proof nonce is empty',
      )
    }
  }

  const initial = await client.post({
    url: SecurityRoutes.SIGN_INITIAL,
    data: {
      rsaPubKey: device.publicKeyPem,
      force: MINIAPP_SIGN_HANDSHAKE_FORCE,
      challengeId: challenge.challengeId,
      nonce,
      ...(previousNonce === undefined ? {} : { previousNonce }),
    },
  })
  // server 返回 `true`（写入）或已登记公钥 PEM（!force 读路径）；`false` 视为失败。
  if (initial === false || initial === null || initial === undefined) {
    throw new SignHandshakeError('initial-failed', '[miniapp] sign initial was rejected')
  }

  return device.publicKeyPem
}

/**
 * 只做 PoP 登记（不取 aesKey）；单飞。R2-B 丢钥：`old-key-proof-required` → 自动 reset 一次
 * （已认证 + 设备绑定 + 高敏验证由 server 强制；缺证明 40119 原样抛出）→ 重走一次首次登记；
 * reset 后仍要旧 proof 直接抛 `old-key-proof-required`（不循环）。reset 被拒 → 记会话级闸门，
 * 同一会话后续抛同形 `MiniAppHttpError`（不再自动 reset）。
 */
export function recoverDeviceRegistration(): Promise<string> {
  if (pendingRegister !== null) return pendingRegister

  pendingRegister = (async () => {
    const client = requireTransport()
    const device = await devicePort.ensure()
    const sessionKey = readSessionKey()
    if (autoResetBlocked !== null && autoResetBlocked.sessionKey !== sessionKey) {
      autoResetBlocked = null
    }
    if (oldKeyProofBlocked !== null && oldKeyProofBlocked.sessionKey !== sessionKey) {
      oldKeyProofBlocked = null
    }

    try {
      return await registerOnce(client, device)
    } catch (error) {
      if (!(error instanceof SignHandshakeError) || error.code !== 'old-key-proof-required') {
        throw error
      }
    }

    if (autoResetBlocked !== null && autoResetBlocked.sessionKey === sessionKey) {
      // 本会话的自动 reset 已被服务端拒绝 → 不重复打 SIGN_RESET（防 8 次/60s 限流掩盖原因）。
      throw blockedAutoResetError(autoResetBlocked)
    }
    if (oldKeyProofBlocked !== null && oldKeyProofBlocked.sessionKey === sessionKey) {
      // 本会话 reset 成功后仍被要求旧 proof → 同样不再自动 reset（避免每请求烧 reset 限流）。
      throw new SignHandshakeError('old-key-proof-required', oldKeyProofBlocked.message)
    }

    // 旧钥丢失：已认证 + 高敏验证放行后 service 端清 RSA 公钥 / aesKey / ticket（旧 cookie 仍有效）。
    try {
      await client.post({ url: SecurityRoutes.SIGN_RESET, data: {} })
    } catch (error) {
      const requirement = readSignRecoveryRequirement(error)
      if (requirement !== null) {
        const snapshot = snapshotResetFailure(error, requirement, sessionKey)
        if (snapshot !== null) autoResetBlocked = snapshot
      }
      throw error
    }
    try {
      return await registerOnce(client, device)
    } catch (error) {
      if (error instanceof SignHandshakeError && error.code === 'old-key-proof-required') {
        oldKeyProofBlocked = { sessionKey, message: error.message }
      }
      throw error
    }
  })().finally(() => {
    pendingRegister = null
  })

  return pendingRegister
}

export interface SignHandshakeResetInput {
  method?: 'mfa' | 'sms' | 'email'
  credential?: string
}

/** R2-B：当前会话的签名密钥恢复需求（恢复页读取）；无 / 已换会话 → null。 */
export function getSignRecoveryRequirement(): SignRecoveryRequirement | null {
  const sessionKey = readSessionKey()
  if (autoResetBlocked !== null && autoResetBlocked.sessionKey === sessionKey) {
    return autoResetBlocked.requirement
  }
  if (oldKeyProofBlocked !== null && oldKeyProofBlocked.sessionKey === sessionKey) {
    return { reason: 'old-key-proof-required', availableMethods: null, code: null }
  }
  return null
}

/**
 * R2-B：显式安全重置本机签名密钥（恢复页用）：`POST /security/sign/reset`（可带内联 MFA 凭据；
 * server 仍强制 AT + 设备绑定 + fresh-login / 高敏验证）→ 清闸 → 重新握手（首次登记 + 取 aesKey）。
 * 失败原样抛出（不改闸门、不伪造成功）。
 */
export async function resetSigningKey(
  input: SignHandshakeResetInput = {},
): Promise<SignHandshakeCredentials> {
  const client = requireTransport()
  await client.post({
    url: SecurityRoutes.SIGN_RESET,
    data: {
      ...(input.method === undefined ? {} : { method: input.method }),
      ...(input.credential === undefined || input.credential === ''
        ? {}
        : { credential: input.credential }),
    },
  })
  // 服务端已清旧公钥 / aesKey → 旧 proof 闸门不再适用；失败时上面已抛出，闸门保持。
  autoResetBlocked = null
  oldKeyProofBlocked = null
  return await ensureSigningCredentials({ force: true })
}

/** 取 `/sign/aes-key` 并用设备私钥解 v1 响应信封 → 明文 aesKey 字符串 + hkdfInfo。 */
async function fetchAesKey(): Promise<SignHandshakeCredentials> {
  const client = requireTransport()
  const device = await devicePort.ensure()

  const request = async (): Promise<SignHandshakeCredentials> => {
    const raw = await client.post({ url: SecurityRoutes.SIGN_AES_KEY })
    const response = assertAesKeyResponse(raw)
    let plaintext: string
    try {
      plaintext = await device.decryptResponseField(response.aesKey)
    } catch (error) {
      if (error instanceof V1EnvelopeError && error.stage !== 'parse') {
        throw error
      }
      throw new SignHandshakeError('decrypt-failed', '[miniapp] aes-key envelope is malformed')
    }
    return { aesKey: assertPlainAesKey(plaintext), hkdfInfo: response.hkdfInfo }
  }

  try {
    return await request()
  } catch (error) {
    // 本地 key 与 server 登记不一致（server 里还是别的公钥 / 旧 key）→ force 重新登记后重取一次。
    // 40012 已在嵌套请求的 recoverCrypto 里处理；这里只兜“信封解不开”的换钥不一致。
    if (!(error instanceof V1EnvelopeError)) throw error
  }

  await recoverDeviceRegistration()
  return request()
}

/**
 * 确保本机签名材料就绪（aesKey + hkdfInfo 内存缓存）。单飞；`force=true` 先清内存缓存再重取
 * （40112/40113 自愈路径）。返回的 aesKey 是**明文**，只可交给 HMAC 派生 / 签名器，不得日志 / 落盘。
 */
export async function ensureSigningCredentials(
  options: { force?: boolean } = {},
): Promise<SignHandshakeCredentials> {
  if (readSessionKey() === '') {
    throw new SignHandshakeError(
      'session-unavailable',
      '[miniapp] session has no signing root (sessionKey); login is required',
    )
  }

  if (options.force === true) {
    aesKey = ''
    hkdfInfo = ''
  }
  if (aesKey !== '') return { aesKey, hkdfInfo }
  if (pendingEnsure !== null) return pendingEnsure

  setStatus('loading')
  pendingEnsure = (async () => {
    try {
      // 首次登记 / force 换钥都要先 PoP 写公钥缓存；server 对「force + 同公钥」幂等。
      // 先登记再取 aesKey：也能覆盖 server 丢公钥缓存（40012）之外的“旧公钥不一致”场景。
      await recoverDeviceRegistration()
      const next = await fetchAesKey()
      aesKey = next.aesKey
      hkdfInfo = next.hkdfInfo
      setStatus('ready')
      return next
    } catch (error) {
      aesKey = ''
      hkdfInfo = ''
      setStatus('error')
      if (error instanceof SignHandshakeError || error instanceof V1EnvelopeError) throw error
      throw error
    } finally {
      pendingEnsure = null
    }
  })()
  return pendingEnsure
}

/**
 * 测试用：清空 transport / 内存缓存 / 状态（不删 storage；设备 RSA 模块另调用其 reset）。
 */
export function resetMiniAppSignHandshakeForTests(): void {
  transport = null
  devicePort = createDefaultDevicePort()
  aesKey = ''
  hkdfInfo = ''
  pendingEnsure = null
  pendingRegister = null
  status = 'idle'
  statusListeners.clear()
  autoResetBlocked = null
  oldKeyProofBlocked = null
  resetDeviceRsaModuleForTests()
}

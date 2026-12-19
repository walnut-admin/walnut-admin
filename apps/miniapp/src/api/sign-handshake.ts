import { SecurityRoutes } from '@walnut/contract'
import { base64ToBytes, bytesToUtf8 } from '@walnut/crypto-sdk'
import { DEFAULT_BROWSER_SIGN_HKDF_INFO } from '@walnut/sign-sdk'
import { ensureDeviceRsa, resetDeviceRsaModuleForTests } from '@/utils/device-rsa'
import { decryptV1ResponseField, V1EnvelopeError } from '@/utils/v1-envelope'
import { getAuthSession } from './auth-token'

/**
 * miniapp 登录后握手（R2 PoP + `/aes-key`）与签名材料内存态。登录（@NativePreAuth）拿 AT + sessionKey
 * 后依次 `challenge(force:true)` → 设备私钥解 nonce → `initial` → `aes-key`（v1 信封）→ 明文 aesKey。
 * native 的 `/sign/*` 需 AT + x-device-id（server 校验绑定）。R2-B：`force` 覆盖不同的旧公钥时
 * challenge 带 `previousChallenge`（旧公钥密文）→ 必须解出 `previousNonce`；本机没有旧私钥
 * → `old-key-proof-required` → 自动 `POST /security/sign/reset`（server 强制 AT 绑定 + 高敏验证，
 * 缺证明 40119 原样抛出）→ 首次登记；只重试一次。40112/40113 清内存重握手；不降级 / 不存半成品。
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
 * 只做 PoP 登记（不取 aesKey）；单飞。R2-B 丢钥自愈：`old-key-proof-required` → 调一次
 * `POST /security/sign/reset`（已认证 + 设备绑定 + 高敏验证由 server 强制；native 登录后即重新
 * 登录证明；缺证明 40119 原样抛出）→ 重走一次首次登记。只重试一次：reset 后仍要旧 proof 则
 * 直接抛 `old-key-proof-required`，绝不循环。
 */
export function recoverDeviceRegistration(): Promise<string> {
  if (pendingRegister !== null) return pendingRegister

  pendingRegister = (async () => {
    const client = requireTransport()
    const device = await devicePort.ensure()

    try {
      return await registerOnce(client, device)
    } catch (error) {
      if (!(error instanceof SignHandshakeError) || error.code !== 'old-key-proof-required') {
        throw error
      }
    }

    // 旧钥丢失：已认证 + 高敏验证放行后 service 端清 RSA 公钥 / aesKey / ticket（旧 cookie 仍有效）。
    await client.post({ url: SecurityRoutes.SIGN_RESET, data: {} })
    return await registerOnce(client, device)
  })().finally(() => {
    pendingRegister = null
  })

  return pendingRegister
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
  resetDeviceRsaModuleForTests()
}

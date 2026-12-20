import type { BusinessFetchRequestConfig } from '@walnut/request/fetch'
import type { CryptoRecoveryInput, SignerInput } from '@walnut/request/types'
import type { DeviceRsaManager } from './device-rsa'
import type { MobileCryptoRuntime } from './runtime'
import type { SignRecoveryRequirement } from './sign-recovery'
import type { MobileCryptoMode } from './webcrypto'
import type { SessionStore } from '@/session/session'
import {
  AuthRoutes,
  WalnutAdminConstAppResponseCode as Code,
  SecurityRoutes,
} from '@walnut/contract'
import { generateSignNonce } from '@walnut/sign-sdk/protocol'
import { MOBILE_APP_SIGN_UA } from '@/http/clientType'
import { isAccessTokenUsable } from '@/session/jwt'
import { createDeviceRsaManager } from './device-rsa'
import { createMobileCryptoRuntime } from './runtime'
import { buildBrowserSignHeaders } from './sign-engine'
import { readSignRecoveryRequirement, SignKeyResetRequiredError } from './sign-recovery'

/**
 * mobile-app 登录后 RSA 握手 + 浏览器式签名管理器（Round6 A/B，M1）：refresh → 设备 RSA →
 * challenge(force) → 解 nonce → initial(PoP) → /aes-key（v1 信封）→ aesKey；带签请求双因子 HKDF。
 * 自愈各一次：40112/40113 重握手；40012 recoverCrypto；40099 重新 challenge；40605 refresh。
 * R2-B：challenge 带 previousChallenge → 解 previousNonce；旧私钥丢失 → 自动
 * `POST /security/sign/reset`（server 强制 fresh-login / 内联凭据；缺证明 40119 原样抛出）→ 首次登记；
 * 每次握手最多 reset 一次。reset 被拒（40119 / 40000 / 42900 / 会话类）→ 按 sessionKey 记住恢复需求：
 * 同一会话不再反复自动 reset（防烧限流），后续旧 proof 抛 `SignKeyResetRequiredError` 交恢复 UI。
 * 重新登录（新 sessionKey）或显式 `resetSigningKey` 成功后解除闸门。
 */

export interface MobileSigningMaterial {
  /** `/sign/aes-key` 解出的明文 AES key（base64url 字符串）。 */
  aesKey: string
  /** 随响应下发的 HKDF info（缺省 `walnut-admin-api-sign-v1`）。 */
  hkdfInfo: string
}

export interface MobileSigningPort {
  ensureSignMaterial: (force?: boolean) => Promise<MobileSigningMaterial | null>
  /**
   * 只读取**当前已缓存**的签名材料（不触发握手）供高价值响应签名验签（X-Response-Sign）使用；
   * 未握手 / 已失效返回 null → 验签端口 fail-closed。实现可不提供（单测 fake）。
   */
  peekSignMaterial?: () => MobileSigningMaterial | null
  invalidateSignMaterial: () => Promise<void>
  sign: (input: SignerInput) => Promise<Record<string, string>>
  recoverCrypto: (input: CryptoRecoveryInput) => Promise<boolean>
  reset?: () => void
  resetDeviceIdentity?: () => Promise<void>
  /** R2-B：显式安全重置（供恢复页带内联凭据重试 / 设置入口）；缺省实现不支持。 */
  resetSigningKey?: (input?: MobileSignResetInput) => Promise<MobileSigningMaterial | null>
}

export interface MobileCryptoSession extends MobileSigningPort {
  reset: () => void
  resetDeviceIdentity: () => Promise<void>
  /**
   * R2-B：显式安全重置签名密钥（旧钥丢失 / 40119 后带上高敏凭据重试）。
   * 调 `POST /security/sign/reset` → 清本地签名材料 → 重新握手（首次登记）。
   */
  resetSigningKey: (input?: MobileSignResetInput) => Promise<MobileSigningMaterial | null>
  /** 无秘密诊断：当前模式 / 是否有缓存材料 / 设备身份是否就绪。 */
  diagnose: () => {
    mode: MobileCryptoMode | null
    hasMaterial: boolean
    deviceCached: boolean
  }
}

export interface MobileCryptoSessionDeps {
  store: SessionStore
  /** 归一后的请求函数（与业务共用同一 fetch 客户端 / 同一策略与头）。 */
  request: <T = unknown>(config: BusinessFetchRequestConfig) => Promise<T>
  /** 单飞 refresh（AT 过期 / 40605 时）；失败按既有 refresh 失败矩阵收口并抛出。 */
  refreshSession: () => Promise<void>
  now?: () => number
  /** 单测注入签名 nonce（32 hex）；缺省按时间戳生成 `generateSignNonce`。 */
  nonce?: () => string
  /** 单测强制模式（默认按 WebCrypto 探测）。 */
  mode?: MobileCryptoMode
  /** 单测注入：替换真实 crypto runtime（RSA/AES/HKDF 原语）；缺省按 WebCrypto 探测创建。 */
  runtimeFactory?: () => Promise<MobileCryptoRuntime>
}

const DEFAULT_HKDF_INFO = 'walnut-admin-api-sign-v1'
const HANDSHAKE_PATHS: ReadonlySet<string> = new Set([
  SecurityRoutes.SIGN_CHALLENGE,
  SecurityRoutes.SIGN_INITIAL,
  SecurityRoutes.SIGN_AES_KEY,
])

interface SignChallengeResponse {
  challengeId?: unknown
  challenge?: unknown
  previousChallenge?: unknown
  expiresAt?: unknown
}

export interface MobileSignResetInput {
  method?: 'mfa' | 'sms' | 'email'
  credential?: string
}

/** R2-B：服务端要求旧私钥 proof，而本机当前设备私钥解不开旧公钥密文 → 需要安全重置。 */
export class PreviousSigningKeyProofRequiredError extends Error {
  readonly code = 'old-key-proof-required'

  constructor() {
    super('[mobile-app] RSA sign handshake requires proof of the previous signing key')
    this.name = 'PreviousSigningKeyProofRequiredError'
  }
}

interface SignAesKeyResponse {
  aesKey?: unknown
  hkdfInfo?: unknown
}

function errorCodeOf(error: unknown): number | undefined {
  if (error === null || typeof error !== 'object') return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'number' && Number.isFinite(code) ? code : undefined
}

function isHandshakePath(path: string): boolean {
  return HANDSHAKE_PATHS.has(path)
}

function isAuthenticationPath(path: string): boolean {
  return path === AuthRoutes.REFRESH || path === AuthRoutes.SIGNOUT
}

function handshakeError(message: string): Error {
  return new Error(`[mobile-app] RSA sign handshake failed: ${message}`)
}

function validateAesKey(value: unknown): string {
  if (typeof value !== 'string' || value.length < 16 || value.length > 256 || /\s/.test(value)) {
    throw handshakeError('aes-key response is malformed')
  }
  return value
}

export function createMobileCryptoSession(deps: MobileCryptoSessionDeps): MobileCryptoSession {
  const { store, request, refreshSession } = deps
  const now = deps.now ?? Date.now

  let runtimePromise: Promise<MobileCryptoRuntime> | null = null
  let deviceManager: DeviceRsaManager | null = null
  let material: MobileSigningMaterial | null = null
  let inFlight: Promise<MobileSigningMaterial> | null = null
  let boundSessionKey: string | null = null
  let generation = 0
  /**
   * 自动 reset 被拒后按会话记住恢复需求：同一会话内不再重复自动 reset（R2-B）。
   * 新登录（sessionKey 变化）或显式 reset 成功后清空；仅内存态，不落盘。
   */
  let autoResetBlocked: { sessionKey: string; requirement: SignRecoveryRequirement } | null = null

  function getRuntime() {
    if (runtimePromise === null) {
      const created =
        deps.runtimeFactory === undefined
          ? createMobileCryptoRuntime(deps.mode === undefined ? {} : { mode: deps.mode })
          : deps.runtimeFactory()
      runtimePromise = created.catch((error: unknown) => {
        runtimePromise = null
        throw error
      })
    }
    return runtimePromise
  }

  async function getDeviceManager(): Promise<DeviceRsaManager> {
    if (deviceManager === null) {
      const runtime = await getRuntime()
      deviceManager = createDeviceRsaManager({ store, runtime, now })
    }
    return deviceManager
  }

  function clearSigningState(): void {
    material = null
    inFlight = null
    boundSessionKey = null
    generation += 1
  }

  function reset(): void {
    clearSigningState()
  }

  // 登出 / 会话被清（含 401 终态、串端、重复认证）→ 清内存 aesKey；**设备 RSA 私钥保留**。
  store.subscribe?.(() => {
    if (store.getSession() === null) reset()
  })

  async function performHandshake(
    initialSession: NonNullable<ReturnType<SessionStore['getSession']>>,
  ) {
    const manager = await getDeviceManager()
    const runtime = await getRuntime()

    // 1) AT 过期：先走既有单飞 refresh（auth-sdk 单飞 + 陈旧守卫 + 失败矩阵），再用新 AT 握手。
    if (!isAccessTokenUsable(initialSession.accessToken, 60_000, now())) {
      await refreshSession()
      const refreshed = store.getSession()
      if (refreshed === null || refreshed.accessToken === '') {
        throw handshakeError('session is unavailable after refresh')
      }
    }

    // 恢复闸门按会话（sessionKey）：重新登录 = 新 sessionKey → 允许再自动 reset 一次。
    const sessionKeyNow = () => store.getSession()?.sessionKey ?? initialSession.sessionKey
    if (autoResetBlocked !== null && autoResetBlocked.sessionKey !== sessionKeyNow()) {
      autoResetBlocked = null
    }

    let popRetried = false
    let missingKeyRetried = false
    let bindingRefreshRetried = false
    let oldKeyResetAttempted = false

    for (;;) {
      try {
        const identity = await manager.ensureIdentity()

        // 2) challenge（force:true 同时覆盖首次登记与换钥；同钥 force 幂等且仍消费 challenge）
        const challenge = await request<SignChallengeResponse>({
          url: SecurityRoutes.SIGN_CHALLENGE,
          method: 'POST',
          data: { rsaPubKey: identity.publicKeyPem, force: true },
          _walnut: { policy: { auth: 'auto', sign: 'none', notify: 'none' } },
        })
        const challengeId = typeof challenge?.challengeId === 'string' ? challenge.challengeId : ''
        const encodedChallenge = typeof challenge?.challenge === 'string' ? challenge.challenge : ''
        if (challengeId === '' || challengeId.length > 128 || encodedChallenge === '') {
          throw handshakeError('challenge response is malformed')
        }

        // 3) 私钥解 OAEP challenge → nonce（RSA-OAEP-SHA256；与 /aes-key 同一把设备私钥）
        const nonce = await runtime.decryptChallenge(encodedChallenge, identity.privateKey)

        // R2-B：force 换钥时同一份 challenge 里还有旧公钥密文 → 用旧私钥（本机当前身份若仍是
        // 服务端登记的那把）解 previousNonce；解不开 = 旧私钥已丢失 → 走 reset。
        const previousChallenge =
          typeof challenge?.previousChallenge === 'string' && challenge.previousChallenge !== ''
            ? challenge.previousChallenge
            : undefined
        let previousNonce: string | undefined
        if (previousChallenge !== undefined) {
          try {
            previousNonce = await runtime.decryptChallenge(previousChallenge, identity.privateKey)
          } catch {
            throw new PreviousSigningKeyProofRequiredError()
          }
          if (previousNonce === '') throw new PreviousSigningKeyProofRequiredError()
        }

        // 4) initial（PoP：challengeId + 解出的 nonce；force 必须与 challenge 一致）
        const initial = await request<unknown>({
          url: SecurityRoutes.SIGN_INITIAL,
          method: 'POST',
          data: {
            rsaPubKey: identity.publicKeyPem,
            force: true,
            challengeId,
            nonce,
            ...(previousNonce === undefined ? {} : { previousNonce }),
          },
          _walnut: { policy: { auth: 'auto', sign: 'none', notify: 'none' } },
        })
        if (initial !== true && initial !== identity.publicKeyPem) {
          throw handshakeError('initial response did not confirm the submitted public key')
        }

        // 5) /sign/aes-key：响应 aesKey 是 v1 响应信封（RSA-OAEP key blob + AES-256-GCM cipher），
        //    不是明文 JSON；用同一设备私钥解开得 aesKey + 明文 hkdfInfo。
        const aesResponse = await request<SignAesKeyResponse>({
          url: SecurityRoutes.SIGN_AES_KEY,
          method: 'POST',
          _walnut: { policy: { auth: 'auto', sign: 'none', notify: 'none' } },
        })
        if (typeof aesResponse?.aesKey !== 'string' || aesResponse.aesKey === '') {
          throw handshakeError('aes-key response is missing the encrypted aesKey envelope')
        }
        const plaintext = await runtime.openV1ResponseField(aesResponse.aesKey, identity.privateKey)
        const aesKey = validateAesKey(plaintext)
        const hkdfInfo =
          typeof aesResponse.hkdfInfo === 'string' && aesResponse.hkdfInfo !== ''
            ? aesResponse.hkdfInfo
            : DEFAULT_HKDF_INFO
        if (hkdfInfo.length > 256) throw handshakeError('hkdfInfo is malformed')

        return { aesKey, hkdfInfo } satisfies MobileSigningMaterial
      } catch (error) {
        if (error instanceof PreviousSigningKeyProofRequiredError) {
          const sessionKey = sessionKeyNow()
          if (autoResetBlocked !== null && autoResetBlocked.sessionKey === sessionKey) {
            // 本会话的自动 reset 已被服务端拒绝（40119 / 40000 / 42900 / 会话类）→ 不再重复
            // 自动 reset（会烧 8 次/60s 限流、把真实原因盖成 42900）；交给恢复 UI。
            throw new SignKeyResetRequiredError(autoResetBlocked.requirement, error)
          }
          if (oldKeyResetAttempted) throw error
          oldKeyResetAttempted = true
          // 旧私钥丢失：已认证 + 设备绑定 + 高敏验证（native 登录后即「重新登录证明」）由
          // server 强制；缺证明时 request 抛 40119 → 记录恢复需求后原样上抛。
          try {
            await request<unknown>({
              url: SecurityRoutes.SIGN_RESET,
              method: 'POST',
              data: {},
              _walnut: { policy: { auth: 'auto', sign: 'none', notify: 'none' } },
            })
          } catch (resetError) {
            const requirement = readSignRecoveryRequirement(resetError)
            if (requirement !== null) {
              autoResetBlocked = { sessionKey, requirement }
            }
            throw resetError
          }
          continue
        }
        const code = errorCodeOf(error)
        if (code === Code.BAD_REQUEST_DATA_ERROR && !popRetried) {
          // 40099：challenge 过期 / nonce 不匹配等 PoP 失效 → 重新 challenge 一次。
          popRetried = true
          continue
        }
        if (code === Code.BAD_REQUEST_RSA_PUB_KEY_NOT_FOUND && !missingKeyRetried) {
          // 40012：服务端没有该设备公钥（30d 过期 / 被清）→ 重跑 challenge/initial 一次。
          missingKeyRetried = true
          continue
        }
        if (code === Code.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED && !bindingRefreshRetried) {
          // 40605：/sign/* 为 optional JWT，过期 AT 被吞成匿名再被 device 绑定拒绝；
          // 先 refresh 一次（若确为 deviceId 错配，refresh 后仍 40605 → 原样抛出）。
          bindingRefreshRetried = true
          await refreshSession()
          continue
        }
        throw error
      }
    }
  }

  async function ensureSignMaterial(force = false): Promise<MobileSigningMaterial | null> {
    const session = store.getSession()
    if (session === null || session.accessToken === '') return null
    if (typeof session.sessionKey !== 'string' || session.sessionKey === '') {
      throw handshakeError(
        'sessionKey is missing; browser-style dual-factor signing is unavailable',
      )
    }

    // 换会话（sessionKey 变）→ 旧 aesKey 不可复用；登出 / 新登录后必须重新握手。
    if (boundSessionKey !== null && boundSessionKey !== session.sessionKey) {
      clearSigningState()
    }
    if (force) clearSigningState()
    if (material !== null) return material
    if (inFlight !== null) return inFlight

    const runGeneration = (generation += 1)
    const run = performHandshake(session)
      .then((result) => {
        if (generation === runGeneration && store.getSession()?.sessionKey === session.sessionKey) {
          material = result
          boundSessionKey = session.sessionKey
        }
        return result
      })
      .finally(() => {
        if (inFlight === run) inFlight = null
      })
    inFlight = run
    return run
  }

  async function invalidateSignMaterial(): Promise<void> {
    clearSigningState()
  }

  async function sign(input: SignerInput): Promise<Record<string, string>> {
    const session = store.getSession()
    if (session === null || session.accessToken === '') return {}
    if (typeof session.sessionKey !== 'string' || session.sessionKey === '') {
      throw handshakeError('sessionKey is missing; refusing to send an unsigned business request')
    }
    const signingMaterial = input.material as MobileSigningMaterial | null | undefined
    if (
      signingMaterial === null ||
      signingMaterial === undefined ||
      typeof signingMaterial.aesKey !== 'string' ||
      signingMaterial.aesKey === ''
    ) {
      throw handshakeError('signing material is unavailable; refusing to downgrade')
    }
    const runtime = await getRuntime()
    const timestamp = now()
    const nonce = deps.nonce === undefined ? generateSignNonce(timestamp) : deps.nonce()
    return buildBrowserSignHeaders({
      mode: runtime.mode,
      method: input.method,
      path: input.path,
      ...(input.query === undefined ? {} : { query: input.query }),
      ...(input.wireBody === undefined
        ? input.body === undefined
          ? {}
          : { body: input.body }
        : { wireBody: input.wireBody }),
      headers: input.headers,
      sessionKey: session.sessionKey,
      material: signingMaterial,
      timestamp,
      nonce,
      ua: MOBILE_APP_SIGN_UA,
    })
  }

  async function recoverCrypto(input: CryptoRecoveryInput): Promise<boolean> {
    // 只认 40012（服务端无该设备 RSA 公钥）。40011 属请求字段解密（本轮未接字段加密），
    // 不在这里假装恢复。握手 / refresh 自身返回不进自愈，避免递归重放。
    if (input.error?.code !== Code.BAD_REQUEST_RSA_PUB_KEY_NOT_FOUND) return false
    if (isHandshakePath(input.path) || isAuthenticationPath(input.path)) return false
    try {
      clearSigningState()
      await ensureSignMaterial(true)
      return true
    } catch {
      return false
    }
  }

  async function resetDeviceIdentity(): Promise<void> {
    clearSigningState()
    const manager = await getDeviceManager()
    await manager.resetIdentity()
  }

  async function resetSigningKey(
    input: MobileSignResetInput = {},
  ): Promise<MobileSigningMaterial | null> {
    clearSigningState()
    await request<unknown>({
      url: SecurityRoutes.SIGN_RESET,
      method: 'POST',
      data: {
        ...(input.method === undefined ? {} : { method: input.method }),
        ...(input.credential === undefined || input.credential === ''
          ? {}
          : { credential: input.credential }),
      },
      _walnut: { policy: { auth: 'auto', sign: 'none', notify: 'none' } },
    })
    // 服务端已清旧公钥 / aesKey → 旧 proof 闸门不再适用；失败（40119 / 40000 / 42900…）时
    // 不改闸门，也不伪造成功（错误原样抛给恢复页）。
    autoResetBlocked = null
    return await ensureSignMaterial(true)
  }

  return {
    ensureSignMaterial,
    peekSignMaterial: () => material,
    invalidateSignMaterial,
    sign,
    recoverCrypto,
    reset,
    resetDeviceIdentity,
    resetSigningKey,
    diagnose: () => ({
      mode: runtimePromise === null ? null : (deviceManager?.mode ?? null),
      hasMaterial: material !== null,
      deviceCached: deviceManager?.peekIdentity() !== null,
    }),
  }
}

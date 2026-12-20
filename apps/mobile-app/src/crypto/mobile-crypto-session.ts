import type {
  DeviceHandshakeTransport,
  DeviceIdentity,
  DeviceIdPort,
  DeviceRsaPrivateKeyHandle,
  EnsureSigningMaterialOptions,
} from '@walnut/device-identity-sdk'
import type { BusinessFetchRequestConfig } from '@walnut/request/fetch'
import type { CryptoRecoveryInput, SignerInput } from '@walnut/request/types'
import type { MobileCryptoRuntime } from './runtime'
import type { SignRecoveryRequirement } from './sign-recovery'
import type { MobileCryptoMode } from './webcrypto'
import type { SessionStore } from '@/session/session'
import {
  AuthRoutes,
  WalnutAdminConstAppResponseCode as Code,
  SecurityRoutes,
} from '@walnut/contract'
import { createDeviceIdentity, isDeviceIdentityError } from '@walnut/device-identity-sdk'
import { generateSignNonce } from '@walnut/sign-sdk/protocol'
import { MOBILE_APP_SIGN_UA } from '@/http/clientType'
import { isAccessTokenUsable } from '@/session/jwt'
import { createMobileDeviceKeyAdapters } from './device-rsa'
import { createMobileCryptoRuntime } from './runtime'
import { buildBrowserSignHeaders } from './sign-engine'
import { readSignRecoveryRequirement, SignKeyResetRequiredError } from './sign-recovery'

/**
 * mobile-app 浏览器式签名材料管理器（**app 编排壳**）：设备 RSA 生命周期 / R2-B 旧钥 proof / 自动
 * reset 一次 / `/sign/aes-key` v1 解包与「解包失败 force 重登记一次」归 `@walnut/device-identity-sdk`
 * （`ensureSigningMaterial` / `resetKey`）；本文件只保留 mobile 专属策略：
 * - 40099 / 40012 / 40605 各自「一次」重试；AT 过期先单飞 refresh；会话级自动 reset 闸门；
 * - 恢复页错误面（`SignKeyResetRequiredError` / `PreviousSigningKeyProofRequiredError`）；
 * - 双因子 HKDF / HMAC 浏览器式签名（`sign` / `sign-engine`）与 `SigningPort` 形状；
 * - 材料内存缓存读取（`peekSignMaterial`）供响应验签；会话切换 / 登出清材料、设备 RSA 保留。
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
   * SDK `resetKey`：`POST /security/sign/reset` → 清本地签名材料 → 首次登记 → 重取 aesKey。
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

const HANDSHAKE_POLICY = {
  policy: { auth: 'auto' as const, sign: 'none' as const, notify: 'none' as const },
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

/** 从 SDK 错误链中找原始业务错误（FetchHttpError 数字码）——reset 40119 / 40099 等要原样抛出。 */
function findOriginalBusinessError(error: unknown): unknown {
  let current: unknown = error
  for (let depth = 0; depth < 8; depth += 1) {
    if (current === null || typeof current !== 'object') return undefined
    const code = (current as { code?: unknown }).code
    if (typeof code === 'number' && Number.isFinite(code)) return current
    current = (current as { cause?: unknown }).cause
  }
  return undefined
}

function isResetEndpointError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    (error as { path?: unknown }).path === SecurityRoutes.SIGN_RESET
  )
}

function isOldKeyError(error: unknown): boolean {
  return (
    isDeviceIdentityError(error) &&
    (error.code === 'old-key-proof-required' || error.code === 'previous-challenge-decrypt-failed')
  )
}

/** 把 SDK 错误 / 业务错误归一成 mobile 旧错误面（保留 40119 等业务码；旧 proof → 受控错误）。 */
function toMobileHandshakeError(error: unknown): unknown {
  const business = findOriginalBusinessError(error)
  if (business !== undefined) return business
  if (isOldKeyError(error)) return new PreviousSigningKeyProofRequiredError()
  if (isDeviceIdentityError(error) && error.code === 'transport-failed') {
    return error.cause === undefined ? error : error.cause
  }
  return error
}

export function createMobileCryptoSession(deps: MobileCryptoSessionDeps): MobileCryptoSession {
  const { store, request, refreshSession } = deps
  const now = deps.now ?? Date.now

  let runtimePromise: Promise<MobileCryptoRuntime> | null = null
  let runtimeMode: MobileCryptoMode | null = null
  let identityPromise: Promise<DeviceIdentity<DeviceRsaPrivateKeyHandle>> | null = null
  let identity: DeviceIdentity<DeviceRsaPrivateKeyHandle> | null = null
  let inFlight: Promise<MobileSigningMaterial> | null = null
  let boundSessionKey: string | null = null
  let generation = 0
  /**
   * 自动 reset 被拒后按会话记住恢复需求：同一会话内不再重复自动 reset（R2-B）。
   * 新登录（sessionKey 变化）或显式 reset 成功后清空；仅内存态，不落盘。
   */
  let autoResetBlocked: { sessionKey: string; requirement: SignRecoveryRequirement } | null = null

  function getRuntime(): Promise<MobileCryptoRuntime> {
    if (runtimePromise === null) {
      const created =
        deps.runtimeFactory === undefined
          ? createMobileCryptoRuntime(deps.mode === undefined ? {} : { mode: deps.mode })
          : deps.runtimeFactory()
      runtimePromise = created
        .then((runtime) => {
          runtimeMode = runtime.mode
          return runtime
        })
        .catch((error: unknown) => {
          runtimePromise = null
          throw error
        })
    }
    return runtimePromise
  }

  const deviceIdPort: DeviceIdPort = {
    read: () => store.getDeviceId() || null,
    write: (deviceId) => {
      store.setDeviceId(deviceId)
    },
    clear: () => {
      store.setDeviceId('')
    },
    register: async () => {
      throw new Error('[mobile-app] device id is managed by api/device.ts')
    },
  }

  function createTransport(): DeviceHandshakeTransport {
    return {
      async challenge(input) {
        return await request({
          url: SecurityRoutes.SIGN_CHALLENGE,
          method: 'POST',
          data: {
            rsaPubKey: input.rsaPubKey,
            force: input.force,
            ...(input.extra ?? {}),
          },
          _walnut: HANDSHAKE_POLICY,
        })
      },
      async initial(input) {
        return await request({
          url: SecurityRoutes.SIGN_INITIAL,
          method: 'POST',
          data: {
            rsaPubKey: input.rsaPubKey,
            force: input.force,
            challengeId: input.challengeId,
            nonce: input.nonce,
            ...(input.previousNonce === undefined ? {} : { previousNonce: input.previousNonce }),
            ...(input.extra ?? {}),
          },
          _walnut: HANDSHAKE_POLICY,
        })
      },
      async aesKey() {
        return await request({
          url: SecurityRoutes.SIGN_AES_KEY,
          method: 'POST',
          _walnut: HANDSHAKE_POLICY,
        })
      },
      async reset(input) {
        return await request({
          url: SecurityRoutes.SIGN_RESET,
          method: 'POST',
          data: input,
          _walnut: HANDSHAKE_POLICY,
        })
      },
    }
  }

  function getIdentity(): Promise<DeviceIdentity<DeviceRsaPrivateKeyHandle>> {
    if (identityPromise === null) {
      identityPromise = (async () => {
        const runtime = await getRuntime()
        const adapters = createMobileDeviceKeyAdapters({ store, runtime })
        identity = createDeviceIdentity<DeviceRsaPrivateKeyHandle>({
          deviceId: deviceIdPort,
          keyStore: adapters.keyStore,
          keyCrypto: adapters.keyCrypto,
          transport: createTransport(),
          hkdfInfoFallback: DEFAULT_HKDF_INFO,
        })
        return identity
      })().catch((error: unknown) => {
        identityPromise = null
        throw error
      })
    }
    return identityPromise
  }

  function clearSigningState(): void {
    try {
      identity?.clearSigningMaterial()
    } catch {
      // 尚未创建实例 / 清理失败不阻塞会话收尾。
    }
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

  function peekCached(sessionKey: string): MobileSigningMaterial | null {
    if (boundSessionKey !== sessionKey || identity === null) return null
    const material = identity.readSigningMaterial()
    if (material === null) return null
    return { aesKey: material.aesKey, hkdfInfo: material.hkdfInfo }
  }

  async function performHandshake(
    initialSession: NonNullable<ReturnType<SessionStore['getSession']>>,
  ): Promise<MobileSigningMaterial> {
    const currentIdentity = await getIdentity()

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

    for (;;) {
      const sessionKey = sessionKeyNow()
      const gated = autoResetBlocked !== null && autoResetBlocked.sessionKey === sessionKey
      const autoRecover: EnsureSigningMaterialOptions['autoRecover'] = gated ? 'none' : 'reset-once'
      try {
        const material = await currentIdentity.ensureSigningMaterial({
          force: true,
          registerForce: true,
          autoRecover,
          // 旧 native 语义：challenge 带 previousChallenge 时用当前钥尝试解旧 proof（解不开 → reset）。
          useCurrentKeyAsPreviousProof: true,
        })
        return { aesKey: material.aesKey, hkdfInfo: material.hkdfInfo }
      } catch (error) {
        const business = findOriginalBusinessError(error)
        if (business !== undefined) {
          if (isResetEndpointError(business)) {
            const requirement = readSignRecoveryRequirement(business)
            if (requirement !== null) autoResetBlocked = { sessionKey, requirement }
          }
          const code = errorCodeOf(business)
          if (code === Code.BAD_REQUEST_DATA_ERROR && !popRetried) {
            // 40099：challenge 过期 / nonce 不匹配等 PoP 失效 → 重新 challenge 一次。
            popRetried = true
            continue
          }
          if (code === Code.BAD_REQUEST_RSA_PUB_KEY_NOT_FOUND && !missingKeyRetried) {
            // 40012：服务端没有该设备公钥（30d 过期 / 被清）→ 重跑 challenge/initial/aes-key 一次。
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
          throw business
        }

        if (isOldKeyError(error)) {
          if (autoResetBlocked !== null && autoResetBlocked.sessionKey === sessionKey) {
            // 本会话的自动 reset 已被服务端拒绝（40119 / 40000 / 42900 / 会话类）→ 不再重复
            // 自动 reset（会烧 8 次/60s 限流、把真实原因盖成 42900）；交给恢复 UI。
            throw new SignKeyResetRequiredError(autoResetBlocked.requirement, error)
          }
          // reset 成功但重新 challenge 仍带 previousChallenge（异常服务端）→ 不二次 reset。
          throw new PreviousSigningKeyProofRequiredError()
        }
        throw toMobileHandshakeError(error)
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
    if (inFlight !== null) return inFlight
    if (!force) {
      const cached = peekCached(session.sessionKey)
      if (cached !== null) return cached
    }

    const runGeneration = (generation += 1)
    const run = performHandshake(session)
      .then((result) => {
        if (generation === runGeneration && store.getSession()?.sessionKey === session.sessionKey) {
          boundSessionKey = session.sessionKey
        } else {
          // 会话在握手期间变化 → 结果不归属当前会话，清掉 SDK 内存材料（不缓存半成品）。
          identity?.clearSigningMaterial()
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
    const currentIdentity = await getIdentity()
    // 删本地设备 RSA（SDK `removeLocalKey`：清 key + 材料）；不动 deviceId / 会话。
    await currentIdentity.removeLocalKey()
  }

  async function resetSigningKey(
    input: MobileSignResetInput = {},
  ): Promise<MobileSigningMaterial | null> {
    const session = store.getSession()
    const sessionKey = session?.sessionKey ?? ''
    clearSigningState()
    try {
      const material = await (await getIdentity()).resetKey(input, { registerForce: true })
      // 服务端已清旧公钥 / aesKey → 旧 proof 闸门不再适用；失败时上面已抛出，闸门保持。
      autoResetBlocked = null
      if (session !== null && sessionKey !== '') boundSessionKey = sessionKey
      return { aesKey: material.aesKey, hkdfInfo: material.hkdfInfo }
    } catch (error) {
      if (isOldKeyError(error)) throw new PreviousSigningKeyProofRequiredError()
      throw toMobileHandshakeError(error)
    }
  }

  return {
    ensureSignMaterial,
    peekSignMaterial: () => identity?.readSigningMaterial() ?? null,
    invalidateSignMaterial,
    sign,
    recoverCrypto,
    reset,
    resetDeviceIdentity,
    resetSigningKey,
    diagnose: () => ({
      mode: runtimeMode,
      hasMaterial:
        identity?.readSigningMaterial() !== null && identity?.readSigningMaterial() !== undefined,
      deviceCached: (identity?.peekKeyInfo() ?? null) !== null,
    }),
  }
}

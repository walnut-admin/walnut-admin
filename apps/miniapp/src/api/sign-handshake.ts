import type { DeviceIdentity, DeviceRsaPrivateKeyHandle } from '@walnut/device-identity-sdk'
import type { ErrorKind } from '@walnut/request/types'
import type { SignRecoveryRequirement } from './sign-recovery'
import { SecurityRoutes } from '@walnut/contract'
import { DeviceIdentityError, isDeviceIdentityError } from '@walnut/device-identity-sdk'
import { MiniAppHttpError } from '@/http/http-client'
import {
  configureMiniAppSignDevice,
  getMiniAppDeviceIdentity,
  isMiniAppSignTransportConfigured,
  resetDeviceRsaModuleForTests,
} from '@/utils/device-rsa'
import { getAuthSession } from './auth-token'
import { readSignRecoveryRequirement } from './sign-recovery'

/**
 * miniapp 登录后签名材料握手（R2 PoP + `/aes-key`）的 **app 编排壳**：设备 RSA 生命周期 / PoP /
 * R2-B 旧钥 proof / `/aes-key` v1 解包与「解包失败 force 重登记一次」归 `@walnut/device-identity-sdk`
 * （`ensureSigningMaterial` / `registerKey` / `resetKey`）；本文件只保留 miniapp 专属策略：
 * - 会话级自动 reset 闸门（reset 被拒后同一 sessionKey 不再反复 reset；新登录 / 显式 reset 成功解除）；
 * - 自动 reset 被拒 / 重登记仍要求旧 proof → 恢复需求交恢复页；业务码错误（40119 / 40099 / 40012…）
 *   原样抛出；状态订阅与内存缓存读取；测试替身注入（→ device-rsa 的 `configureMiniAppSignDevice`）。
 */

export interface SignHandshakeTransport {
  post: (config: { url: string; data?: unknown }) => Promise<unknown>
}

export interface SignHandshakeCredentials {
  readonly aesKey: string
  readonly hkdfInfo: string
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

let pendingEnsure: Promise<SignHandshakeCredentials> | null = null
let pendingRegister: Promise<string> | null = null
let resetPending: Promise<SignHandshakeCredentials> | null = null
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
  devicePort?: Parameters<typeof configureMiniAppSignDevice>[0]['devicePort']
}): void {
  configureMiniAppSignDevice(next)
}

/** 当前内存缓存（未握手 / 已失效为 null；不触发网络）。 */
export function getCachedSigningCredentials(): SignHandshakeCredentials | null {
  const material = getMiniAppDeviceIdentity().readSigningMaterial()
  if (material === null) return null
  return { aesKey: material.aesKey, hkdfInfo: material.hkdfInfo }
}

/** 只丢内存里的 aesKey / hkdfInfo（onHide 零化 / 测试）；不动设备 RSA 与 server 状态。 */
export function clearSignHandshakeMemory(): void {
  getMiniAppDeviceIdentity().clearSigningMaterial()
  if (status === 'ready') setStatus('idle')
}

function readSessionKey(): string {
  return getAuthSession()?.sessionKey ?? ''
}

function requireTransport(): void {
  if (!isMiniAppSignTransportConfigured()) {
    throw new SignHandshakeError(
      'transport-not-configured',
      '[miniapp] sign handshake transport is not configured',
    )
  }
}

/** 从 SDK / 业务错误链里找原始 app 错误（MiniAppHttpError 数字码 / SignHandshakeError）。 */
function findAppError(error: unknown): unknown {
  let current: unknown = error
  for (let depth = 0; depth < 8; depth += 1) {
    if (current instanceof SignHandshakeError) return current
    if (current !== null && typeof current === 'object') {
      const code = (current as { code?: unknown }).code
      if (typeof code === 'number' && Number.isFinite(code)) return current
      current = (current as { cause?: unknown }).cause
      continue
    }
    return undefined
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

/** 会话切换后解除旧会话的恢复闸门（按 sessionKey 绑定）。 */
function refreshGates(sessionKey: string): void {
  if (autoResetBlocked !== null && autoResetBlocked.sessionKey !== sessionKey) {
    autoResetBlocked = null
  }
  if (oldKeyProofBlocked !== null && oldKeyProofBlocked.sessionKey !== sessionKey) {
    oldKeyProofBlocked = null
  }
}

function hasGate(sessionKey: string): boolean {
  return (
    (autoResetBlocked !== null && autoResetBlocked.sessionKey === sessionKey) ||
    (oldKeyProofBlocked !== null && oldKeyProofBlocked.sessionKey === sessionKey)
  )
}

/**
 * SDK 错误 → miniapp 错误面：原始 MiniAppHttpError / SignHandshakeError 原样抛（reset 被拒时快照
 * 会话级恢复闸门）；old-key proof 类已落闸 → 重放恢复错误，reset-once 后仍要求旧 proof → 落闸并抛
 * `SignHandshakeError('old-key-proof-required')`；其余映射旧 code（malformed / initial-failed 等）。
 */
function translateHandshakeError(
  error: unknown,
  sessionKey: string,
  autoRecover: 'none' | 'reset-once',
  explicitReset: boolean,
): unknown {
  const appError = findAppError(error)
  if (appError !== undefined) {
    if (!explicitReset && isResetEndpointError(appError)) {
      const requirement = readSignRecoveryRequirement(appError)
      if (requirement !== null) {
        const snapshot = snapshotResetFailure(appError, requirement, sessionKey)
        if (snapshot !== null) autoResetBlocked = snapshot
      }
    }
    return appError
  }
  if (!isDeviceIdentityError(error)) return error

  if (
    error.code === 'old-key-proof-required' ||
    error.code === 'previous-challenge-decrypt-failed'
  ) {
    if (autoResetBlocked !== null && autoResetBlocked.sessionKey === sessionKey) {
      // 本会话自动 reset 已被拒 → 不重复打 SIGN_RESET，交恢复页（同形 MiniAppHttpError）。
      return blockedAutoResetError(autoResetBlocked)
    }
    if (oldKeyProofBlocked !== null && oldKeyProofBlocked.sessionKey === sessionKey) {
      return new SignHandshakeError('old-key-proof-required', oldKeyProofBlocked.message)
    }
    if (!explicitReset && autoRecover === 'reset-once') {
      // reset 成功但重新 challenge 仍带 previousChallenge（异常 / 并发服务端）→ 落闸，不二次 reset。
      const message =
        '[miniapp] the server still requires proof of the previous signing key after reset'
      oldKeyProofBlocked = { sessionKey, message }
      return new SignHandshakeError('old-key-proof-required', message)
    }
    return new SignHandshakeError(
      'old-key-proof-required',
      '[miniapp] the server requires proof of the previous signing key and the local private key cannot provide it',
    )
  }
  if (error.code === 'malformed-response') {
    return new SignHandshakeError('malformed-response', '[miniapp] challenge response is malformed')
  }
  if (error.code === 'initial-rejected') {
    return new SignHandshakeError('initial-failed', '[miniapp] sign initial was rejected')
  }
  if (error.code === 'aes-key-rejected') {
    return new SignHandshakeError('malformed-response', '[miniapp] aes-key response is malformed')
  }
  if (error.code === 'material-decrypt-failed' || error.code === 'crypto-unavailable') {
    return new SignHandshakeError(
      'decrypt-failed',
      '[miniapp] aes-key envelope could not be decrypted',
    )
  }
  if (error.code === 'transport-failed') {
    // 无业务码的传输 / 业务错误：保持旧语义——把原始底层错误抛给调用方（不吞成通用文案）。
    return error.cause === undefined ? error : error.cause
  }
  return error
}

function credentialFromMaterial(material: {
  aesKey: string
  hkdfInfo: string
}): SignHandshakeCredentials {
  return { aesKey: material.aesKey, hkdfInfo: material.hkdfInfo }
}

async function runEnsureHandshake(
  identity: DeviceIdentity<DeviceRsaPrivateKeyHandle>,
  sessionKey: string,
): Promise<SignHandshakeCredentials> {
  refreshGates(sessionKey)
  const autoRecover = hasGate(sessionKey) ? 'none' : 'reset-once'
  try {
    const material = await identity.ensureSigningMaterial({
      force: true,
      registerForce: MINIAPP_SIGN_HANDSHAKE_FORCE,
      autoRecover,
      useCurrentKeyAsPreviousProof: true,
    })
    return credentialFromMaterial(material)
  } catch (error) {
    throw translateHandshakeError(error, sessionKey, autoRecover, false)
  }
}

/**
 * 只做 PoP 登记（challenge → 解 nonce → initial），不取 aesKey。单飞：并发 40012 自愈只登记一次。
 * 成功后 server 公钥缓存 = 本机设备公钥（force 覆盖会清 server 旧 aesKey → 随后重取 `/aes-key`）。
 * R2-B 丢钥：SDK `registerKey({ autoRecover:'reset-once' })` 自动 reset 一次；reset 被拒 / reset 后
 * 仍要求旧 proof → 按会话落闸，后续直接抛恢复错误（不反复烧 reset 限流）。
 */
export function recoverDeviceRegistration(): Promise<string> {
  if (pendingRegister !== null) return pendingRegister

  pendingRegister = (async () => {
    requireTransport()
    const sessionKey = readSessionKey()
    refreshGates(sessionKey)
    const autoRecover = hasGate(sessionKey) ? 'none' : 'reset-once'
    try {
      const info = await getMiniAppDeviceIdentity().registerKey({
        force: MINIAPP_SIGN_HANDSHAKE_FORCE,
        autoRecover,
        useCurrentKeyAsPreviousProof: true,
        // 40012 同钥重登记：保留已缓存 aesKey（旧行为；server 同时丢 aesKey 会 40113 再重取）。
        keepSigningMaterial: true,
      })
      return info.publicKeyPem
    } catch (error) {
      throw translateHandshakeError(error, sessionKey, autoRecover, false)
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
 * R2-B：显式安全重置本机签名密钥（恢复页用）：SDK `resetKey(input, { registerForce:true })` =
 * `POST /security/sign/reset`（可带内联 MFA 凭据；server 仍强制 AT + 设备绑定 + fresh-login /
 * 高敏验证）→ 首次登记 + 取 aesKey。失败原样抛出（不改闸门、不伪造成功）。
 */
export async function resetSigningKey(
  input: SignHandshakeResetInput = {},
): Promise<SignHandshakeCredentials> {
  requireTransport()
  if (resetPending !== null) return resetPending
  const sessionKey = readSessionKey()
  setStatus('loading')
  resetPending = (async () => {
    try {
      const material = await getMiniAppDeviceIdentity().resetKey(input, { registerForce: true })
      // 服务端已清旧公钥 / aesKey → 旧 proof 闸门不再适用；失败时上面已抛出，闸门保持。
      autoResetBlocked = null
      oldKeyProofBlocked = null
      setStatus('ready')
      return credentialFromMaterial(material)
    } catch (error) {
      setStatus('error')
      throw translateHandshakeError(error, sessionKey, 'none', true)
    } finally {
      resetPending = null
    }
  })()
  return resetPending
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
  requireTransport()

  const identity = getMiniAppDeviceIdentity()
  if (options.force === true) {
    identity.clearSigningMaterial()
  } else {
    const cached = getCachedSigningCredentials()
    if (cached !== null) return cached
    if (pendingEnsure !== null) return pendingEnsure
  }
  if (pendingEnsure !== null) return pendingEnsure

  setStatus('loading')
  pendingEnsure = (async () => {
    try {
      const next = await runEnsureHandshake(identity, readSessionKey())
      setStatus('ready')
      return next
    } catch (error) {
      setStatus('error')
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
  pendingEnsure = null
  pendingRegister = null
  resetPending = null
  status = 'idle'
  statusListeners.clear()
  autoResetBlocked = null
  oldKeyProofBlocked = null
  resetDeviceRsaModuleForTests()
}

// 统一导出当前使用的 SDK 错误类型，供上层（恢复页 / request）做类型判定（不改变 app 语义）。
export { DeviceIdentityError }

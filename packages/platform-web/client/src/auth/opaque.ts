import type { IOpaqueClientError, IOpaqueIdentifierType } from '@walnut/contract'
import { OpaqueClientError, OpaqueIdentifierType } from '@walnut/contract'
import { normalizePassword } from './password'

/**
 * 共享 OPAQUE 客户端协议原语（admin / mobile-app 共用）。
 *
 * - `@serenity-kit/opaque` 含内联 WASM，惰性加载：首次认证动作才拉 chunk 并等 `ready`；
 * - server identifier（对应 server `app.name`）由调用方传入，本模块不硬编码宿主标识；
 * - 所有 start / finish 腿都对口令做 NFKC 归一化（与 `password.ts` 同一入口），保证
 *   注册、登录、改密、忘记口令使用的口令字节一致。
 */

type OpaqueModule = typeof import('@serenity-kit/opaque')

const OPAQUE_SMS_PATTERN = /^\+?\d[\d\s-]{7,}$/

let opaqueModulePromise: Promise<OpaqueModule> | null = null

/** 惰性加载 OPAQUE 客户端模块（失败后允许下次重试）。 */
export function loadOpaque(): Promise<OpaqueModule> {
  opaqueModulePromise ??= import('@serenity-kit/opaque')
    .then(async (module) => {
      await module.ready
      return module
    })
    .catch((error: unknown) => {
      opaqueModulePromise = null
      throw error
    })

  return opaqueModulePromise
}

export class OpaqueServerStaticKeyMismatchError extends Error {
  readonly code = OpaqueClientError.SERVER_STATIC_KEY_MISMATCH
  readonly actualServerStaticPublicKey?: string

  constructor(actualServerStaticPublicKey?: string) {
    super('OPAQUE server static public key mismatch')
    this.name = 'OpaqueServerStaticKeyMismatchError'
    this.actualServerStaticPublicKey = actualServerStaticPublicKey
  }
}

/**
 * 统一 OPAQUE 登录 identifierType 识别（与服务端 `detectOpaqueIdentifierType` 同口径）：
 * 含 `@` → email；手机号形态 → sms；其余 → userName。
 */
export function detectOpaqueIdentifierType(identifier: string): IOpaqueIdentifierType {
  const trimmed = identifier.trim()

  if (trimmed.includes('@')) {
    return OpaqueIdentifierType.EMAIL
  }

  if (OPAQUE_SMS_PATTERN.test(trimmed)) {
    return OpaqueIdentifierType.SMS
  }

  return OpaqueIdentifierType.USER_NAME
}

export interface OpaqueLoginStartResult {
  /** OPAQUE clientLoginState（finish 时原样传回） */
  state: string
  /** OPAQUE startLoginRequest（发给 server start） */
  start: string
}

export interface OpaqueLoginFinishInput {
  state: string
  response: string
  password: string
  /** canonical account identifier（OPAQUE identifiers.client） */
  identifier: string
  /** server app.name（OPAQUE identifiers.server） */
  serverIdentifier: string
  expectedServerStaticPublicKey?: string
  /** 公钥不匹配时优先抛出的自定义错误（缺省返回 `serverStaticKeyMismatch` 失败结果） */
  serverStaticKeyMismatchError?: Error
}

export type OpaqueLoginFinishResult =
  | {
      ok: true
      /** OPAQUE finishLoginRequest（发给 server finish） */
      finish: string
      exportKey: string
      serverStaticPublicKey: string
    }
  | {
      ok: false
      error: IOpaqueClientError
    }

export interface OpaqueRegistrationStartResult {
  /** OPAQUE clientRegistrationState（finish 时原样传回） */
  state: string
  /** OPAQUE registrationRequest（发给 server start） */
  registrationRequest: string
}

export interface OpaqueRegistrationFinishInput {
  state: string
  response: string
  password: string
  /** canonical account identifier（OPAQUE identifiers.client） */
  identifier: string
  /** server app.name（OPAQUE identifiers.server） */
  serverIdentifier: string
  expectedServerStaticPublicKey?: string
  /** 公钥不匹配时抛出的自定义错误（缺省 `OpaqueServerStaticKeyMismatchError`） */
  serverStaticKeyMismatchError?: Error
}

export interface OpaqueRegistrationFinishResult {
  /** OPAQUE registrationRecord（发给 server finish） */
  registrationRecord: string
  exportKey: string
  serverStaticPublicKey: string
}

export async function startOpaqueLogin(password: string): Promise<OpaqueLoginStartResult> {
  const opaque = await loadOpaque()
  const { clientLoginState, startLoginRequest } = opaque.client.startLogin({
    password: normalizePassword(password),
  })

  return { state: clientLoginState, start: startLoginRequest }
}

export async function finishOpaqueLogin(
  input: OpaqueLoginFinishInput,
): Promise<OpaqueLoginFinishResult> {
  const opaque = await loadOpaque()
  const result = opaque.client.finishLogin({
    clientLoginState: input.state,
    loginResponse: input.response,
    password: normalizePassword(input.password),
    identifiers: {
      client: input.identifier,
      server: input.serverIdentifier,
    },
  })

  // undefined 通常意味着口令错误（或 identifiers / serverSetup 不一致）
  if (result === undefined) {
    return { ok: false, error: OpaqueClientError.PASSWORD_ERROR }
  }

  if (
    input.expectedServerStaticPublicKey !== undefined &&
    result.serverStaticPublicKey !== input.expectedServerStaticPublicKey
  ) {
    if (input.serverStaticKeyMismatchError !== undefined) {
      throw input.serverStaticKeyMismatchError
    }
    return { ok: false, error: OpaqueClientError.SERVER_STATIC_KEY_MISMATCH }
  }

  return {
    ok: true,
    finish: result.finishLoginRequest,
    exportKey: result.exportKey,
    serverStaticPublicKey: result.serverStaticPublicKey,
  }
}

export async function startOpaqueRegistration(
  password: string,
): Promise<OpaqueRegistrationStartResult> {
  const opaque = await loadOpaque()
  const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
    password: normalizePassword(password),
  })

  return { state: clientRegistrationState, registrationRequest }
}

export async function finishOpaqueRegistration(
  input: OpaqueRegistrationFinishInput,
): Promise<OpaqueRegistrationFinishResult> {
  const opaque = await loadOpaque()
  const result = opaque.client.finishRegistration({
    clientRegistrationState: input.state,
    registrationResponse: input.response,
    password: normalizePassword(input.password),
    identifiers: {
      client: input.identifier,
      server: input.serverIdentifier,
    },
  })

  if (
    input.expectedServerStaticPublicKey !== undefined &&
    result.serverStaticPublicKey !== input.expectedServerStaticPublicKey
  ) {
    throw (
      input.serverStaticKeyMismatchError ??
      new OpaqueServerStaticKeyMismatchError(result.serverStaticPublicKey)
    )
  }

  return {
    registrationRecord: result.registrationRecord,
    exportKey: result.exportKey,
    serverStaticPublicKey: result.serverStaticPublicKey,
  }
}

/** 敏感操作再认证：与登录同一 OPAQUE 旧口令交换，仅命名空间 / 端点不同。 */
export function startOpaqueReauth(password: string): Promise<OpaqueLoginStartResult> {
  return startOpaqueLogin(password)
}

export function finishOpaqueReauth(
  input: OpaqueLoginFinishInput,
): Promise<OpaqueLoginFinishResult> {
  return finishOpaqueLogin(input)
}

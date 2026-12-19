import type { IOpaqueClientError } from '@walnut/contract'
import type { SyncRandomSource } from './random-pool'
import { OpaqueClientError, OpaqueIdentifierType } from '@walnut/contract'
import { initOpaque, client as opaqueGlueClient } from '@/wasm/opaque_bg_glue'
import { normalizePassword } from './password-policy'

/**
 * 小程序 OPAQUE 客户端适配层（WXWebAssembly）。
 *
 * - wasm / glue 来自 `@serenity-kit/opaque@1.1.0` 的提取与改写（见 extract-wasm-assets.ts）；
 * - `instantiate` 注入：生产走 weapp-vite `?init` 的 WXWebAssembly 路径加载，Node 单测走
 *   原生 `WebAssembly.instantiate(bytes, imports)` 验证同一份二进制 / glue；
 * - 同步随机数由 `SyncRandomSource` 预取池提供（动作前 ensureCapacity，耗尽 / 未初始化 fail-closed）；
 * - 口令统一 NFKC 归一化；server identifier / 静态公钥由调用方注入（默认 `walnut-admin` + env）；
 * - 错误码与 `@walnut/contract` 的 `OpaqueClientError` 对齐；未知错误向上抛由 API 层映射。
 */

export interface OpaqueGlueClient {
  startLogin: (params: { password: string }) => {
    clientLoginState: string
    startLoginRequest: string
  }
  finishLogin: (params: {
    clientLoginState: string
    loginResponse: string
    password: string
    identifiers: { client: string; server: string }
  }) =>
    | {
        finishLoginRequest: string
        sessionKey: string
        exportKey: string
        serverStaticPublicKey: string
      }
    | undefined
  startRegistration: (params: { password: string }) => {
    clientRegistrationState: string
    registrationRequest: string
  }
  finishRegistration: (params: {
    clientRegistrationState: string
    registrationResponse: string
    password: string
    identifiers: { client: string; server: string }
  }) => {
    registrationRecord: string
    exportKey: string
    serverStaticPublicKey: string
  }
}

const glueClient = opaqueGlueClient as unknown as OpaqueGlueClient

export interface OpaqueLoginStartResult {
  state: string
  start: string
}

export interface OpaqueLoginFinishInput {
  state: string
  response: string
  password: string
  /** canonical account identifier（OPAQUE identifiers.client） */
  identifier: string
  serverIdentifier: string
  expectedServerStaticPublicKey?: string
}

export type OpaqueLoginFinishResult =
  | {
      ok: true
      finish: string
      sessionKey: string
      exportKey: string
      serverStaticPublicKey: string
    }
  | {
      ok: false
      error: IOpaqueClientError
    }

export interface OpaqueRegistrationStartResult {
  state: string
  registrationRequest: string
}

export interface OpaqueRegistrationFinishInput {
  state: string
  response: string
  password: string
  identifier: string
  serverIdentifier: string
  expectedServerStaticPublicKey?: string
}

export interface OpaqueRegistrationFinishResult {
  registrationRecord: string
  exportKey: string
  serverStaticPublicKey: string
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

export class OpaqueWasmUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OpaqueWasmUnavailableError'
  }
}

export interface OpaqueWasmAdapterOptions {
  /** 路径 / 字节实例化回调（返回 {instance,module} / instance / exports 均可） */
  instantiate: (imports: Record<string, unknown>) => Promise<unknown>
  randomSource: SyncRandomSource
  /** 兼容性：单测可覆盖 glue client（真实协议测试走默认 glue）。 */
  client?: OpaqueGlueClient
}

export interface OpaqueWasmAdapter {
  ensureReady: () => Promise<void>
  startLogin: (password: string) => Promise<OpaqueLoginStartResult>
  finishLogin: (input: OpaqueLoginFinishInput) => Promise<OpaqueLoginFinishResult>
  startRegistration: (password: string) => Promise<OpaqueRegistrationStartResult>
  finishRegistration: (
    input: OpaqueRegistrationFinishInput,
  ) => Promise<OpaqueRegistrationFinishResult>
}

/** 与服务端 detectOpaqueIdentifierType 同口径：email / sms / userName。 */
export function detectOpaqueIdentifierType(
  identifier: string,
): (typeof OpaqueIdentifierType)[keyof typeof OpaqueIdentifierType] {
  const trimmed = identifier.trim()
  if (trimmed.includes('@')) return OpaqueIdentifierType.EMAIL
  if (/^\+?\d[\d\s-]{7,}$/.test(trimmed)) return OpaqueIdentifierType.SMS
  return OpaqueIdentifierType.USER_NAME
}

export function createOpaqueWasmAdapter(options: OpaqueWasmAdapterOptions): OpaqueWasmAdapter {
  const client = options.client ?? glueClient
  let readyPromise: Promise<void> | null = null

  async function ensureReady(): Promise<void> {
    readyPromise ??= (async () => {
      try {
        await options.randomSource.ensureCapacity(512)
        await initOpaque({
          instantiate: options.instantiate,
          fillRandom: (view: ArrayBufferView) => options.randomSource.fillRandom(view),
        })
      } catch (error) {
        throw new OpaqueWasmUnavailableError(
          error instanceof Error ? error.message : 'OPAQUE wasm initialization failed',
        )
      }
    })().catch((error: unknown) => {
      readyPromise = null
      throw error
    })
    return readyPromise
  }

  async function prepare(): Promise<void> {
    await ensureReady()
    await options.randomSource.ensureCapacity(512)
  }

  return {
    ensureReady,
    async startLogin(password: string): Promise<OpaqueLoginStartResult> {
      await prepare()
      const result = client.startLogin({ password: normalizePassword(password) })
      return { state: result.clientLoginState, start: result.startLoginRequest }
    },
    async finishLogin(input: OpaqueLoginFinishInput): Promise<OpaqueLoginFinishResult> {
      await prepare()
      const result = client.finishLogin({
        clientLoginState: input.state,
        loginResponse: input.response,
        password: normalizePassword(input.password),
        identifiers: { client: input.identifier, server: input.serverIdentifier },
      })

      if (result === undefined || result === null) {
        return { ok: false, error: OpaqueClientError.PASSWORD_ERROR }
      }

      if (
        input.expectedServerStaticPublicKey !== undefined &&
        input.expectedServerStaticPublicKey !== '' &&
        result.serverStaticPublicKey !== input.expectedServerStaticPublicKey
      ) {
        return { ok: false, error: OpaqueClientError.SERVER_STATIC_KEY_MISMATCH }
      }

      return {
        ok: true,
        finish: result.finishLoginRequest,
        sessionKey: result.sessionKey,
        exportKey: result.exportKey,
        serverStaticPublicKey: result.serverStaticPublicKey,
      }
    },
    async startRegistration(password: string): Promise<OpaqueRegistrationStartResult> {
      await prepare()
      const result = client.startRegistration({ password: normalizePassword(password) })
      return {
        state: result.clientRegistrationState,
        registrationRequest: result.registrationRequest,
      }
    },
    async finishRegistration(
      input: OpaqueRegistrationFinishInput,
    ): Promise<OpaqueRegistrationFinishResult> {
      await prepare()
      const result = client.finishRegistration({
        clientRegistrationState: input.state,
        registrationResponse: input.response,
        password: normalizePassword(input.password),
        identifiers: { client: input.identifier, server: input.serverIdentifier },
      })

      if (
        input.expectedServerStaticPublicKey !== undefined &&
        input.expectedServerStaticPublicKey !== '' &&
        result.serverStaticPublicKey !== input.expectedServerStaticPublicKey
      ) {
        throw new OpaqueServerStaticKeyMismatchError(result.serverStaticPublicKey)
      }

      return {
        registrationRecord: result.registrationRecord,
        exportKey: result.exportKey,
        serverStaticPublicKey: result.serverStaticPublicKey,
      }
    },
  }
}

import type { SignerInput, SignerPort } from '@walnut/request/types'
import type {
  SessionKeyManager,
  SessionKeySignedHeaders,
  SessionKeySignInput,
} from '@walnut/session-key-sdk'
import type { AdminPreAuthRequestSigner } from './preauth-crypto'
import { isSessionKeyError } from '@walnut/session-key-sdk'
import { isUndefined, omitBy } from 'lodash-es'
import { AxiosQsParamsSerializer } from '../params'

/**
 * admin Sign v3 请求签名 adapter（纯映射 + 选版），不 import store / API / 组合根。
 * **v3-only**：未登录 / MFA-pending → 设备 `pk1-` 的 v3-pre；已登录 → v3（sk1，no-key 时 ensure
 * 后重签一次）；无 pk1 / manager 不可用 → 抛错（绝不回 v2）。canonical 由 sign-sdk/protocol 单一实现。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */

/** 本地「无可用 active key」类错误：可尝试 ensure 登记后重签一次（不是服务端拒绝）。 */
const V3_ENSURE_RETRY_CODES = new Set(['no-key', 'key-lost'])

function serializeParams(params: Record<string, unknown> | undefined): string {
  const cleanParams = omitBy((params ?? {}) as Record<string, unknown>, (value) =>
    isUndefined(value),
  )
  return Object.keys(cleanParams).length ? AxiosQsParamsSerializer(cleanParams) : ''
}

/**
 * `SignerInput` → `SessionKeySignInput`（v3），与 wire 同源：`url` 作 path（自带 query 由 protocol
 * 合并），params 走 `AxiosQsParamsSerializer`；wireBody 优先，headers 原样供 SDK 读 content-type /
 * `X-Sign-Ticket`。
 */
export function toAdminV3SignInput(input: SignerInput): SessionKeySignInput {
  const paramsStr = serializeParams(input.params)
  const base: SessionKeySignInput = {
    method: input.method,
    path: input.url !== '' ? input.url : input.path,
    ...(paramsStr === '' ? {} : { query: paramsStr }),
    headers: input.headers,
    ...(Number.isFinite(input.now) ? { now: input.now } : {}),
  }
  if (input.wireBody !== undefined) return { ...base, wireBody: input.wireBody }
  if (input.body !== undefined) return { ...base, body: input.body }
  return base
}

export interface AdminHybridSignerOptions {
  /** 当前会话 sid（读内存 AT，无会话返回 null）。 */
  getSid: () => string | null
  /** 懒取 session-key manager；不可用（IDB / WebCrypto 缺失）返回 null → 抛错（不回 v2）。 */
  getManager: () => Promise<SessionKeyManager | null>
  /** 进入 canonical 的 UA（admin/desktop 实际 `navigator.userAgent`）。 */
  getUa: () => string
  /** 本会话处于 MFA-pending（status 报 `mfa_pending`）→ 用 pk1 / v3-pre 完成 MFA 收尾。 */
  isMfaPending: (sid: string) => boolean
  /** `pk1-` / `v3-pre` 签名器（未登录 / MFA-pending 用；无 key 返回 null → 抛错）。 */
  preauthSigner?: AdminPreAuthRequestSigner
  /** 本地还没有 pk1 时的懒登记（设备 RSA PoP 登记 preAuthKey）；最多重试一次。 */
  ensurePreAuthKey?: () => Promise<void>
}

function normalizeV3Headers(headers: SessionKeySignedHeaders): Record<string, string> {
  return {
    'X-Sign-Version': headers['X-Sign-Version'],
    'X-Sign': headers['X-Sign'],
    'X-Timestamp': headers['X-Timestamp'],
    'X-Nonce': headers['X-Nonce'],
    ...(headers['X-Sign-Ticket'] === undefined
      ? {}
      : { 'X-Sign-Ticket': headers['X-Sign-Ticket'] }),
  }
}

async function preAuthV3OrThrow(
  options: AdminHybridSignerOptions,
  input: SignerInput,
  reason: string,
): Promise<Record<string, string>> {
  if (options.preauthSigner === undefined) {
    throw new Error(`[admin] ${reason}: pre-auth P-256 signer unavailable`)
  }
  const signInput = toAdminV3SignInput(input)
  let headers = await options.preauthSigner.sign(signInput)
  if (headers === null && options.ensurePreAuthKey !== undefined) {
    // 本地还没有 pk1（新装设备 / 被清理）：先登记设备级 preAuthKey，再用新 key 重签一次。
    await options.ensurePreAuthKey()
    headers = await options.preauthSigner.sign(signInput)
  }
  if (headers === null) {
    throw new Error(`[admin] ${reason}: pre-auth P-256 key unavailable (v3-pre required)`)
  }
  return headers
}

/**
 * 混合签名器（`SignerPort`）：请求签 v3-only —— 未登录 / MFA-pending → v3-pre（pk1）；
 * 其余 → v3（sk1，no-key 时 ensure 后重签一次）；每次新 timestamp + nonce。
 */
export function createAdminHybridSigner(options: AdminHybridSignerOptions): SignerPort {
  return {
    async sign(input: SignerInput): Promise<Record<string, string>> {
      const sid = options.getSid()
      if (sid === null) return preAuthV3OrThrow(options, input, 'unauthenticated request')
      if (options.isMfaPending(sid)) {
        return preAuthV3OrThrow(options, input, 'MFA-pending request')
      }

      let manager: SessionKeyManager | null = null
      try {
        manager = await options.getManager()
      } catch {
        manager = null
      }
      if (manager === null) {
        throw new Error('[admin] session-key manager unavailable; cannot sign v3 (no v2 fallback)')
      }

      const signOnce = async (): Promise<Record<string, string>> => {
        // getSid 固定成本次签名捕获的 sid：避免 await 期间换会话把两把 key 搞混。
        const signer = manager!.createSigner({ getSid: () => sid, ua: options.getUa() })
        const headers = await signer.sign(toAdminV3SignInput(input))
        return normalizeV3Headers(headers)
      }

      try {
        return await signOnce()
      } catch (error) {
        if (!isSessionKeyError(error) || !V3_ENSURE_RETRY_CODES.has(error.code)) throw error
        // 本地尚无 active sk1（登记丢失 / 尚未登记）：幂等 ensure 后重签一次；仍失败原样抛出。
        await manager.ensureRegistered(sid)
        return await signOnce()
      }
    },
  }
}

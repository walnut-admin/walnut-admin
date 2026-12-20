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
 * admin Sign v3 请求签名 adapter（纯映射 + 混合选版），不 import store / API / 组合根。
 * - toAdminV3SignInput：与 v2 同源（AxiosQsParamsSerializer / url 自带 query / 请求层 wireBody /
 *   headers 的 content-type 与 X-Sign-Ticket）；canonical 由 @walnut/sign-sdk/protocol 单一实现。
 * - createAdminHybridSigner：有 active 会话 key → v3；未登录 / 无 key / 已回退 → v2。
 *   本地 no-key/key-lost/session-changed/session-revoked → v2（交 40125/40127 定自愈/终态）；
 *   40126/40129 不在 signer 静默降级（由 @walnut/request 受控重签 / 回退）。
 *   未登录（无 sid）且有设备 `pk1-` pre-auth key → v3-pre（`preauthSigner`）；无 key → v2。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */

/** v3 本地签名失败但仍允许以 v2 发出的「无可用 key」类错误（非服务端拒绝）。 */
const V3_LOCAL_FALLBACK_CODES = new Set([
  'no-key',
  'key-lost',
  'session-changed',
  'session-revoked',
])

function serializeParams(params: Record<string, unknown> | undefined): string {
  const cleanParams = omitBy((params ?? {}) as Record<string, unknown>, (value) =>
    isUndefined(value),
  )
  return Object.keys(cleanParams).length ? AxiosQsParamsSerializer(cleanParams) : ''
}

/**
 * `SignerInput` → `SessionKeySignInput`（v3），与 v2 `toAdminSignableRequest` 同源：`url` 作 path
 *（自带 query 由 protocol 合并），params 走 `AxiosQsParamsSerializer`；wireBody 优先，headers
 * 原样供 SDK 读 content-type / `X-Sign-Ticket`。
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
  /** 现有 v2 签名器（admin `createAdminV2Signer`）：未登录 / 无 v3 key / 回退时使用。 */
  v2Signer: SignerPort
  /** 当前会话 sid（读内存 AT，无会话返回 null）。 */
  getSid: () => string | null
  /** 懒取 session-key manager；不可用（IDB / WebCrypto 缺失）返回 null → v2。 */
  getManager: () => Promise<SessionKeyManager | null>
  /** 进入 canonical 的 UA（admin/desktop 实际 `navigator.userAgent`）。 */
  getUa: () => string
  /** 本会话已粘性回退 v2（40129 / status off）→ 不再尝试 v3。 */
  isV3Suppressed?: (sid: string) => boolean
  /** 未登录 `pk1-` / `v3-pre` 签名器（无 key 返回 null → v2）。 */
  preauthSigner?: AdminPreAuthRequestSigner
  /** 未登录 v3-pre 已粘性回退 v2（40129 `v3_disabled`）→ 不再尝试 v3-pre。 */
  isPreAuthSuppressed?: () => boolean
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

/**
 * 混合签名器（`@walnut/request` 的 `SignerPort`）：登录后已登记会话 key 的请求走 v3；
 * 其余（未登录 / MFA-pending / 登记前 / 回退 / 无 key）保持 v2。每次调用 manager 重新
 * timestamp + nonce（重放 / 40126 重签不会复用旧签名）。
 */
export function createAdminHybridSigner(options: AdminHybridSignerOptions): SignerPort {
  return {
    async sign(input: SignerInput): Promise<Record<string, string>> {
      const sid = options.getSid()
      if (sid === null) {
        // 未登录：有设备级 `pk1-` pre-auth key 且未回退 → v3-pre；否则保持 v2 匿名。
        if (options.preauthSigner !== undefined && options.isPreAuthSuppressed?.() !== true) {
          const preAuthHeaders = await options.preauthSigner.sign(toAdminV3SignInput(input))
          if (preAuthHeaders !== null) return preAuthHeaders
        }
        return options.v2Signer.sign(input)
      }
      if (options.isV3Suppressed?.(sid) === true) {
        return options.v2Signer.sign(input)
      }

      let manager: SessionKeyManager | null = null
      try {
        manager = await options.getManager()
      } catch {
        manager = null
      }
      if (manager === null) return options.v2Signer.sign(input)

      try {
        // getSid 固定成本次签名捕获的 sid：避免 await 期间换会话把两把 key 搞混。
        const signer = manager.createSigner({ getSid: () => sid, ua: options.getUa() })
        const headers = await signer.sign(toAdminV3SignInput(input))
        return normalizeV3Headers(headers)
      } catch (error) {
        if (isSessionKeyError(error) && V3_LOCAL_FALLBACK_CODES.has(error.code)) {
          return options.v2Signer.sign(input)
        }
        throw error
      }
    },
  }
}

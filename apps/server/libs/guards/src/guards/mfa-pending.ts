import type { AuthSessionService } from '@walnut-server/auth'
import type { AppTechCacheMfaService } from '@walnut-server/cache'
import { SIGN_V3_REGISTER_FRESH_MS } from '@walnut/contract'
import { resolveSignDeviceSource } from './sign-device-source'

/**
 * MFA-pending 的受限 v3-pre 通道（请求签 v3-only）：AT 已发但 MFA 未完成 / 未登记 sk1 时，
 * 仅当服务端状态为 `state=none` + fresh≤5min + 已启用 MFA 且 verified cache 未命中，才允许
 * admin / desktop 浏览器载体用设备 `pk1-` 签 v3-pre 收尾 MFA；不看 AT `mfaVerified`（设备信任）。
 * 读取失败 / 依赖缺失 fail-closed；MFA 完成后客户端立即登记 sk1，普通已认证请求只走 v3。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md §4.7
 */

export type PendingV3PreReason =
  | 'pending_allowed'
  | 'session_missing'
  | 'native_carrier'
  | 'session_key_active'
  | 'session_key_revoked'
  | 'session_key_unknown'
  | 'not_fresh'
  | 'mfa_not_pending'
  | 'mfa_state_unknown'

export interface IPendingV3PreSession {
  createdAt?: number
  sessionKeys?: { state?: string } | null
}

export interface IPendingV3PreInput {
  session: IPendingV3PreSession | null | undefined
  now: number
  /** 原生载体（miniapp / mobile）没有 pk1，也不在 v3-pre 范围：直接拒。 */
  native?: boolean
  /** AT `mfaSetup`；显式 false = 账号未启用 MFA（无 pending 阶段）。 */
  mfaSetup?: boolean
  /**
   * 本会话 MFA verified cache 查询结果：`true` = 已完成 MFA；`false` / `null` = 未命中；
   * `'unavailable'` = 缓存不可用 / 读失败（fail-closed）。
   */
  mfaVerifiedCache: boolean | null | 'unavailable'
}

export interface IPendingV3PreDecision {
  allow: boolean
  reason: PendingV3PreReason
}

export function resolvePendingV3Pre(input: IPendingV3PreInput): IPendingV3PreDecision {
  if (input.native === true) return { allow: false, reason: 'native_carrier' }

  const { session, now } = input
  if (session === null || session === undefined) {
    return { allow: false, reason: 'session_missing' }
  }

  const state = session.sessionKeys?.state ?? 'none'
  if (state === 'active') return { allow: false, reason: 'session_key_active' }
  if (state === 'revoked') return { allow: false, reason: 'session_key_revoked' }
  if (state !== 'none') return { allow: false, reason: 'session_key_unknown' }

  if (typeof session.createdAt !== 'number') return { allow: false, reason: 'not_fresh' }
  const age = now - session.createdAt
  if (!Number.isFinite(age) || age < 0 || age > SIGN_V3_REGISTER_FRESH_MS) {
    return { allow: false, reason: 'not_fresh' }
  }

  // 显式未启用 MFA：没有 pending 阶段；登录后应立即登记 sk1 走 v3，不放行 v3-pre。
  if (input.mfaSetup === false) return { allow: false, reason: 'mfa_not_pending' }
  if (input.mfaVerifiedCache === true) return { allow: false, reason: 'mfa_not_pending' }
  if (input.mfaVerifiedCache === 'unavailable') {
    return { allow: false, reason: 'mfa_state_unknown' }
  }
  return { allow: true, reason: 'pending_allowed' }
}

export interface IPendingV3PreRequest {
  req: IWalnutAdminExpressRequest
  authSessionService: Pick<AuthSessionService, 'getAuthSessionRecord'>
  cacheMfaService?: Pick<AppTechCacheMfaService, 'getVerifiedCache'>
  /** 是否原生载体（guard 的 `profile.native`）；缺省按非 native 处理。 */
  native?: boolean
}

/**
 * 读取 `AuthSession` + 本会话 MFA verified cache，再交给纯决策 `resolvePendingV3Pre`。
 * 任何读取失败 / 缺字段都 fail-closed（allow=false）。device 取签名载体解析（与验签同口径）。
 */
export async function resolvePendingV3PreAllowance(
  input: IPendingV3PreRequest,
): Promise<IPendingV3PreDecision> {
  const { req, authSessionService, cacheMfaService } = input
  const user = req.user
  if (
    user === undefined ||
    user === null ||
    typeof user.userId !== 'string' ||
    user.userId === '' ||
    typeof user.sid !== 'string' ||
    user.sid === ''
  ) {
    return { allow: false, reason: 'session_missing' }
  }
  if (input.native === true) return { allow: false, reason: 'native_carrier' }

  const userId = user.userId
  const sid = user.sid
  const mfaSetup = user.mfaSetup

  const deviceResolution = resolveSignDeviceSource(req)
  if (!deviceResolution.ok) return { allow: false, reason: 'session_missing' }
  const { deviceId } = deviceResolution

  let session: Awaited<ReturnType<AuthSessionService['getAuthSessionRecord']>> = null
  try {
    session = await authSessionService.getAuthSessionRecord(userId, deviceId, sid)
  } catch {
    return { allow: false, reason: 'session_missing' }
  }

  let mfaVerifiedCache: boolean | null | 'unavailable' = 'unavailable'
  if (mfaSetup === false) {
    mfaVerifiedCache = false
  } else if (cacheMfaService !== undefined) {
    try {
      const verified = await cacheMfaService.getVerifiedCache(userId, deviceId, sid)
      mfaVerifiedCache = verified === true
    } catch {
      mfaVerifiedCache = 'unavailable'
    }
  }

  return resolvePendingV3Pre({
    session,
    now: Date.now(),
    ...(input.native === undefined ? {} : { native: input.native }),
    ...(mfaSetup === undefined ? {} : { mfaSetup }),
    mfaVerifiedCache,
  })
}

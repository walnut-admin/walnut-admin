import type { AuthSessionService } from '@walnut-server/auth'
import type { AppTechCacheMfaService } from '@walnut-server/cache'
import { SIGN_V3_REGISTER_FRESH_MS } from '@walnut/contract'
import { resolveSignDeviceSource } from './sign-device-source'

/**
 * `SIGN_V3_MODE=required` 下已认证 v2 的唯一受控宽限（V3R-01：服务端状态口径）。
 * 不看 AT `mfaVerified`（其语义是设备信任 `isTrusted`；MFA 后 untrusted / 备用码仍为 false）；
 * 仅当 `sessionKeys.state==='none'` + `createdAt` 5min 内 + 本会话 MFA verified cache 未命中
 * 才放行（`mfaSetup===false` 无 pending 阶段，fresh+none 窗口仍放行）；缓存不可用/未注入 → fail-closed。
 * 客户端 helper 识别方案：不要用 `mfaVerified`；用 `GET /auth/session-key/status` 的
 * `signVersions` / `registration`（或登录 / MFA verify 的显式信号）决定 v2 还是 ensure sk1 + v3。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md §4.7
 */

export type V2RequiredGraceReason =
  | 'grace_allowed'
  | 'session_missing'
  | 'session_key_active'
  | 'session_key_revoked'
  | 'session_key_unknown'
  | 'not_fresh'
  | 'mfa_already_verified'
  | 'mfa_state_unknown'

export interface IV2RequiredGraceSession {
  createdAt?: number
  sessionKeys?: { state?: string } | null
}

export interface IV2RequiredGraceInput {
  session: IV2RequiredGraceSession | null | undefined
  now: number
  /** AT `mfaSetup`；显式 false = 账号未启用 MFA。 */
  mfaSetup?: boolean
  /**
   * 本会话 MFA verified cache 查询结果：
   * `true` = 本会话已完成 MFA；`false` / `null` = 未命中（尚未完成）；
   * `'unavailable'` = 缓存不可用 / 读失败（fail-closed）。
   */
  mfaVerifiedCache: boolean | null | 'unavailable'
}

export interface IV2RequiredGraceDecision {
  allow: boolean
  reason: V2RequiredGraceReason
}

export function resolveV2RequiredGrace(input: IV2RequiredGraceInput): IV2RequiredGraceDecision {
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

  // 显式未启用 MFA：没有 pending 阶段；仅保留 fresh + state none 的短暂登记窗口。
  if (input.mfaSetup === false) return { allow: true, reason: 'grace_allowed' }

  // 已启用 MFA（或旧 payload 缺字段）：只有本会话尚未完成 MFA 才是 pending。
  if (input.mfaVerifiedCache === true) return { allow: false, reason: 'mfa_already_verified' }
  if (input.mfaVerifiedCache === 'unavailable') {
    return { allow: false, reason: 'mfa_state_unknown' }
  }
  return { allow: true, reason: 'grace_allowed' }
}

export interface IRequiredV2GraceRequest {
  req: IWalnutAdminExpressRequest
  authSessionService: Pick<AuthSessionService, 'getAuthSessionRecord'>
  cacheMfaService?: Pick<AppTechCacheMfaService, 'getVerifiedCache'>
}

/**
 * `required` 下已认证 v2 的宽限状态读取（V3R-01）：读 `AuthSession` + 本会话 MFA verified
 * cache，再交给纯决策 `resolveV2RequiredGrace`。任何读取失败 / 缺字段都 fail-closed
 * （返回 allow=false），不因异常放行 v2。deviceId 通过签名载体解析（与验签同一口径）。
 */
export async function resolveRequiredV2Grace(
  input: IRequiredV2GraceRequest,
): Promise<IV2RequiredGraceDecision> {
  const { req, authSessionService, cacheMfaService } = input
  const user = req.user
  if (
    user === undefined ||
    user === null ||
    typeof user.userId !== 'string' ||
    typeof user.sid !== 'string' ||
    user.sid === ''
  ) {
    return { allow: false, reason: 'session_missing' }
  }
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

  return resolveV2RequiredGrace({
    session,
    now: Date.now(),
    mfaSetup,
    mfaVerifiedCache,
  })
}

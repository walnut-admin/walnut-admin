import type { Logger } from '@nestjs/common'
import type { AppTechCacheAuthzService } from '@walnut-server/cache'
import type { AuthClientPolicyService } from '../client/client-policy.service'
import type { AuthSessionService } from '../session/session.service'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionAuthzVersionStale,
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionSessionAbsoluteExpired,
} from '@walnut-server/exceptions/business/auth'
import { RoleType } from '@walnut/contract'

/**
 * HTTP（JwtAccessTokenStrategy）与 WebSocket 握手共用的 AT 校验内核
 * （P1-8，2026-12-11 安全复审）。
 *
 * 判据顺序（与 HTTP 一致）：
 * 1. 会话记录存在（`AUTH:SESSIONS:<userId>:<deviceId>:<sid>`，sid 归一）；
 * 2. 绝对上限（session.absoluteExpiresAt）；
 * 3. AT claims（realm/ct）× 会话记录（含 share_token 放宽）；
 * 4. authzVersion（`av`）；
 * 5. 实时授权快照覆盖（快照缺失 / av 不一致时回退 payload）。
 *
 * 依赖以结构类型传入，避免 WS 侧为了复用把整个 Nest auth 模块图拖进来。
 */
export interface IAccessPayloadValidatorDeps {
  authSessionService: Pick<AuthSessionService, 'getAuthSessionRecord' | 'revokeSession'>
  cacheAuthzService: Pick<AppTechCacheAuthzService, 'isVersionCurrent' | 'getLiveSnapshot'>
  clientPolicyService: Pick<AuthClientPolicyService, 'isClientEnforced' | 'isShareTokenAllowed'>
  logger?: Pick<Logger, 'warn'>
}

export async function validateAccessPayload(
  payload: IWalnutAdminAccessTokenPayload,
  deviceId: string | undefined,
  deps: IAccessPayloadValidatorDeps,
): Promise<IWalnutAdminAccessTokenPayload> {
  const session =
    payload.sid == null || deviceId == null || deviceId === ''
      ? null
      : await deps.authSessionService.getAuthSessionRecord(payload.userId, deviceId, payload.sid)

  if (!session) {
    throw new WalnutAdminExceptionAccessTokenExpired()
  }

  // P1-6：绝对上限的 JWT 层兜底（HTTP / WS 同口径）
  if (session.absoluteExpiresAt !== undefined && session.absoluteExpiresAt <= Date.now()) {
    await deps.authSessionService.revokeSession(payload.userId, deviceId, payload.sid)
    throw new WalnutAdminExceptionSessionAbsoluteExpired()
  }

  // P1-2：AT claims（realm/ct）必须与会话记录一致（旧会话无字段按 admin/admin-web 兼容）
  const sessionRealm = session.realm ?? 'admin'
  const sessionClientType = session.clientType ?? 'admin-web'
  const tokenRealm = payload.realm ?? 'admin'
  const tokenClientType = payload.ct ?? 'admin-web'

  if (tokenRealm !== sessionRealm || tokenClientType !== sessionClientType) {
    const detail =
      `client mismatch: userId=${payload.userId}, ` +
      `tokenRealm=${tokenRealm}, sessionRealm=${sessionRealm}, ` +
      `tokenClient=${tokenClientType}, sessionClient=${sessionClientType}`

    const shareAllowed =
      tokenRealm === sessionRealm &&
      (await deps.clientPolicyService.isShareTokenAllowed(sessionRealm, sessionClientType))

    if (!shareAllowed && deps.clientPolicyService.isClientEnforced()) {
      deps.logger?.warn(`Access denied by AUTH_CLIENT_ENFORCE: ${detail}`)
      throw new WalnutAdminExceptionClientMismatch()
    }

    if (!shareAllowed) {
      deps.logger?.warn(`[AuthClientObserve] ${detail}`)
    }
  }

  // P0-2：授权版本比对（角色变更 / 禁用 / 软删 / 改密 / 全端登出后旧 AT 立即失效）
  const versionOk = await deps.cacheAuthzService.isVersionCurrent(payload.userId, payload.av)
  if (!versionOk) {
    throw new WalnutAdminExceptionAuthzVersionStale()
  }

  // P0-5：实时授权快照覆盖（快照 av 必须与 AT av 一致，否则回退 payload）。
  // P2 收口：用户级快照键内嵌 av（`AUTH:USER:AUTHZ:<userId>:<av>`），与 Provider 共读。
  const live = await deps.cacheAuthzService.getLiveSnapshot(payload.userId, payload.av ?? 0)
  if (live === null || live.av !== (payload.av ?? 0)) {
    if (live !== null) {
      deps.logger?.warn(
        `Ignore stale authz snapshot: userId=${payload.userId}, snapshotAv=${live.av}, tokenAv=${payload.av ?? 0}`,
      )
    }
    return payload
  }

  return {
    ...payload,
    roleIds: live.roleIds,
    roleNames: live.roleNames as RoleType[],
    roleMode: live.roleMode,
    currentRole: live.currentRole as string,
    currentRoleName: live.currentRoleName as RoleType,
    mfaSetup: live.mfaSetup,
  }
}

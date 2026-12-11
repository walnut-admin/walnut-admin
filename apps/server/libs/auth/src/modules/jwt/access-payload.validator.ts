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
import { getRealmByClientType, isBrowserClientType } from '@walnut/contract'

/**
 * HTTP/WS 共用的 AT 校验内核：
 * 0. 浏览器端设备通道：AT `ct` 为 admin-web/admin-desktop 只接受签名 cookie，
 *    `x-device-id` header 仅对 miniapp/mobile-app 生效；
 * 1. 会话记录存在（sid 归一）；
 * 2. 绝对上限；
 * 3. AT claims（realm/ct）× 会话记录（含 share_token 放宽）；
 * 4. authzVersion（`av`）；
 * 5. 实时授权快照覆盖；依赖以结构类型传入。
 */
export interface IAccessPayloadValidatorDeps {
  authSessionService: Pick<AuthSessionService, 'getAuthSessionRecord' | 'revokeSession'>
  cacheAuthzService: Pick<AppTechCacheAuthzService, 'isVersionCurrent' | 'getLiveSnapshot'>
  clientPolicyService: Pick<
    AuthClientPolicyService,
    'isClientEnforced' | 'isShareTokenAllowed' | 'isRealmEnforced'
  >
  logger?: Pick<Logger, 'warn'>
}

/**
 * 认证层使用的设备身份（带来源）。与 `@walnut-server/cookie` 的
 * `IWalnutAdminDeviceIdResolution` 结构同形，但这里只依赖结构类型，避免 auth lib
 * 为了一个类型反向 import cookie lib 的实现细节。
 */
export interface IAccessPayloadDeviceContext {
  deviceId: string
  source: 'cookie' | 'header'
}

export async function validateAccessPayload(
  payload: IWalnutAdminAccessTokenPayload,
  device: IAccessPayloadDeviceContext | undefined,
  deps: IAccessPayloadValidatorDeps,
): Promise<IWalnutAdminAccessTokenPayload> {
  // header `x-device-id` 没有签名持有证明：浏览器 AT 必须配签名 DEVICE_ID cookie，
  // 否则知道受害者 deviceId 即可从任意机器重放。非浏览器端没有 cookie jar，仍走 header。
  // 判据用 AT 的 `ct`（服务端签发）；缺省按最严格的 admin-web 处理。
  const tokenClientTypeForDevice = payload.ct ?? 'admin-web'
  if (isBrowserClientType(tokenClientTypeForDevice) && device?.source === 'header') {
    deps.logger?.warn(
      `Access denied: browser client ${tokenClientTypeForDevice} presented x-device-id instead of signed DEVICE_ID cookie`,
    )
    throw new WalnutAdminExceptionAccessTokenExpired()
  }

  const deviceId = device?.deviceId

  const session =
    payload.sid == null || deviceId == null || deviceId === ''
      ? null
      : await deps.authSessionService.getAuthSessionRecord(payload.userId, deviceId, payload.sid)

  if (!session) {
    throw new WalnutAdminExceptionAccessTokenExpired()
  }

  // 绝对上限的 JWT 层兜底（HTTP / WS 同口径）
  if (session.absoluteExpiresAt !== undefined && session.absoluteExpiresAt <= Date.now()) {
    await deps.authSessionService.revokeSession(payload.userId, deviceId, payload.sid)
    throw new WalnutAdminExceptionSessionAbsoluteExpired()
  }

  // AT claims（realm/ct）必须与会话记录一致（旧会话无字段按 admin/admin-web 兼容）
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

  // 账号域一致性（AUTH_REALM_ENFORCE）：会话的 client_type 推导出的 realm 必须
  // 等于会话记录 realm。观察模式允许两列不一致（跨域入口登录只告警），强制模式
  // 必须拒绝 —— 否则观察期留下的跨域旧会话在开关打开后仍能继续用旧 AT。
  const derivedRealm = getRealmByClientType(sessionClientType)
  if (derivedRealm !== sessionRealm) {
    const realmDetail =
      `realm mismatch: userId=${payload.userId}, sessionRealm=${sessionRealm}, ` +
      `derivedRealm=${derivedRealm}, sessionClient=${sessionClientType}`

    if (deps.clientPolicyService.isRealmEnforced()) {
      deps.logger?.warn(`Access denied by AUTH_REALM_ENFORCE: ${realmDetail}`)
      throw new WalnutAdminExceptionClientMismatch()
    }

    deps.logger?.warn(`[AuthRealmObserve] ${realmDetail}`)
  }

  // 授权版本比对（角色变更 / 禁用 / 软删 / 改密 / 全端登出后旧 AT 立即失效）
  const versionOk = await deps.cacheAuthzService.isVersionCurrent(payload.userId, payload.av)
  if (!versionOk) {
    throw new WalnutAdminExceptionAuthzVersionStale()
  }

  // 实时授权快照覆盖（快照 av 必须与 AT av 一致，否则回退 payload）。
  // 用户级快照键内嵌 av（`AUTH:USER:AUTHZ:<userId>:<av>`），与 Provider 共读。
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
    roleNames: live.roleNames,
    roleMode: live.roleMode,
    // 快照里 currentRole 可空（无有效角色）；AT 契约是 string —— 保持既有覆盖语义
    currentRole: live.currentRole as string,
    currentRoleName: live.currentRoleName,
    mfaSetup: live.mfaSetup,
  }
}

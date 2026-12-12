import type { Logger } from '@nestjs/common'
import type { AppTechCacheAuthzService } from '@walnut-server/cache'
import type { AuthMetricsService, IAuthMetricSource } from '@walnut-server/observability'
import type { AuthPolicyService } from '../admission/auth-policy.service'
import type { AuthClientPolicyService } from '../client/client-policy.service'
import type { AuthSessionService } from '../session/session.service'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionAuthzVersionStale,
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionClientNotAllowed,
  WalnutAdminExceptionSessionAbsoluteExpired,
} from '@walnut-server/exceptions/business/auth'
import { isBrowserClientType } from '@walnut/contract'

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
    'isClientEnforced' | 'isShareTokenAllowed' | 'isRealmEnforced' | 'resolve'
  >
  /** K4：身份一致性比较与旧开关判定统一由 admission policy 提供 */
  authPolicyService: Pick<AuthPolicyService, 'evaluateIdentityConsistency'>
  logger?: Pick<Logger, 'warn'>
  /**
   * R3-B0 指标（可选）。40120-40124 在**抛出点**计数一次；
   * `scope` 由调用方传（HTTP strategy = http，socket 握手 = ws）。
   * 不依赖异常过滤器：过滤器仍保留 R1 的日志行计数，Prometheus 不在那里再计一遍。
   */
  metrics?: Pick<AuthMetricsService, 'recordSecurityError'>
  scope?: IAuthMetricSource
  /**
   * K1：成功校验后的**事实回调**（可选）。只在 validate 即将成功返回时调用一次，
   * 入参是已应用实时授权快照覆盖的 payload + 会话 / realmFacts 原始事实。
   *
   * 契约：**不改变返回值与任何 401xx 语义**；不传即完全等价于旧行为（WS 握手、
   * 心跳等非 HTTP 调用方无需感知）。回调抛错由调用方处理（strategy 侧吞掉并告警，
   * 保证上下文写入失败不会改变认证结果）。
   */
  onFacts?: (facts: IAccessPayloadFacts) => void
}

/** 校验成功产出的一次性事实（HTTP strategy 用它组装 `req.auth.subject/session/realmFacts`） */
export interface IAccessPayloadFacts {
  /** 已通过全部校验（如需，已应用实时授权快照覆盖）的 payload */
  payload: IWalnutAdminAccessTokenPayload
  deviceId: string
  sessionId: string
  session: IWalnutAdminAuthSessionFacts
  realmFacts: IWalnutAdminAuthRealmFacts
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
  const scope: IAuthMetricSource = deps.scope ?? 'http'
  const recordSecurityError = (code: number) => deps.metrics?.recordSecurityError({ code, scope })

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
  const sessionId = payload.sid

  if (sessionId == null || deviceId == null || deviceId === '') {
    throw new WalnutAdminExceptionAccessTokenExpired()
  }

  const session = await deps.authSessionService.getAuthSessionRecord(
    payload.userId,
    deviceId,
    sessionId,
  )

  if (!session) {
    throw new WalnutAdminExceptionAccessTokenExpired()
  }

  // 绝对上限的 JWT 层兜底（HTTP / WS 同口径）
  if (session.absoluteExpiresAt !== undefined && session.absoluteExpiresAt <= Date.now()) {
    await deps.authSessionService.revokeSession(payload.userId, deviceId, sessionId)
    recordSecurityError(40123)
    throw new WalnutAdminExceptionSessionAbsoluteExpired()
  }

  // AT claims（realm/ct）必须与会话记录一致（旧会话无字段按 admin/admin-web 兼容）
  const sessionRealm = session.realm ?? 'admin'
  const sessionClientType = session.clientType ?? 'admin-web'
  const tokenRealm = payload.realm ?? 'admin'
  const tokenClientType = payload.ct ?? 'admin-web'

  // shareToken 只放宽「同 realm 的 ct 不一致」，跨 realm 永远不算一致（K1 I6）。
  // 只在既有不一致分支里读取策略，保持旧实现的选择性策略读（不放宽时不多一次查询）。
  let shareAllowed = false

  if (tokenRealm !== sessionRealm || tokenClientType !== sessionClientType) {
    shareAllowed =
      tokenRealm === sessionRealm &&
      (await deps.clientPolicyService.isShareTokenAllowed(sessionRealm, sessionClientType))
  }

  // K4：比较与两个旧开关的判定都收在 AuthPolicyService（JWT / WS / 刷新同源）。
  const identity = deps.authPolicyService.evaluateIdentityConsistency({
    tokenRealm,
    tokenClientType,
    sessionRealm,
    sessionClientType,
    shareAllowed,
  })

  if (identity.clientMismatch) {
    const detail =
      `client mismatch: userId=${payload.userId}, ` +
      `tokenRealm=${tokenRealm}, sessionRealm=${sessionRealm}, ` +
      `tokenClient=${tokenClientType}, sessionClient=${sessionClientType}`

    if (identity.enforceClient) {
      deps.logger?.warn(`Access denied by AUTH_CLIENT_ENFORCE: ${detail}`)
      recordSecurityError(40121)
      throw new WalnutAdminExceptionClientMismatch()
    }

    if (!shareAllowed) {
      deps.logger?.warn(`[AuthClientObserve] ${detail}`)
    }
  }

  // 账号域一致性（AUTH_REALM_ENFORCE）：会话的 client_type 推导出的 realm 必须
  // 等于会话记录 realm。观察模式允许两列不一致（跨域入口登录只告警），强制模式
  // 必须拒绝 —— 否则观察期留下的跨域旧会话在开关打开后仍能继续用旧 AT。
  if (identity.realmMismatch) {
    const realmDetail =
      `realm mismatch: userId=${payload.userId}, sessionRealm=${sessionRealm}, ` +
      `derivedRealm=${identity.derivedRealm}, sessionClient=${sessionClientType}`

    if (identity.enforceRealm) {
      deps.logger?.warn(`Access denied by AUTH_REALM_ENFORCE: ${realmDetail}`)
      recordSecurityError(40121)
      throw new WalnutAdminExceptionClientMismatch()
    }

    deps.logger?.warn(`[AuthRealmObserve] ${realmDetail}`)
  }

  /**
   * K1 realmFacts：AT × 会话的三方一致性唯一缓存（下游 RealmGuard 只读，不重查）。
   * `consistent = realm 相等 && (ct 相等 || shareToken 同 realm 放宽)`；
   * 跨 realm 即使策略允许 shareToken 也永远 false（I6）。
   */
  const realmFacts: IWalnutAdminAuthRealmFacts = {
    tokenRealm,
    tokenClientType,
    sessionRealm,
    sessionClientType,
    derivedRealm: identity.derivedRealm,
    consistent: identity.consistent,
  }

  const sessionFacts: IWalnutAdminAuthSessionFacts = {
    realm: sessionRealm,
    clientType: sessionClientType,
  }

  if (session.absoluteExpiresAt !== undefined) {
    sessionFacts.absoluteExpiresAt = session.absoluteExpiresAt
  }

  // 端被停用（policy.status=false）必须作用于**已签发**的 AT —— 否则「停用某端」
  // 只拦得住新登录/刷新，旧 AT 还能继续用到过期（最长一个 AT TTL）。判据用会话记录
  // 的 clientType（服务端签发时的权威值），不是 AT 自报。
  const policy = await deps.clientPolicyService.resolve(sessionRealm, sessionClientType)
  if (!policy.status) {
    deps.logger?.warn(
      `Access denied: client policy disabled for realm=${sessionRealm}, clientType=${sessionClientType} (userId=${payload.userId})`,
    )
    recordSecurityError(40122)
    throw new WalnutAdminExceptionClientNotAllowed()
  }

  // 授权版本比对（角色变更 / 禁用 / 软删 / 改密 / 全端登出后旧 AT 立即失效）
  const versionOk = await deps.cacheAuthzService.isVersionCurrent(payload.userId, payload.av, scope)
  if (!versionOk) {
    recordSecurityError(40120)
    throw new WalnutAdminExceptionAuthzVersionStale()
  }

  // 实时授权快照覆盖（快照 av 必须与 AT av 一致，否则回退 payload）。
  // 用户级快照键内嵌 av（`AUTH:USER:AUTHZ:<userId>:<av>`），与 Provider 共读。
  const live = await deps.cacheAuthzService.getLiveSnapshot(payload.userId, payload.av ?? 0)
  let validated: IWalnutAdminAccessTokenPayload

  if (live === null || live.av !== (payload.av ?? 0)) {
    if (live !== null) {
      deps.logger?.warn(
        `Ignore stale authz snapshot: userId=${payload.userId}, snapshotAv=${live.av}, tokenAv=${payload.av ?? 0}`,
      )
    }
    validated = payload
  } else {
    validated = {
      ...payload,
      roleIds: live.roleIds,
      roleNames: live.roleNames,
      roleMode: live.roleMode,
      // 快照里 currentRole 可空（无有效角色）；AT 契约同样允许 null（不再 as string 收窄）
      currentRole: live.currentRole,
      currentRoleName: live.currentRoleName,
      mfaSetup: live.mfaSetup,
    }
  }

  // 事实回调只影响"谁消费"，不影响返回值：无论是否提供回调都返回同一个 validated。
  deps.onFacts?.({
    payload: validated,
    deviceId,
    sessionId,
    session: sessionFacts,
    realmFacts,
  })

  return validated
}

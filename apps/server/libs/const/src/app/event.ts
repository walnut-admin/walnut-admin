/**
 * 领域事件（`@nestjs/event-emitter`，EventEmitterModule 默认 global）。
 *
 * R3-B1 起，`AUTH_SESSION_REVOKED` / `AUTH_AUTHZ_VERSION_BUMPED` / 策略失效 / OAuth SSE
 * 投递由 `AuthEventBusService` 统一发出：先本地 emit（本进程 socket 零延迟生效），再由
 * Redis pub/sub 广播到其他实例；订阅端把远端消息转成同名本地事件。监听器无需感知来源。
 *
 * 本地事件名保持既有字面量（`event.*`），与总线信封的 `type`（`auth.*`）是两套命名：
 * 本地事件名已进日志/测试，改字面量没有收益，映射收口在 `AuthEventBusService`。
 */
export const WalnutAdminConstAppEvent = {
  // used in inceptor to bind the log operate id for the deleted document
  LOG_OPERATE_DELETE: 'event.log.operate.created.delete',
  LOG_OPERATE_DELETE_MANY: 'event.log.operate.created.deleteMany',

  /**
   * 会话被撤销（`AuthSessionService.revokeSession` 的唯一出口发出）。
   *
   * 载荷表达撤销范围：只给 userId = 该用户全部设备；带 deviceId = 该设备；
   * 同时带 sessionId = 该设备上的指定会话。socket 层按范围断开已建立的连接。
   */
  AUTH_SESSION_REVOKED: 'event.auth.session.revoked',

  /**
   * 授权版本 INCR（角色变更 / 用户禁用或软删 / 切角色 / 改密 / 全端登出）。
   *
   * 旧 AT 的 `av` 已在 HTTP 面失效（40120），但**已建立的 socket 连接不会自动关** ——
   * 订阅方按 userId 断开该用户的全部实时连接，避免「权限已收、实时事件照收」。
   */
  AUTH_AUTHZ_VERSION_BUMPED: 'event.auth.authz.version.bumped',

  /**
   * 端级策略变更（R2 管理面写入 / after-commit 失效）：订阅端清本进程 60s Map 缓存。
   * 载荷缺省 clientType = 全部端失效。
   */
  AUTH_CLIENT_POLICY_CHANGED: 'event.auth.client_policy.changed',

  /** app_settings 变更（R3-B3 接线）：订阅端清 appSettings 进程内 memo。 */
  APP_SETTING_CHANGED: 'event.app.setting.changed',

  /**
   * Policy Center 策略值 / 模式变更（after-commit）：订阅端清本进程运行期策略缓存，
   * 以及 `auth.client-policy` 的 60s Map 缓存。载荷 `{ key }`；缺省 key = 全部失效。
   */
  AUTH_POLICY_CHANGED: 'event.auth.policy.changed',

  /**
   * OAuth 登录结果已写入 Redis（TTL 30s）：各实例按 channelHash 尝试 `GETDEL` 并本地投递。
   * 总线只传 hash，不把 accessToken / sessionKey 放上 pub/sub。
   */
  AUTH_OAUTH_SSE_READY: 'event.auth.oauth.sse.ready',
} as const

/** `AUTH_SESSION_REVOKED` 的载荷：字段缺省 = 该维度不限制（越少限制范围越大） */
export interface IWalnutAdminAuthSessionRevokedEvent {
  userId: string
  deviceId?: string
  sessionId?: string
}

/** `AUTH_AUTHZ_VERSION_BUMPED` 的载荷 */
export interface IWalnutAdminAuthzVersionBumpedEvent {
  userId: string
  version: number
}

/** `AUTH_CLIENT_POLICY_CHANGED` 的载荷：缺省 = 整表；只给 realm = 该域全部端 */
export interface IWalnutAdminAuthClientPolicyChangedEvent {
  realm?: string
  clientType?: string
}

/** `APP_SETTING_CHANGED` 的载荷：空数组 / 缺省 = 整表失效 */
export interface IWalnutAdminAppSettingChangedEvent {
  keys: string[]
}

/** `AUTH_POLICY_CHANGED` 的载荷：策略族 key；缺省 = 整表失效 */
export interface IWalnutAdminPolicyChangedEvent {
  key?: string
}

/** `AUTH_OAUTH_SSE_READY` 的载荷：sha256(sseClientId) 的前 32 hex */
export interface IWalnutAdminOAuthSseReadyEvent {
  channelHash: string
}

/**
 * 进程内领域事件（`@nestjs/event-emitter`，EventEmitterModule 默认 global）。
 *
 * 这些事件只用于**同一进程内的实时面**（socket / SSE 断开、监控在线态等）：
 * 跨实例广播不在本仓当前部署口径内（单实例），因此不引入 Redis pub/sub。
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

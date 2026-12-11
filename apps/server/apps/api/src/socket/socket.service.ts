import type {
  IWalnutAdminAuthSessionRevokedEvent,
  IWalnutAdminAuthzVersionBumpedEvent,
} from '@walnut-server/const/app/event'
import { Injectable, Logger } from '@nestjs/common'
import { OnEvent } from '@nestjs/event-emitter'
import { WalnutAdminConstAppEvent } from '@walnut-server/const/app/event'
import { WalnutAdminConstAppSettingForceQuitStrategy } from '@walnut/contract/setting'
import { Namespace } from 'socket.io'
import {
  ISocketClientToServerEvents,
  ISocketData,
  ISocketInterServerEvents,
  ISocketServerToClientEvents,
} from './socket'
import { WalnutAdminSocketEvents, WalnutAdminSocketRooms } from './socket.const'
// Note: IWalnutAdminSocketEvents and IWalnutAdminSocketEventDataMap are now global types from @walnut-server/types

@Injectable()
export class SocketService {
  public socket: Namespace<
    ISocketClientToServerEvents,
    ISocketServerToClientEvents,
    ISocketInterServerEvents,
    ISocketData
  > | null = null

  private readonly logger = new Logger(SocketService.name)

  /**
   * 发送事件到指定房间（类型安全版本）
   */
  sendToRoom<E extends IWalnutAdminSocketEvents>(
    room: string,
    event: E,
    data: E extends keyof IWalnutAdminSocketEventDataMap
      ? IWalnutAdminSocketEventDataMap[E]
      : never,
  ): void {
    this.socket?.to(room).emit(event as any, data)
    // F-06：只打事件类型与定位 id（room 本身即 user:userId:visitorId），不把 payload 全量
    // 入日志（force:quit 等事件带用户身份字段；顺带避免 JSON.stringify 遇到循环引用抛错）。
    this.logger.log(`[sendToRoom] room: ${room}, event: ${event}`)
  }

  /**
   * 发送事件到用户房间（类型安全版本）
   */
  sendToUserRoom<E extends IWalnutAdminSocketEvents>(
    userId: string,
    fingerprint: string,
    event: E,
    data?: E extends keyof IWalnutAdminSocketEventDataMap
      ? IWalnutAdminSocketEventDataMap[E]
      : never,
  ): void {
    const room = WalnutAdminSocketRooms.USER(userId, fingerprint)
    this.sendToRoom(room, event, data as never)
    // F-06：user-room 的定位口径是 userId/event；fp（fingerprint）是 SSE/OAuth 投递通道键，
    // 不单独入日志（room 字符串里已含它，见 sendToRoom 的日志）。
    this.logger.log(`[sendToUserRoom] userId: ${userId}, event: ${event}`)
  }

  /**
   * 断开某**设备**的全部实时连接（review 拍板-4：封禁 = 踢下线）
   *
   * 匹配口径是握手时挂在 socket.data 上的 deviceId（socket.middleware 写入），不是房间名
   * —— 房间是 `user:<userId>:<fingerprint>`，一个设备上可能有多个用户会话，房间名里也
   * 没有 deviceId。先尽力发一次 FORCE_QUIT（immediate signout 策略），再硬断：事件
   * 可能来不及冲刷，断开才是真正生效的那一步。
   *
   * @returns 实际断开的连接数（0 = 该设备当前没有在线连接，属正常）
   */
  kickDeviceSockets(deviceId: string): number {
    // 统一走 kickUserSockets 的范围匹配与日志（deviceId 维度）。
    return this.kickUserSockets({ deviceId })
  }

  /**
   * 按范围断开实时连接（P2 收口，2026-12-11）：会话撤销 / 授权版本 INCR 后主动下线。
   *
   * 匹配口径全部取握手时挂在 `socket.data` 上的**服务端可信值**（userId / deviceId /
   * sid），不解析房间名 —— 房间是 `user:<userId>:<fingerprint>`，既没有 deviceId 也没有
   * sid，同设备多用户时无法定位。范围语义与 `AuthSessionService.revokeSession` 一致：
   *
   * - 只给 userId：该用户全部设备；
   * - 带 deviceId：该设备（可再带 sessionId 精确到会话）；
   * - sessionId 与 socket.data.sid 比较前统一去连字符/小写（RT 行是 uuid、AT 是 32hex）。
   *
   * 先尽力发一次 FORCE_QUIT（immediate signout 策略），再硬断：事件可能来不及冲刷，
   * 断开才是真正生效的那一步。返回实际断开的连接数（0 = 当前无匹配连接，属正常）。
   */
  kickUserSockets(scope: { userId?: string; deviceId?: string; sessionId?: string }): number {
    const namespace = this.socket

    if (!namespace) {
      return 0
    }

    const normalizedSid =
      scope.sessionId === undefined ? undefined : normalizeSocketSid(scope.sessionId)

    let closed = 0

    for (const socket of namespace.sockets.values()) {
      const data = socket.data

      if (scope.userId !== undefined && data?.userId !== scope.userId) {
        continue
      }

      if (scope.deviceId !== undefined && data?.deviceId !== scope.deviceId) {
        continue
      }

      if (normalizedSid !== undefined) {
        const socketSid = data?.sid === undefined ? '' : normalizeSocketSid(data.sid)
        if (socketSid === '' || socketSid !== normalizedSid) {
          continue
        }
      }

      socket.emit(WalnutAdminSocketEvents.FORCE_QUIT, {
        strategy: WalnutAdminConstAppSettingForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT,
      })
      socket.disconnect(true)
      closed++
    }

    this.logger.log(
      `[kickUserSockets] userId=${scope.userId ?? '*'}, deviceId=${scope.deviceId ?? '*'}, ` +
        `sessionId=${scope.sessionId ?? '*'}, closed=${closed}`,
    )

    return closed
  }

  /**
   * 会话撤销事件（`AuthSessionService.revokeSession` 唯一出口发出）：主动断开已建立
   * 的 socket 连接。HTTP 面下一次请求会因会话键缺失 40101，但长连接不会自己再发请求
   * —— 不主动断开就会继续收实时事件。
   *
   * 监听器是 best-effort：异常只记日志，不能反向影响撤销本身（事件在撤销写腿之后发）。
   */
  @OnEvent(WalnutAdminConstAppEvent.AUTH_SESSION_REVOKED)
  handleSessionRevoked(payload: IWalnutAdminAuthSessionRevokedEvent): void {
    try {
      this.kickUserSockets(payload)
    } catch (error) {
      this.logger.error(
        `Failed to kick sockets after session revoke: userId=${payload.userId}, ` +
          `deviceId=${payload.deviceId ?? '*'}, sessionId=${payload.sessionId ?? '*'} — ${
            error instanceof Error ? error.message : String(error)
          }`,
      )
    }
  }

  /**
   * 授权版本 INCR（角色变更 / 用户禁用或软删 / 切角色 / 改密 / 全端登出）：旧 AT 在
   * HTTP 面已 40120，已建立的 socket 连接不会因权限收回自动断开 —— 这里按 userId 全量
   * 断开，避免「权限已收、实时事件照收」。best-effort 同上。
   */
  @OnEvent(WalnutAdminConstAppEvent.AUTH_AUTHZ_VERSION_BUMPED)
  handleAuthzVersionBumped(payload: IWalnutAdminAuthzVersionBumpedEvent): void {
    try {
      this.kickUserSockets({ userId: payload.userId })
    } catch (error) {
      this.logger.error(
        `Failed to kick sockets after authz version bump: userId=${payload.userId}, version=${payload.version} — ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }

  /**
   * 广播事件到所有客户端
   */
  broadcast<E extends IWalnutAdminSocketEvents>(
    event: E,
    data: E extends keyof IWalnutAdminSocketEventDataMap
      ? IWalnutAdminSocketEventDataMap[E]
      : never,
  ): void {
    this.socket?.emit(event as any, data)
    // F-06：广播只打事件类型，不打 payload。
    this.logger.log(`[broadcast] event: ${event}`)
  }

  /**
   * 发送到多个房间
   */
  sendToRooms<E extends IWalnutAdminSocketEvents>(
    rooms: string[],
    event: E,
    data: E extends keyof IWalnutAdminSocketEventDataMap
      ? IWalnutAdminSocketEventDataMap[E]
      : never,
  ): void {
    this.socket?.to(rooms).emit(event as any, data)
    // F-06：只打房间列表与事件类型，不打 payload。
    this.logger.log(`[sendToRooms] rooms: ${rooms.join(', ')}, event: ${event}`)
  }
}

/** sid 归一：RT 行是 PG uuid（带连字符），AT / socket.data 是 32 hex */
function normalizeSocketSid(value: string): string {
  return value.replaceAll('-', '').toLowerCase()
}

import { WalnutAdminConstAppEvent } from '@walnut-server/const/app/event'
import { WalnutAdminConstAppSettingForceQuitStrategy } from '@walnut/contract/setting'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminSocketEvents } from '../socket.const'
import { SocketService } from '../socket.service'

/**
 * P2 收口（2026-12-11）：会话撤销 / 授权版本 INCR 后主动断开已建立的 socket 连接。
 *
 * 匹配口径是握手时写入的 `socket.data`（服务端可信值），不是房间名：
 * - 只给 userId → 该用户全部设备；
 * - 带 deviceId → 该设备；
 * - 再带 sessionId → 该 sid（uuid 与 32 hex 归一后比较）。
 */

interface IFakeSocket {
  data: { userId: string; deviceId: string; fingerprint: string; sid: string }
  emit: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
}

function fakeSocket(data: Partial<IFakeSocket['data']> = {}): IFakeSocket {
  return {
    data: {
      userId: 'u1',
      deviceId: 'd1',
      fingerprint: 'fp-1',
      sid: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      ...data,
    },
    emit: vi.fn(),
    disconnect: vi.fn(),
  }
}

function makeService(sockets: IFakeSocket[]) {
  const service = new SocketService()
  service.socket = {
    sockets: new Map(sockets.map((socket, index) => [`s${index}`, socket])),
  } as never
  return service
}

describe('socketService.kickUserSockets：P2 实时面主动断开', () => {
  it('按 userId 断开该用户全部设备，其它用户不受影响', () => {
    const u1d1 = fakeSocket({ deviceId: 'd1' })
    const u1d2 = fakeSocket({ deviceId: 'd2', sid: 'bbbb' })
    const u2 = fakeSocket({ userId: 'u2' })
    const service = makeService([u1d1, u1d2, u2])

    const closed = service.kickUserSockets({ userId: 'u1' })

    expect(closed).toBe(2)
    for (const socket of [u1d1, u1d2]) {
      expect(socket.emit).toHaveBeenCalledWith(WalnutAdminSocketEvents.FORCE_QUIT, {
        strategy: WalnutAdminConstAppSettingForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT,
      })
      expect(socket.disconnect).toHaveBeenCalledWith(true)
    }
    expect(u2.emit).not.toHaveBeenCalled()
    expect(u2.disconnect).not.toHaveBeenCalled()
  })

  it('带 deviceId 时只断该设备（同用户其它设备保留）', () => {
    const target = fakeSocket({ deviceId: 'd1' })
    const other = fakeSocket({ deviceId: 'd2' })
    const service = makeService([target, other])

    expect(service.kickUserSockets({ userId: 'u1', deviceId: 'd1' })).toBe(1)
    expect(target.disconnect).toHaveBeenCalledOnce()
    expect(other.disconnect).not.toHaveBeenCalled()
  })

  it('带 sessionId 时按 sid 精确断（uuid 与 32 hex 归一后等价）', () => {
    const target = fakeSocket({
      deviceId: 'd1',
      sid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    })
    const sameDeviceOtherSession = fakeSocket({
      deviceId: 'd1',
      sid: 'ffffffffffffffffffffffffffffffff',
    })
    const service = makeService([target, sameDeviceOtherSession])

    expect(
      service.kickUserSockets({
        userId: 'u1',
        deviceId: 'd1',
        sessionId: 'AAAAAAAABBBBCCCCDDDDEEEEEEEEEEEE',
      }),
    ).toBe(1)

    expect(target.disconnect).toHaveBeenCalledOnce()
    expect(sameDeviceOtherSession.disconnect).not.toHaveBeenCalled()
  })

  it('socket.data.sid 缺失（滚动窗口旧 AT）不参与 sid 匹配，但仍按 device 断开', () => {
    const legacy = fakeSocket({ deviceId: 'd1', sid: '' })
    const service = makeService([legacy])

    // sid 范围匹配不上 → 0
    expect(service.kickUserSockets({ userId: 'u1', deviceId: 'd1', sessionId: 'aaaaaaaa' })).toBe(0)
    expect(legacy.disconnect).not.toHaveBeenCalled()

    // device 范围仍可断开
    expect(service.kickUserSockets({ userId: 'u1', deviceId: 'd1' })).toBe(1)
  })

  it('gateway 未装配（worker / 单测）时返回 0，不抛错', () => {
    const service = new SocketService()
    expect(() => service.kickUserSockets({ userId: 'u1' })).not.toThrow()
    expect(service.kickUserSockets({ userId: 'u1' })).toBe(0)
  })

  it('会话撤销事件按载荷范围断开；授权版本 INCR 断开该用户全部连接', () => {
    const u1 = fakeSocket({ deviceId: 'd1' })
    const u2 = fakeSocket({ userId: 'u2' })
    const service = makeService([u1, u2])

    service.handleSessionRevoked({ userId: 'u1' })
    expect(u1.disconnect).toHaveBeenCalledOnce()
    expect(u2.disconnect).not.toHaveBeenCalled()

    service.handleAuthzVersionBumped({ userId: 'u2', version: 3 })
    expect(u2.disconnect).toHaveBeenCalledOnce()
  })

  it('监听器异常不外抛（best-effort，不影响撤销本身）', () => {
    const service = new SocketService()
    service.socket = {
      sockets: new Map([
        [
          'bad',
          {
            data: { userId: 'u1', deviceId: 'd1', fingerprint: 'fp', sid: 'sid' },
            emit: () => {
              throw new Error('boom')
            },
            disconnect: vi.fn(),
          },
        ],
      ]),
    } as never

    expect(() =>
      service.handleSessionRevoked({ userId: 'u1', deviceId: 'd1', sessionId: 'sid' }),
    ).not.toThrow()
    expect(() => service.handleAuthzVersionBumped({ userId: 'u1', version: 1 })).not.toThrow()
    // 常量本身是字符串，防止将来被改成 Symbol 后这里失效而无人发现
    expect(WalnutAdminConstAppEvent.AUTH_SESSION_REVOKED).toBe('event.auth.session.revoked')
    expect(WalnutAdminConstAppEvent.AUTH_AUTHZ_VERSION_BUMPED).toBe(
      'event.auth.authz.version.bumped',
    )
  })
})

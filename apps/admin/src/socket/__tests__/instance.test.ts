import type { Socket } from 'socket.io-client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AppSocketEvents } from '@/socket/event'
import {
  destroySocket,
  getSocketEventHandlers,
  getSocketInstance,
  registerSocketEvent,
  setSocketInstance,
} from '@/socket/instance'

function createFakeSocket() {
  const calls: string[] = []
  const socket = {
    on: vi.fn(),
    off: vi.fn(),
    removeAllListeners: vi.fn(() => {
      calls.push('removeAllListeners')
    }),
    disconnect: vi.fn(() => {
      calls.push('disconnect')
    }),
  }
  return { socket: socket as unknown as Socket, calls, raw: socket }
}

describe('destroySocket', () => {
  beforeEach(() => {
    destroySocket()
    getSocketEventHandlers().clear()
  })

  it('先移除全部监听（含直接挂载的 FORCE_QUIT）再断开，并清空句柄；重复调用幂等', () => {
    const { socket, calls, raw } = createFakeSocket()
    setSocketInstance(socket)

    destroySocket()

    expect(calls).toEqual(['removeAllListeners', 'disconnect'])
    expect(getSocketInstance()).toBeNull()
    expect(getSocketEventHandlers().size).toBe(0)

    destroySocket()
    expect(raw.disconnect).toHaveBeenCalledTimes(1)
  })

  it('已注册的业务事件也被取消并清出事件表', () => {
    const { socket, raw } = createFakeSocket()
    setSocketInstance(socket)
    const handler = vi.fn()
    registerSocketEvent(AppSocketEvents.LOCK, handler)

    destroySocket()

    expect(raw.on).toHaveBeenCalledWith(AppSocketEvents.LOCK, handler)
    expect(raw.off).toHaveBeenCalledWith(AppSocketEvents.LOCK, handler)
    expect(getSocketEventHandlers().has(AppSocketEvents.LOCK)).toBe(false)
  })
})

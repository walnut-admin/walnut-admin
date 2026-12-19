import { describe, expect, it, vi } from 'vitest'
import { executeRoleModeSwitch, executeRoleSwitch } from '@/store/modules/user/role-switch'

function createSocketMocks() {
  return {
    destroySocket: vi.fn(),
    reconnectSocket: vi.fn(async () => {}),
  }
}

describe('executeRoleSwitch（角色自切换顺序）', () => {
  it('先断本页 socket，再发 PATCH，最后刷新 AT/权限（成功不重连）', async () => {
    const calls: string[] = []
    const sockets = {
      destroySocket: vi.fn(() => {
        calls.push('destroySocket')
      }),
      reconnectSocket: vi.fn(async () => {
        calls.push('reconnectSocket')
      }),
    }
    const deps = {
      ...sockets,
      requestSwitchRole: vi.fn(async (roleId: string) => {
        calls.push(`request:${roleId}`)
        return true
      }),
      executeAfterSwitchRole: vi.fn(async () => {
        calls.push('executeAfterSwitchRole')
      }),
    }

    await executeRoleSwitch(deps, 'role-b')

    expect(calls).toEqual(['destroySocket', 'request:role-b', 'executeAfterSwitchRole'])
    expect(sockets.reconnectSocket).not.toHaveBeenCalled()
  })

  it('请求发出时本页 socket 已经断开（FORCE_QUIT 到达前无监听）', async () => {
    const { destroySocket, reconnectSocket } = createSocketMocks()
    const requestSwitchRole = vi.fn(async () => {
      expect(destroySocket).toHaveBeenCalledTimes(1)
      return true
    })
    const executeAfterSwitchRole = vi.fn(async () => {})

    await executeRoleSwitch(
      { destroySocket, reconnectSocket, requestSwitchRole, executeAfterSwitchRole },
      'role-b',
    )

    expect(executeAfterSwitchRole).toHaveBeenCalledTimes(1)
  })

  it('切角色请求失败时原样抛出，不执行切换后的刷新，并尽力重连 socket', async () => {
    const { destroySocket, reconnectSocket } = createSocketMocks()
    const deps = {
      destroySocket,
      reconnectSocket,
      requestSwitchRole: vi.fn(async () => {
        throw new Error('switch role failed')
      }),
      executeAfterSwitchRole: vi.fn(),
    }

    await expect(executeRoleSwitch(deps, 'role-b')).rejects.toThrow('switch role failed')
    expect(destroySocket).toHaveBeenCalledTimes(1)
    expect(reconnectSocket).toHaveBeenCalledTimes(1)
    expect(deps.executeAfterSwitchRole).not.toHaveBeenCalled()
  })

  it('切换后的刷新失败也尝试重连 socket，且重连失败不掩盖原错误', async () => {
    const { destroySocket } = createSocketMocks()
    const reconnectSocket = vi.fn(async () => {
      throw new Error('socket unavailable')
    })
    const deps = {
      destroySocket,
      reconnectSocket,
      requestSwitchRole: vi.fn(async () => true),
      executeAfterSwitchRole: vi.fn(async () => {
        throw new Error('refresh failed')
      }),
    }

    await expect(executeRoleSwitch(deps, 'role-b')).rejects.toThrow('refresh failed')
    expect(destroySocket).toHaveBeenCalledTimes(1)
    expect(reconnectSocket).toHaveBeenCalledTimes(1)
  })
})

describe('executeRoleModeSwitch（角色模式自切换顺序）', () => {
  it('先断本页 socket，再发角色模式 PATCH，最后刷新 AT/权限（成功不重连）', async () => {
    const calls: string[] = []
    const sockets = {
      destroySocket: vi.fn(() => {
        calls.push('destroySocket')
      }),
      reconnectSocket: vi.fn(async () => {
        calls.push('reconnectSocket')
      }),
    }
    const deps = {
      ...sockets,
      requestSwitchRoleMode: vi.fn(async (roleMode: string) => {
        calls.push(`request:${roleMode}`)
        return true
      }),
      executeAfterSwitchRole: vi.fn(async () => {
        calls.push('executeAfterSwitchRole')
      }),
    }

    await executeRoleModeSwitch(deps, 'combinable')

    expect(calls).toEqual(['destroySocket', 'request:combinable', 'executeAfterSwitchRole'])
    expect(sockets.reconnectSocket).not.toHaveBeenCalled()
  })

  it('请求发出时本页 socket 已经断开', async () => {
    const { destroySocket, reconnectSocket } = createSocketMocks()
    const requestSwitchRoleMode = vi.fn(async () => {
      expect(destroySocket).toHaveBeenCalledTimes(1)
      return true
    })

    await executeRoleModeSwitch(
      {
        destroySocket,
        reconnectSocket,
        requestSwitchRoleMode,
        executeAfterSwitchRole: vi.fn(async () => {}),
      },
      'switchable',
    )

    expect(requestSwitchRoleMode).toHaveBeenCalledExactlyOnceWith('switchable')
  })

  it('切角色模式失败时原样抛出，不执行切换后的刷新，并尽力重连 socket', async () => {
    const { destroySocket, reconnectSocket } = createSocketMocks()
    const deps = {
      destroySocket,
      reconnectSocket,
      requestSwitchRoleMode: vi.fn(async () => {
        throw new Error('switch role mode failed')
      }),
      executeAfterSwitchRole: vi.fn(),
    }

    await expect(executeRoleModeSwitch(deps, 'combinable')).rejects.toThrow(
      'switch role mode failed',
    )
    expect(destroySocket).toHaveBeenCalledTimes(1)
    expect(reconnectSocket).toHaveBeenCalledTimes(1)
    expect(deps.executeAfterSwitchRole).not.toHaveBeenCalled()
  })

  it('切换后的刷新失败也尝试重连 socket', async () => {
    const { destroySocket, reconnectSocket } = createSocketMocks()
    const deps = {
      destroySocket,
      reconnectSocket,
      requestSwitchRoleMode: vi.fn(async () => true),
      executeAfterSwitchRole: vi.fn(async () => {
        throw new Error('refresh failed')
      }),
    }

    await expect(executeRoleModeSwitch(deps, 'combinable')).rejects.toThrow('refresh failed')
    expect(reconnectSocket).toHaveBeenCalledTimes(1)
  })
})

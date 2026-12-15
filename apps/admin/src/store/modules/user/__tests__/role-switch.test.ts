import { describe, expect, it, vi } from 'vitest'
import { executeRoleSwitch } from '@/store/modules/user/role-switch'

describe('executeRoleSwitch（角色自切换顺序）', () => {
  it('先断本页 socket，再发 PATCH，最后刷新 AT/权限', async () => {
    const calls: string[] = []
    const deps = {
      destroySocket: vi.fn(() => {
        calls.push('destroySocket')
      }),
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
  })

  it('请求发出时本页 socket 已经断开（FORCE_QUIT 到达前无监听）', async () => {
    const destroySocket = vi.fn()
    const requestSwitchRole = vi.fn(async () => {
      expect(destroySocket).toHaveBeenCalledTimes(1)
      return true
    })
    const executeAfterSwitchRole = vi.fn(async () => {})

    await executeRoleSwitch({ destroySocket, requestSwitchRole, executeAfterSwitchRole }, 'role-b')

    expect(executeAfterSwitchRole).toHaveBeenCalledTimes(1)
  })

  it('切角色请求失败时原样抛出，不执行切换后的刷新', async () => {
    const deps = {
      destroySocket: vi.fn(),
      requestSwitchRole: vi.fn(async () => {
        throw new Error('switch role failed')
      }),
      executeAfterSwitchRole: vi.fn(),
    }

    await expect(executeRoleSwitch(deps, 'role-b')).rejects.toThrow('switch role failed')
    expect(deps.destroySocket).toHaveBeenCalledTimes(1)
    expect(deps.executeAfterSwitchRole).not.toHaveBeenCalled()
  })
})

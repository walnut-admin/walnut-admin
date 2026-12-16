import { describe, expect, it, vi } from 'vitest'
import { AuthClientPolicyService } from '../client-policy.service'

/**
 * 多实例失效通道（R3-B3）：
 * - Policy Center 变更事件（auth.policy.changed）对 auth.client-policy 清 60s Map；
 * - 事件总线重连回调清空全部缓存（断线期间漏消息兜底）。
 */
function createService() {
  let maxSessions = 5
  let reconnectHandler: (() => void) | undefined
  const repo = {
    findByRealmAndClientType: vi.fn(async () => ({
      realm: 'admin',
      clientType: 'admin-web',
      maxSessions,
      status: true,
      version: 1,
      updatedAt: new Date(),
    })),
    findByRealm: vi.fn(async () => []),
  }
  const eventBus = {
    registerReconnectHandler: vi.fn((handler: () => void) => {
      reconnectHandler = handler
      return vi.fn()
    }),
    emit: vi.fn(),
  }
  const service = new AuthClientPolicyService(
    { get: () => undefined } as never,
    repo as never,
    undefined,
    eventBus as never,
  )
  return {
    service,
    eventBus,
    repo,
    setMaxSessions: (value: number) => {
      maxSessions = value
    },
    reconnect: () => reconnectHandler?.(),
  }
}

describe('authClientPolicyService 多实例缓存失效', () => {
  it('auth.policy.changed 仅对 auth.client-policy / 缺省 key 清缓存', async () => {
    const { service, setMaxSessions } = createService()

    await expect(service.resolve('admin', 'admin-web')).resolves.toMatchObject({ maxSessions: 5 })

    setMaxSessions(9)
    service.handlePolicyCenterChanged({ key: 'auth.risk.thresholds' })
    // 其他策略族不误清 client-policy 缓存
    await expect(service.resolve('admin', 'admin-web')).resolves.toMatchObject({ maxSessions: 5 })

    service.handlePolicyCenterChanged({ key: 'auth.client-policy' })
    await expect(service.resolve('admin', 'admin-web')).resolves.toMatchObject({ maxSessions: 9 })

    setMaxSessions(7)
    service.handlePolicyCenterChanged({})
    await expect(service.resolve('admin', 'admin-web')).resolves.toMatchObject({ maxSessions: 7 })
  })

  it('onModuleInit 注册重连回调；重连清空缓存；onModuleDestroy 注销', async () => {
    const { service, eventBus, setMaxSessions, reconnect } = createService()
    service.onModuleInit()
    expect(eventBus.registerReconnectHandler).toHaveBeenCalledOnce()

    await expect(service.resolve('admin', 'admin-web')).resolves.toMatchObject({ maxSessions: 5 })
    setMaxSessions(3)
    await expect(service.resolve('admin', 'admin-web')).resolves.toMatchObject({ maxSessions: 5 })

    reconnect()
    await expect(service.resolve('admin', 'admin-web')).resolves.toMatchObject({ maxSessions: 3 })
    service.onModuleDestroy()
  })
})

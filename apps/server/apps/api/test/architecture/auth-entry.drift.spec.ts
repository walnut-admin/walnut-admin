import { describe, expect, it } from 'vitest'
import {
  AUTH_ENTRY_NON_ENTRY_ROUTES,
  AUTH_ENTRY_OAUTH_CALLBACKS,
  AUTH_ENTRY_REGISTRY,
} from './auth-entry.registry'
import { scanAuthFlowHandlers, scanAuthMetadataHandlers } from './auth-metadata.scan'

/**
 * K2 · entry 集合账本（drift）。
 *
 * 判据（auth-kernel-refactor-plan K2 / §5「entry 集合」）：
 * - 源码里每个 `@AuthFlow` handler 必须出现在 `auth-entry.registry.ts`，反之亦然（diff=0）；
 * - entry 模式只 enforce `@AuthFlow('login')` 的 Public 端点；
 * - `@AuthFlow('refresh')` 不走 RealmGuard entry；
 * - OAuth callback / device-initial / cap / sign / lang 等 Public 不进入 entry 集合；
 * - `@AuthFlow` 只能出现在 Public（JwtFree / JwtOptional / @Public）handler 上。
 */

const allHandlers = scanAuthMetadataHandlers()
const entryHandlers = scanAuthFlowHandlers()

const registryByHandler = new Map(AUTH_ENTRY_REGISTRY.map((entry) => [entry.handler, entry]))

function toComparable(entry: (typeof AUTH_ENTRY_REGISTRY)[number]) {
  return {
    handler: entry.handler,
    method: entry.method,
    route: entry.route,
    flow: entry.flow,
    realms: [...entry.realms],
    clientTypes: [...entry.clientTypes],
  }
}

describe('k2 · entry 集合：源码 @AuthFlow 与账本 diff=0', () => {
  it('扫描面本身是有牙的（不是空文件集合）', () => {
    expect(allHandlers.length).toBeGreaterThan(80)
    expect(entryHandlers.length).toBe(AUTH_ENTRY_REGISTRY.length)
    expect(entryHandlers.some((handler) => handler.authFlow === 'login')).toBe(true)
    expect(entryHandlers.some((handler) => handler.authFlow === 'refresh')).toBe(true)
  })

  it('每个 @AuthFlow handler 都在账本里（不多不少）', () => {
    const scanned = entryHandlers
      .map((handler) => ({
        handler: handler.handler,
        method: handler.method,
        route: handler.route,
        flow: handler.authFlow,
        realms: [...handler.realms],
        clientTypes: [...handler.clientTypes],
      }))
      .sort((a, b) => a.handler.localeCompare(b.handler))

    const registered = AUTH_ENTRY_REGISTRY.map(toComparable).sort((a, b) =>
      a.handler.localeCompare(b.handler),
    )

    expect(scanned).toEqual(registered)
  })

  it('账本 handler 不重复，且每条都声明了 owner / realm / clientType', () => {
    const duplicates = AUTH_ENTRY_REGISTRY.map((entry) => entry.handler).filter(
      (handler, index, handlers) => handlers.indexOf(handler) !== index,
    )
    expect(duplicates).toEqual([])

    for (const entry of AUTH_ENTRY_REGISTRY) {
      expect(entry.owner.trim(), `${entry.handler} 缺 owner`).not.toBe('')
      expect(entry.realms.length, `${entry.handler} 缺 @RequireRealm`).toBeGreaterThan(0)
      expect(entry.clientTypes.length, `${entry.handler} 缺 @RequireClientType`).toBeGreaterThan(0)
    }
  })

  it('账本每条都命中源码里真实的 Public handler', () => {
    const byHandler = new Map(
      entryHandlers.map((handler) => [
        handler.handler,
        { public: handler.isPublic, flow: handler.authFlow },
      ]),
    )

    for (const entry of AUTH_ENTRY_REGISTRY) {
      expect(byHandler.get(entry.handler), `${entry.handler} 不在源码 @AuthFlow 清单`).toEqual({
        public: true,
        flow: entry.flow,
      })
    }
  })
})

describe('k2 · entry 集合：refresh / OAuth callback / 非 entry Public', () => {
  it('refresh 只作为 refresh flow 存在，不会被 RealmGuard entry 当 login enforce', () => {
    const refresh = AUTH_ENTRY_REGISTRY.filter((entry) => entry.flow === 'refresh')

    expect(refresh).toHaveLength(1)
    expect(refresh[0]?.handler).toBe('AuthRefreshController.refreshAccessTokenByRefreshToken')
    expect(refresh[0]?.route).toBe('/auth/refresh')
  })

  it('oAuth callback 不标 @AuthFlow、不标 @RequireClientType/@RequireRealm（state 绑定端）', () => {
    const byHandler = new Map(allHandlers.map((handler) => [handler.handler, handler]))

    for (const callback of AUTH_ENTRY_OAUTH_CALLBACKS) {
      const handler = byHandler.get(callback)

      expect(handler, `${callback} 不存在（扫描器漏了？）`).toBeDefined()
      expect(handler?.authFlow, `${callback} 不得进入 @AuthFlow entry 集合`).toBeNull()
      expect(handler?.clientTypes, `${callback} 不得声明 @RequireClientType`).toEqual([])
      expect(handler?.realms, `${callback} 不得声明 @RequireRealm`).toEqual([])
      expect(registryByHandler.has(callback), `${callback} 不得出现在 entry 账本`).toBe(false)
    }
  })

  it.each(AUTH_ENTRY_NON_ENTRY_ROUTES)(
    '非 entry Public %s 保持 observe（无 @AuthFlow、不在账本）',
    (route) => {
      const handler = allHandlers.find((candidate) => candidate.route === route)

      expect(handler, `路由 ${route} 不在扫描结果（路由常量解析漂移？）`).toBeDefined()
      expect(handler?.authFlow, `${route} 不得被标成 @AuthFlow`).toBeNull()
      expect(registryByHandler.has(handler?.handler ?? '')).toBe(false)
    },
  )
})

describe('k2 · entry 集合：@AuthFlow 只出现在 Public handler 上', () => {
  it('所有 @AuthFlow handler 都是 Public（否则 RealmGuard 的匿名分支永远看不到它）', () => {
    const violations = entryHandlers
      .filter((handler) => !handler.isPublic)
      .map((handler) => handler.handler)

    expect(violations, `@AuthFlow 非 Public：${violations.join(', ')}`).toEqual([])
  })
})

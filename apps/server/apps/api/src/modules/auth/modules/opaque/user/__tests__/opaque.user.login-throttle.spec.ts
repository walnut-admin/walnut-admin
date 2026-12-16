import type { ExecutionContext } from '@nestjs/common'
import type { ModuleRef } from '@nestjs/core'
import type { ThrottlerRequest } from '@nestjs/throttler'
import { GUARDS_METADATA } from '@nestjs/common/constants'
import { Reflector } from '@nestjs/core'
import {
  AUTH_OPAQUE_LOGIN_THROTTLE_SERVICE_KEY,
  AuthOpaqueLoginSettingService,
  AuthOpaqueLoginStartSettingService,
} from '@walnut-server/auth'
import { WalnutAdminExceptionTooManyRequestsRateLimited } from '@walnut-server/exceptions/base.exception'
import { THROTTLE_SERVICE_KEY, WalnutAdminGuardThrottler } from '@walnut-server/guards'
import { describe, expect, it, vi } from 'vitest'
import { AuthOpaqueUserController } from '../opaque.user.controller'
import { AuthOpaqueLoginThrottleGuard } from '../opaque.user.login-throttle.guard'

/**
 * OPAQUE `login/start|finish` 的专用动态限流。
 * - start 10/60s（只做 handshake、不验口令），finish 4/60s（签名验算面）；
 * - tracker = userName + realIp（换 deviceId 不重置，也不把多账号并进 IP 桶）；
 * - 超限 42901；
 * - **配置只走专用 metadata key**：全局 `WalnutAdminGuardThrottler` 读的是
 *   `THROTTLE_SERVICE_KEY`，若登录 handler 也写那个键，会把登录限流套到 realIp 维度，
 *   多账号共用出口 IP 时被误伤（真实回归）。
 */

const proto = AuthOpaqueUserController.prototype

function handlerOf(name: 'startLogin' | 'finishLogin'): () => unknown {
  const descriptor = Object.getOwnPropertyDescriptor(proto, name)
  if (descriptor === undefined) {
    throw new Error(`missing handler: ${name}`)
  }
  return descriptor.value as () => unknown
}

describe('opaque login 动态限流：接线与元数据隔离', () => {
  it.each([
    ['startLogin', AuthOpaqueLoginStartSettingService],
    ['finishLogin', AuthOpaqueLoginSettingService],
  ] as const)('%s 写专用 metadata key（%s）', (name, settingService) => {
    expect(Reflect.getMetadata(AUTH_OPAQUE_LOGIN_THROTTLE_SERVICE_KEY, handlerOf(name))).toBe(
      settingService,
    )
  })

  it.each(['startLogin', 'finishLogin'] as const)(
    '%s 不写全局 THROTTLE_SERVICE_KEY（否则全局 guard 会按 realIp 套 4/60s）',
    (name) => {
      expect(Reflect.getMetadata(THROTTLE_SERVICE_KEY, handlerOf(name))).toBeUndefined()
    },
  )

  it.each(['startLogin', 'finishLogin'] as const)(
    '%s 挂 AuthOpaqueLoginThrottleGuard（在 passport/local 验口令之前）',
    (name) => {
      const guards = Reflect.getMetadata(GUARDS_METADATA, handlerOf(name)) as unknown[]
      expect(guards).toContain(AuthOpaqueLoginThrottleGuard)
    },
  )

  it('start 10 次 / 60s（不验口令），finish 4 次 / 60s（与 reauth 同档）', async () => {
    const startService = new AuthOpaqueLoginStartSettingService()
    await expect(startService.getThrottleLimit()).resolves.toBe(10)
    await expect(startService.getThrottleTtl()).resolves.toBe(60)

    const finishService = new AuthOpaqueLoginSettingService()
    await expect(finishService.getThrottleLimit()).resolves.toBe(4)
    await expect(finishService.getThrottleTtl()).resolves.toBe(60)
  })
})

describe('authOpaqueLoginThrottleGuard：identifier + IP tracker / 42901', () => {
  function requestWith(userName: string): IWalnutAdminExpressRequest {
    return {
      body: { userName },
      realIp: '203.0.113.7',
    } as unknown as IWalnutAdminExpressRequest
  }

  function createGuard(storage: unknown) {
    const startService = new AuthOpaqueLoginStartSettingService()
    const finishService = new AuthOpaqueLoginSettingService()
    return new AuthOpaqueLoginThrottleGuard(
      [{ ttl: 10_000, limit: 120 }],
      storage as never,
      new Reflector(),
      {
        get: (token: unknown) => {
          if (token === AuthOpaqueLoginStartSettingService) return startService
          if (token === AuthOpaqueLoginSettingService) return finishService
          return undefined
        },
      } as unknown as ModuleRef,
    )
  }

  /** 进程内计数 storage：key 维度累加，`totalHits > limit` 即 blocked */
  function createCountingStorage() {
    const hits = new Map<string, number>()
    return {
      hits,
      increment: vi.fn(async (key: string, ttl: number, limit: number) => {
        const totalHits = (hits.get(key) ?? 0) + 1
        hits.set(key, totalHits)
        return {
          totalHits,
          timeToExpire: Math.ceil(ttl / 1000),
          isBlocked: totalHits > limit,
          timeToBlockExpire: Math.ceil(ttl / 1000),
        }
      }),
    }
  }

  function requestPropsFor(
    request: IWalnutAdminExpressRequest,
    handler: 'startLogin' | 'finishLogin' = 'startLogin',
  ): ThrottlerRequest {
    const context = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => ({ header: (): void => undefined }),
      }),
      getHandler: () => handlerOf(handler),
      getClass: () => AuthOpaqueUserController,
    } as unknown as ExecutionContext

    return {
      context,
      limit: 120,
      ttl: 10_000,
      blockDuration: 10_000,
      throttler: { name: 'default', ttl: 10_000, limit: 120 },
      getTracker: async (req: Record<string, any>) =>
        `${String((req.body as { userName?: string }).userName)}:${String(req.realIp)}`,
      generateKey: (_context, tracker) => tracker,
    }
  }

  it('tracker = userName + realIp（换 deviceId 不影响账号维度）', async () => {
    const guard = createGuard({ increment: vi.fn() })
    const getTracker = (
      guard as unknown as {
        getTracker: (req: IWalnutAdminExpressRequest, context?: ExecutionContext) => Promise<string>
      }
    ).getTracker.bind(guard)

    await expect(getTracker(requestWith('alice@example.com'))).resolves.toBe(
      'alice@example.com:203.0.113.7',
    )
    await expect(
      getTracker({ body: {}, realIp: '203.0.113.7' } as unknown as IWalnutAdminExpressRequest),
    ).resolves.toBe('203.0.113.7')
  })

  it('统一 OPAQUE start（body.identifier）tracker 对标识做摘要：不含原始邮箱/手机号', async () => {
    const guard = createGuard({ increment: vi.fn() })
    const getTracker = (
      guard as unknown as {
        getTracker: (req: IWalnutAdminExpressRequest, context?: ExecutionContext) => Promise<string>
      }
    ).getTracker.bind(guard)

    const tracker = await getTracker({
      body: { identifier: 'victim@example.com' },
      realIp: '203.0.113.7',
    } as unknown as IWalnutAdminExpressRequest)

    expect(tracker).toMatch(/^identifier:[0-9a-f]{64}:203\.0\.113\.7$/)
    expect(tracker).not.toContain('victim@example.com')
  })

  it('>5 个不同账号连续 login/start 不触发 42900（每个账号独立 10/60s 桶）', async () => {
    const storage = createCountingStorage()
    const guard = createGuard(storage)
    await guard.onModuleInit()

    for (let index = 0; index < 13; index++) {
      await expect(
        guard.handleRequest(requestPropsFor(requestWith(`account-${index}`))),
      ).resolves.toBe(true)
    }

    // 本地 guard 的动态覆盖生效：每次请求的 limit 都是 10（不是全局 120）
    expect(storage.increment).toHaveBeenCalledTimes(13)
    for (const call of storage.increment.mock.calls) {
      expect(call[2]).toBe(10)
    }
  })

  it('全局 guard 与专用 guard 的计数键不同（共享 storage 也不双计数）', async () => {
    const storage = createCountingStorage()
    const globalGuard = new WalnutAdminGuardThrottler(
      [{ ttl: 10_000, limit: 120 }],
      storage,
      new Reflector(),
      { get: () => undefined } as unknown as ModuleRef,
    )
    const localGuard = createGuard(storage)
    await globalGuard.onModuleInit()
    await localGuard.onModuleInit()

    const request = requestWith('alice@example.com')
    const context = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => ({ header: (): void => undefined }),
      }),
      getHandler: () => handlerOf('startLogin'),
      getClass: () => AuthOpaqueUserController,
    } as unknown as ExecutionContext

    await expect(globalGuard.canActivate(context)).resolves.toBe(true)
    await expect(localGuard.canActivate(context)).resolves.toBe(true)

    const keys = storage.increment.mock.calls.map((call) => String(call[0]))
    // tracker 不同（realIp vs userName:realIp）⇒ 两个桶；同一请求不会被计两次
    expect(new Set(keys).size).toBe(2)
    const limits = storage.increment.mock.calls.map((call) => Number(call[2]))
    expect(limits).toContain(120)
    expect(limits).toContain(10)
  })

  it('同一账号 login/finish 第 5 次 ⇒ 42901（调用方拿接口限流码，不是 42900）', async () => {
    const guard = createGuard(createCountingStorage())
    await guard.onModuleInit()
    const request = requestWith('alice@example.com')

    for (let index = 0; index < 4; index++) {
      await expect(guard.handleRequest(requestPropsFor(request, 'finishLogin'))).resolves.toBe(true)
    }

    const error = await guard
      .handleRequest(requestPropsFor(request, 'finishLogin'))
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionTooManyRequestsRateLimited)
    expect((error as WalnutAdminExceptionTooManyRequestsRateLimited).getResponse()).toMatchObject({
      errCode: 42901,
      meta: { retryAfterSec: 60 },
    })
  })
})

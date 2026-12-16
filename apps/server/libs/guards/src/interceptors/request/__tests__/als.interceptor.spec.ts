import type { ExecutionContext } from '@nestjs/common'
import type { IWalnutAdminDataScopeDescriptor } from '@walnut-server/db'
import { Reflector } from '@nestjs/core'
import { ALSRequestService } from '@walnut-server/als'
import { WALNUT_DATA_SCOPE_RLS_MODE } from '@walnut-server/db'
import { Role } from '@walnut/contract'
import { firstValueFrom, of } from 'rxjs'
import { describe, expect, it, vi } from 'vitest'
import { WALNUT_DATA_SCOPE_SYSTEM_CHANNEL_METADATA_KEY } from '../../../decorators/dataScope.decorator'
import { WalnutAdminGuardVisitorDeny } from '../../../guards/visitor.guard'
import { ALSRequestInterceptor } from '../als.interceptor'
// 系统通道 metadata 走 Reflector（单测自带 reflect-metadata，app 侧由 main.ts 引入）
import 'reflect-metadata'

/**
 * R2 批次 B5：ALS 拦截器改走 `WALNUT_ADMIN_AUTHORIZATION_PROVIDER.getDataScope` 端口。
 * 判据：
 * - 端口收到的 realm / clientType 是 AT 权威值；
 * - 描述符与 RLS 设置使用端口返回值（不再直接调 DataScopeService.resolveForUser）；
 * - 端口抛错 → anonymous fail-closed（不静默 ALL、不阻断请求）；
 * - `resolveUserDeptId` 仍走 DataScopeService（RLS 的账号部门输入）。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const DEPT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

function createContext(
  request: Record<string, unknown>,
  handler: (...args: unknown[]) => unknown = () => undefined,
): ExecutionContext {
  return {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => handler,
    getClass: () => class TestController {},
    getArgs: () => [],
    getArgByIndex: () => undefined,
    switchToRpc: () => ({}) as never,
    switchToWs: () => ({}) as never,
  } as unknown as ExecutionContext
}

function createHarness(provider: { getDataScope: ReturnType<typeof vi.fn> }) {
  const als = new ALSRequestService()
  const dataScopeService = {
    resolveUserDeptId: vi.fn(async () => DEPT_ID),
  }

  const interceptor = new ALSRequestInterceptor(
    als,
    dataScopeService as never,
    new Reflector(),
    provider as never,
  )

  return { interceptor, als, dataScopeService }
}

describe('alsRequestInterceptor：getDataScope 端口消费', () => {
  it('使用端口返回的描述符（realm/clientType 来自 AT），不直接调 DataScopeService', async () => {
    const descriptor: IWalnutAdminDataScopeDescriptor = { mode: 'DEPT', deptIds: [DEPT_ID] }
    const provider = { getDataScope: vi.fn(async () => descriptor) }
    const { interceptor, als, dataScopeService } = createHarness(provider)
    const request: Record<string, unknown> = {
      user: { userId: USER_ID, realm: 'admin', ct: 'admin-web' },
    }

    const result = await firstValueFrom(
      await interceptor.intercept(createContext(request), {
        // ALS 只在本拦截器建立的 async 上下文内可见 —— 在 handler 里读
        handle: () => of(als.get('dataScope')),
      }),
    )

    expect(result).toEqual(descriptor)
    expect(provider.getDataScope).toHaveBeenCalledWith(USER_ID, 'admin', 'admin-web')
    expect(dataScopeService.resolveUserDeptId).toHaveBeenCalledWith(USER_ID)
    expect(request.dataScopeRls).toEqual({
      mode: WALNUT_DATA_SCOPE_RLS_MODE.SCOPED,
      userId: USER_ID,
      deptIds: [DEPT_ID],
      userDeptId: DEPT_ID,
    })
  })

  it('端口抛错 → anonymous fail-closed（不静默 ALL），请求继续', async () => {
    const provider = {
      getDataScope: vi.fn(async () => {
        throw new Error('provider down')
      }),
    }
    const request: Record<string, unknown> = {
      user: { userId: USER_ID, realm: 'admin', ct: 'admin-web' },
    }
    const providerWithCatch = {
      getDataScope: provider.getDataScope,
    }

    // 拦截器内部 catch 端口错误；这里用真实 provider 替身
    const { interceptor, als } = createHarness(providerWithCatch)
    const result = await firstValueFrom(
      await interceptor.intercept(createContext(request), {
        handle: () => of(als.get('dataScope') ?? 'none'),
      }),
    )

    expect(result).toBe('none')
    expect((request.dataScopeRls as { mode: string }).mode).toBe(
      WALNUT_DATA_SCOPE_RLS_MODE.ANONYMOUS,
    )
  })

  it('已登录 + systemChannel + 端口抛错 → anonymous（系统通道不得覆盖已登录请求）', async () => {
    const provider = {
      getDataScope: vi.fn(async () => {
        throw new Error('provider down')
      }),
    }
    const { interceptor } = createHarness(provider)
    const handler = () => undefined
    Reflect.defineMetadata(WALNUT_DATA_SCOPE_SYSTEM_CHANNEL_METADATA_KEY, true, handler)
    const request: Record<string, unknown> = {
      user: { userId: USER_ID, realm: 'admin', ct: 'admin-web' },
    }

    await firstValueFrom(
      await interceptor.intercept(createContext(request, handler), { handle: () => of('ok') }),
    )

    expect((request.dataScopeRls as { mode: string }).mode).toBe(
      WALNUT_DATA_SCOPE_RLS_MODE.ANONYMOUS,
    )
  })

  it('已登录 + systemChannel + 端口返回 undefined → anonymous（不降级 system）', async () => {
    const provider = { getDataScope: vi.fn(async () => undefined) }
    const { interceptor } = createHarness(provider)
    const handler = () => undefined
    Reflect.defineMetadata(WALNUT_DATA_SCOPE_SYSTEM_CHANNEL_METADATA_KEY, true, handler)
    const request: Record<string, unknown> = {
      user: { userId: USER_ID, realm: 'admin', ct: 'admin-web' },
    }

    await firstValueFrom(
      await interceptor.intercept(createContext(request, handler), { handle: () => of('ok') }),
    )

    expect((request.dataScopeRls as { mode: string }).mode).toBe(
      WALNUT_DATA_SCOPE_RLS_MODE.ANONYMOUS,
    )
  })

  it('已登录 + systemChannel + 正常描述符 → 仍按描述符 scoped', async () => {
    const descriptor: IWalnutAdminDataScopeDescriptor = { mode: 'DEPT', deptIds: [DEPT_ID] }
    const provider = { getDataScope: vi.fn(async () => descriptor) }
    const { interceptor } = createHarness(provider)
    const handler = () => undefined
    Reflect.defineMetadata(WALNUT_DATA_SCOPE_SYSTEM_CHANNEL_METADATA_KEY, true, handler)
    const request: Record<string, unknown> = {
      user: { userId: USER_ID, realm: 'admin', ct: 'admin-web' },
    }

    await firstValueFrom(
      await interceptor.intercept(createContext(request, handler), { handle: () => of('ok') }),
    )

    expect(request.dataScopeRls).toEqual({
      mode: WALNUT_DATA_SCOPE_RLS_MODE.SCOPED,
      userId: USER_ID,
      deptIds: [DEPT_ID],
      userDeptId: DEPT_ID,
    })
  })

  it('匿名 + systemChannel → system（登录链/心跳语义）', async () => {
    const provider = { getDataScope: vi.fn(async () => ({ mode: 'ALL' })) }
    const { interceptor } = createHarness(provider)
    const handler = () => undefined
    Reflect.defineMetadata(WALNUT_DATA_SCOPE_SYSTEM_CHANNEL_METADATA_KEY, true, handler)
    const request: Record<string, unknown> = {}

    await firstValueFrom(
      await interceptor.intercept(createContext(request, handler), { handle: () => of('ok') }),
    )

    expect(provider.getDataScope).not.toHaveBeenCalled()
    expect((request.dataScopeRls as { mode: string }).mode).toBe(WALNUT_DATA_SCOPE_RLS_MODE.SYSTEM)
  })

  it('匿名请求不调用端口，RLS 缺省 anonymous', async () => {
    const provider = { getDataScope: vi.fn(async () => ({ mode: 'ALL' })) }
    const { interceptor } = createHarness(provider)
    const request: Record<string, unknown> = {}

    await firstValueFrom(
      await interceptor.intercept(createContext(request), { handle: () => of('ok') }),
    )

    expect(provider.getDataScope).not.toHaveBeenCalled()
    expect((request.dataScopeRls as { mode: string }).mode).toBe(
      WALNUT_DATA_SCOPE_RLS_MODE.ANONYMOUS,
    )
  })

  it('与 visitor guard 共用同一请求 AuthContextMemo：getRoles / getDataScope 各只调一次', async () => {
    const descriptor: IWalnutAdminDataScopeDescriptor = { mode: 'ALL' }
    const provider = {
      getRoles: vi.fn(async () => ({ roleNames: [Role.ADMIN] })),
      getDataScope: vi.fn(async () => descriptor),
    }
    const { interceptor } = createHarness(provider)
    const request: Record<string, unknown> = {
      user: { userId: USER_ID, realm: 'admin', ct: 'admin-web' },
    }

    const guard = new WalnutAdminGuardVisitorDeny(provider as never)
    await expect(guard.canActivate(createContext(request))).resolves.toBe(true)
    await firstValueFrom(
      await interceptor.intercept(createContext(request), { handle: () => of('ok') }),
    )
    // 同一 request 再走一次拦截器：memo 命中，端口不再重复调用
    await firstValueFrom(
      await interceptor.intercept(createContext(request), { handle: () => of('ok') }),
    )

    expect(provider.getRoles).toHaveBeenCalledTimes(1)
    expect(provider.getDataScope).toHaveBeenCalledTimes(1)
  })
})

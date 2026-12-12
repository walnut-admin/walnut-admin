import type { ExecutionContext } from '@nestjs/common'
import type { MockInstance } from 'vitest'
import { Logger } from '@nestjs/common'
import { Reflector } from '@nestjs/core'

import {
  createAuthContext,
  setAuthContextRealmFacts,
  setAuthContextSubject,
} from '@walnut-server/auth/modules/context/auth-context.writer'
import {
  WalnutAdminConstDecoratorJwtFreeKey,
  WalnutAdminConstDecoratorJwtOptionalKey,
} from '@walnut-server/auth/modules/jwt/jwt-access.guard'
import { WalnutAdminExceptionAccessTokenExpired } from '@walnut-server/exceptions/business/auth'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { firstValueFrom, of } from 'rxjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthContextFinalizeInterceptor } from '../auth-context-finalize.interceptor'
// Reflector 依赖 reflect-metadata；单测里显式引入（app 侧由 main.ts 引入）
import 'reflect-metadata'

/**
 * K0 · AuthContextFinalizeInterceptor。
 *
 * **stage 门控（K0 零行为变化的关键）**：受保护 handler 缺 subject 的 40101 断言只在
 * `stage === 'post-auth'` 时生效。K0 没有 guard 写 stage（恒 `pre-auth`），所以现有
 * 受保护请求不会因为「还没人写 subject」而被误杀；K1 由 JWT strategy 写入 subject 并
 * 推进 stage 后，这条断言才真正生效。
 */

const SUBJECT: IWalnutAdminAuthSubjectFacts = {
  userId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  deviceId: `d1_${'0123456789abcdef'.repeat(2)}`,
  realm: 'admin',
  clientType: 'admin-web',
  authzVersion: 1,
  roleIds: ['role-1'],
  roleNames: ['admin'],
  roleMode: 'combinable',
  currentRoleName: 'admin',
  mfaSetup: false,
  mfaVerified: false,
}

function createContext(
  request: Record<string, unknown>,
  handler: (...args: unknown[]) => unknown = () => undefined,
  controller: new (...args: never[]) => unknown = class TestController {},
): ExecutionContext {
  return {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => handler,
    getClass: () => controller,
    getArgs: () => [],
    getArgByIndex: () => undefined,
    switchToRpc: () => ({}) as never,
    switchToWs: () => ({}) as never,
  } as unknown as ExecutionContext
}

function createRequest(auth?: IWalnutAdminAuthContext): Record<string, unknown> {
  return auth === undefined ? {} : { auth }
}

function newAuth(stage: WalnutAdminAuthStage = 'pre-auth'): IWalnutAdminAuthContext {
  return createAuthContext({
    requestId: 'req-1',
    method: 'POST',
    path: '/auth/login',
    stage,
  })
}

async function run(
  interceptor: AuthContextFinalizeInterceptor,
  context: ExecutionContext,
): Promise<unknown> {
  return firstValueFrom(interceptor.intercept(context, { handle: () => of('handler-result') }))
}

function errCodeOf(error: unknown): unknown {
  const response = (error as { getResponse?: () => unknown }).getResponse?.()
  return (response as { errCode?: unknown } | undefined)?.errCode
}

async function caught(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error,
  )
}

let errorSpy: MockInstance<typeof Logger.prototype.error>

beforeEach(() => {
  errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  errorSpy.mockRestore()
})

describe('authContextFinalizeInterceptor：无 req.auth 时 no-op', () => {
  it('不创建上下文、不抛错、原样调用 handler', async () => {
    const request = createRequest()
    const interceptor = new AuthContextFinalizeInterceptor(new Reflector())

    await expect(run(interceptor, createContext(request))).resolves.toBe('handler-result')
    expect(request.auth).toBeUndefined()
  })

  it('非 HTTP 上下文同样 no-op', async () => {
    const interceptor = new AuthContextFinalizeInterceptor(new Reflector())
    const context = {
      getType: () => 'ws',
      switchToHttp: () => {
        throw new Error('should not be called')
      },
    } as unknown as ExecutionContext

    await expect(run(interceptor, context)).resolves.toBe('handler-result')
  })
})

describe('authContextFinalizeInterceptor：受保护 handler 缺 subject', () => {
  it('stage=post-auth + 缺 subject → 40101（K1 起生效的装配错误断言）', async () => {
    const auth = newAuth('post-auth')
    const interceptor = new AuthContextFinalizeInterceptor(new Reflector())

    const error = await caught(run(interceptor, createContext(createRequest(auth))))

    expect(error).toBeInstanceOf(WalnutAdminExceptionAccessTokenExpired)
    expect(errCodeOf(error)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED)
    expect(errorSpy).toHaveBeenCalled()
    // 断言失败发生在 freeze 之前：不把半装配的上下文冻结后交给 handler
    expect(Object.isFrozen(auth)).toBe(false)
  })

  it('stage=pre-auth（K0 常态）+ 缺 subject → 不抛错，handler 正常执行（零行为变化）', async () => {
    const auth = newAuth('pre-auth')
    const interceptor = new AuthContextFinalizeInterceptor(new Reflector())

    await expect(run(interceptor, createContext(createRequest(auth)))).resolves.toBe(
      'handler-result',
    )
    // 仍然冻结：上下文本身是完整的「暂无 subject」快照
    expect(Object.isFrozen(auth)).toBe(true)
  })

  it('匿名 handler（JwtFree）+ stage=post-auth + 缺 subject → 不抛错', async () => {
    const handler = () => undefined
    Reflect.defineMetadata(WalnutAdminConstDecoratorJwtFreeKey, true, handler)
    const auth = newAuth('post-auth')
    const interceptor = new AuthContextFinalizeInterceptor(new Reflector())

    await expect(run(interceptor, createContext(createRequest(auth), handler))).resolves.toBe(
      'handler-result',
    )
    expect(Object.isFrozen(auth)).toBe(true)
  })

  it('可选认证 handler（JwtOptional）+ stage=post-auth + 缺 subject → 不抛错', async () => {
    const handler = () => undefined
    Reflect.defineMetadata(WalnutAdminConstDecoratorJwtOptionalKey, true, handler)
    const auth = newAuth('post-auth')
    const interceptor = new AuthContextFinalizeInterceptor(new Reflector())

    await expect(run(interceptor, createContext(createRequest(auth), handler))).resolves.toBe(
      'handler-result',
    )
  })
})

describe('authContextFinalizeInterceptor：subject 存在时 realmFacts 必须存在', () => {
  it('subject 有、realmFacts 缺 → 40101', async () => {
    const auth = newAuth('post-auth')
    setAuthContextSubject(auth, SUBJECT)
    const interceptor = new AuthContextFinalizeInterceptor(new Reflector())

    const error = await caught(run(interceptor, createContext(createRequest(auth))))

    expect(error).toBeInstanceOf(WalnutAdminExceptionAccessTokenExpired)
    expect(errCodeOf(error)).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED)
  })

  it('subject + realmFacts 齐全 → 放行并冻结', async () => {
    const auth = newAuth('post-auth')
    setAuthContextSubject(auth, SUBJECT)
    setAuthContextRealmFacts(auth, {
      tokenRealm: 'admin',
      tokenClientType: 'admin-web',
      sessionRealm: 'admin',
      sessionClientType: 'admin-web',
      derivedRealm: 'admin',
      consistent: true,
    })
    const interceptor = new AuthContextFinalizeInterceptor(new Reflector())

    await expect(run(interceptor, createContext(createRequest(auth)))).resolves.toBe(
      'handler-result',
    )
    expect(Object.isFrozen(auth)).toBe(true)
    expect(Object.isFrozen(auth.subject)).toBe(true)
    expect(Object.isFrozen(auth.realmFacts)).toBe(true)
  })
})

describe('authContextFinalizeInterceptor：冻结', () => {
  it('handler 前冻结上下文与嵌套对象；冻结后写入抛错', async () => {
    const auth = newAuth()
    const interceptor = new AuthContextFinalizeInterceptor(new Reflector())

    await run(interceptor, createContext(createRequest(auth)))

    expect(Object.isFrozen(auth)).toBe(true)
    expect(Object.isFrozen(auth.transport)).toBe(true)
    expect(Object.isFrozen(auth.declaration)).toBe(true)
    expect(Object.isFrozen(auth.obligations)).toBe(true)
    expect(Object.isFrozen(auth.decisions)).toBe(true)
    expect(() => {
      auth.stage = 'post-auth'
    }).toThrow(TypeError)
  })

  it('冻结发生在 handler 执行之前的同一个同步阶段（handler 内可观测到已冻结）', async () => {
    const auth = newAuth()
    const interceptor = new AuthContextFinalizeInterceptor(new Reflector())
    let frozenInsideHandler = false

    await firstValueFrom(
      interceptor.intercept(createContext(createRequest(auth)), {
        handle: () => {
          frozenInsideHandler = Object.isFrozen(auth)
          return of(null)
        },
      }),
    )

    expect(frozenInsideHandler).toBe(true)
  })
})

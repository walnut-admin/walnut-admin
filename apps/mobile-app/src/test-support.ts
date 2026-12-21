import type { MobileHttpClient } from '@/http/fetch-client'
import type { AuthTokenResponseLike, SessionStore } from '@/session/session'
import { Buffer } from 'node:buffer'
import { vi } from 'vitest'
import { nextTick } from 'vue'
import { createSessionStore } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'

/**
 * mobile-app 测试共享 helper（只被测试 import，生产构建不引用）。
 *
 * 原先散落在 14 个测试文件里的 `makeAccessToken` / `fakeClient` / `createFlushStore` /
 * `flushPromises` / `waitFor` 与 `test-utils` 同质，统一收在这里；测试文件只留断言与
 * 本域 fixture。纯测试代码，禁止从 `src/**` 生产模块 import 本文件。
 */

export const TEST_NOW = 1_760_000_000_000

export function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.signature`
}

export function accessTokenFor(options: {
  clientType: 'admin-mobile' | 'mobile-app' | 'miniapp'
  realm: 'admin' | 'app'
  userName?: string
  expSeconds?: number
}): string {
  return makeJwt({
    userId: 'user-1',
    userName: options.userName ?? 'tester',
    roleIds: [],
    roleNames: [],
    currentRole: null,
    roleMode: 'manual',
    currentRoleName: 'admin',
    realm: options.realm,
    ct: options.clientType,
    mfaSetup: false,
    mfaVerified: false,
    exp: options.expSeconds ?? Math.floor(TEST_NOW / 1000) + 3600,
  })
}

export interface MakeAccessTokenOptions {
  /** Sign v3 会话 id（不传则 payload 不带 sid 字段）。 */
  sid?: string
  /** 绝对过期时间（秒）；优先于 expSeconds。 */
  exp?: number
  /** 距当前的秒数；默认 3600。 */
  expSeconds?: number
  userId?: string
  userName?: string
  realm?: 'admin' | 'app'
  ct?: 'mobile-app' | 'admin-mobile' | 'miniapp'
  mfaSetup?: boolean
  mfaVerified?: boolean
  iat?: number
}

/**
 * 会话 AT 工厂（v3 / MFA 用例）：缺省 app realm + mobile-app + tester + 1h 过期；
 * 需要 admin realm / sid / MFA 标记时按字段覆写，避免每个测试再抄一份 base64url 逻辑。
 */
export function makeAccessToken(options: MakeAccessTokenOptions = {}): string {
  const {
    sid,
    exp,
    expSeconds = 3600,
    userId = 'user-1',
    userName = 'tester',
    realm = 'app',
    ct = 'mobile-app',
    mfaSetup = false,
    mfaVerified = false,
    iat,
  } = options
  return makeJwt({
    userId,
    userName,
    ...(sid === undefined ? {} : { sid }),
    realm,
    ct,
    mfaSetup,
    mfaVerified,
    exp: exp ?? Math.floor(Date.now() / 1000) + expSeconds,
    ...(iat === undefined ? {} : { iat }),
  })
}

export function success<T>(data: T): Record<string, unknown> {
  return { code: 20000, msg: 'ok', data }
}

export function failure(code: number, msg = 'error'): Record<string, unknown> {
  return { code, msg, data: null }
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

export interface RecordedCall {
  url: string
  init: RequestInit
}

export function createRecordingFetch(
  handler: (call: RecordedCall, index: number) => Response | Promise<Response>,
): { fetch: typeof fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = []

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: RecordedCall = {
      url: typeof input === 'string' ? input : input.toString(),
      init: init ?? {},
    }
    calls.push(call)
    return handler(call, calls.length - 1)
  }) as typeof fetch

  return { fetch: fetchImpl, calls }
}

export function headerOf(call: RecordedCall, name: string): string | undefined {
  const headers = call.init.headers
  if (headers === undefined) return undefined

  if (headers instanceof Headers) {
    return headers.get(name) ?? undefined
  }

  if (Array.isArray(headers)) {
    const found = headers.find(([key]) => key.toLowerCase() === name.toLowerCase())
    return found?.[1]
  }

  const record = headers as Record<string, string>
  const key = Object.keys(record).find(
    (candidate) => candidate.toLowerCase() === name.toLowerCase(),
  )
  return key === undefined ? undefined : record[key]
}

export function bodyOf<T = unknown>(call: RecordedCall): T | undefined {
  return typeof call.init.body === 'string' ? (JSON.parse(call.init.body) as T) : undefined
}

export function createTestStore(options: {
  realm: 'admin' | 'app'
  withSession?: boolean
  refreshToken?: string
  sessionKey?: string
}): { store: SessionStore; accessToken: string } {
  const store = createSessionStore(createMemoryStorage())
  store.setDeviceId(`d1_${'a'.repeat(32)}`)

  const accessToken = accessTokenFor({
    clientType: 'mobile-app',
    realm: options.realm,
  })

  if (options.withSession === true) {
    store.setSession({
      accessToken,
      refreshToken: options.refreshToken ?? 'rt-1',
      sessionKey: options.sessionKey ?? 'session-key-1',
      userName: 'tester',
    })
  }

  return { store, accessToken }
}

export function authSuccess(
  accessToken: string,
  refreshToken = 'rt-2',
  sessionKey = 'session-key-1',
): AuthTokenResponseLike {
  return { accessToken, refreshToken, sessionKey, clientType: 'mobile-app' }
}

export interface FakeMobileClient {
  get: ReturnType<typeof vi.fn>
  post: ReturnType<typeof vi.fn>
  put: ReturnType<typeof vi.fn>
  delete: ReturnType<typeof vi.fn>
  refresh: ReturnType<typeof vi.fn>
  signout: ReturnType<typeof vi.fn>
  client: Pick<MobileHttpClient, 'get' | 'post' | 'put' | 'delete' | 'refresh' | 'signout'>
}

/**
 * 全量方法替身（每个方法都是 `vi.fn()`）：按需解构 `{ client, post }` / `{ client, refresh }`
 * 等即可，不再各文件重写一个只含两三个方法的对象。
 */
export function createFakeClient(): FakeMobileClient {
  const get = vi.fn()
  const post = vi.fn()
  const put = vi.fn()
  const deleteMethod = vi.fn()
  const refresh = vi.fn(async () => undefined)
  const signout = vi.fn(async () => undefined)
  return {
    get,
    post,
    put,
    delete: deleteMethod,
    refresh,
    signout,
    client: {
      get,
      post,
      put,
      delete: deleteMethod,
      refresh,
      signout,
    } as unknown as Pick<
      MobileHttpClient,
      'get' | 'post' | 'put' | 'delete' | 'refresh' | 'signout'
    >,
  }
}

export interface FlushStoreOptions {
  realm?: 'admin' | 'app'
  /** 预置已登录会话（accessToken + refreshToken + sessionKey）。 */
  withSession?: boolean
  /** 预置设备身份与设备 RSA 记录（签 v2 请求的必需材料）。 */
  withDevice?: boolean
}

/**
 * 带 flush 探针的 store：验证刷新 / 登出 / 清态会把异步安全存储写完。
 * 默认空 store（API 单测）；HTTP 客户端用例传 `{ withSession: true, withDevice: true }`。
 */
export function createFlushStore(options: FlushStoreOptions = {}): {
  store: ReturnType<typeof createSessionStore>
  flush: ReturnType<typeof vi.fn>
} {
  const { realm = 'admin', withSession = false, withDevice = false } = options
  const flush = vi.fn(async () => undefined)
  const store = createSessionStore({ ...createMemoryStorage(), flush })

  if (withDevice) {
    store.setDeviceId(`d1_${'a'.repeat(32)}`)
    store.setDeviceRsaKey('device-rsa-record')
  }

  if (withSession) {
    store.setSession({
      accessToken: accessTokenFor({ clientType: 'mobile-app', realm, userName: 'tester' }),
      refreshToken: 'rt-1',
      sessionKey: 'session-key-1',
      userName: 'tester',
    })
  }

  return { store, flush }
}

/** 让排队的微任务 / Vue 更新跑完（jsdom 组件用例与路由守卫共用）。 */
export async function flushPromises(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
  await nextTick()
}

/** 轮询直到条件成立；超时抛错（不吞异常、不用固定 sleep）。 */
export async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error('waitFor timed out')
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

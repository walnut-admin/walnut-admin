import type { AuthTokenResponseLike, SessionStore } from '@/session/session'
import { Buffer } from 'node:buffer'
import { createSessionStore } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'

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
  clientType: 'admin-mobile' | 'mobile-app'
  realm: 'admin' | 'app'
  withSession?: boolean
  refreshToken?: string
  sessionKey?: string
}): { store: SessionStore; accessToken: string } {
  const store = createSessionStore(createMemoryStorage())
  store.setDeviceId(`d1_${'a'.repeat(32)}`)

  const accessToken = accessTokenFor({
    clientType: options.clientType,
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
  clientType: 'admin-mobile' | 'mobile-app',
  refreshToken = 'rt-2',
  sessionKey = 'session-key-1',
): AuthTokenResponseLike {
  return { accessToken, refreshToken, sessionKey, clientType }
}

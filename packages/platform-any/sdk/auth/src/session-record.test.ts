import { describe, expect, it } from 'vitest'
import { makeJwt } from './__tests__/fakes'
import {
  AuthSessionError,
  buildAuthSessionView,
  decodeJwtPayload,
  isAccessTokenUsable,
  isSafeCredentialString,
  isSessionRecordForClientType,
  mergeAuthSessionRecord,
} from './index'

const MOBILE = { clientType: 'mobile-app' } as const

function expectCode(fn: () => unknown, code: string) {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(AuthSessionError)
    expect((error as AuthSessionError).code).toBe(code)
    return
  }
  throw new Error(`expected ${code} to be thrown`)
}

describe('decodeJwtPayload / isAccessTokenUsable', () => {
  it('decodes unicode userName; malformed tokens return null without throwing', () => {
    const token = makeJwt({ ct: 'mobile-app', userName: '张三', userId: 'u1', exp: 2_000 })
    expect(decodeJwtPayload(token)).toMatchObject({
      ct: 'mobile-app',
      userName: '张三',
      userId: 'u1',
    })
    expect(decodeJwtPayload('not-a-jwt')).toBeNull()
    expect(decodeJwtPayload('a.%%%.c')).toBeNull()
    expect(decodeJwtPayload('')).toBeNull()
    expect(decodeJwtPayload('a.W10.c')).toBeNull()
  })

  it('isAccessTokenUsable keeps skew; missing exp delegates to the server (true)', () => {
    const now = 1_700_000_000_000
    const fresh = makeJwt({ exp: Math.floor((now + 120_000) / 1000) })
    const withinSkew = makeJwt({ exp: Math.floor((now + 30_000) / 1000) })
    expect(isAccessTokenUsable(fresh, 60_000, now)).toBe(true)
    expect(isAccessTokenUsable(withinSkew, 60_000, now)).toBe(false)
    expect(isAccessTokenUsable('opaque-token', 60_000, now)).toBe(true)
    expect(isAccessTokenUsable(makeJwt({}), 60_000, now)).toBe(true)
  })
})

describe('isSafeCredentialString', () => {
  it('rejects overlong values and CR / LF / NUL; allows empty string', () => {
    expect(isSafeCredentialString('abc', 3)).toBe(true)
    expect(isSafeCredentialString('abcd', 3)).toBe(false)
    expect(isSafeCredentialString('a\rb', 10)).toBe(false)
    expect(isSafeCredentialString('a\nb', 10)).toBe(false)
    expect(isSafeCredentialString('a\0b', 10)).toBe(false)
    expect(isSafeCredentialString('', 10)).toBe(true)
  })
})

describe('mergeAuthSessionRecord', () => {
  const current = {
    accessToken: 'old-at',
    refreshToken: 'old-rt',
    sessionKey: 'old-sk',
    userName: 'old-user',
  }

  it('throws INVALID_TOKEN_PAYLOAD when login payload has no accessToken', () => {
    expectCode(
      () => mergeAuthSessionRecord(null, {}, { ...MOBILE, mode: 'login' }),
      'INVALID_TOKEN_PAYLOAD',
    )
  })

  it('throws CLIENT_MISMATCH when payload.clientType or AT ct differs', () => {
    expectCode(
      () => mergeAuthSessionRecord(null, { accessToken: 'at', clientType: 'admin-web' }, MOBILE),
      'CLIENT_MISMATCH',
    )
    const wrongCt = makeJwt({ ct: 'admin-mobile' })
    expectCode(
      () => mergeAuthSessionRecord(null, { accessToken: wrongCt }, MOBILE),
      'CLIENT_MISMATCH',
    )
  })

  it('login does not inherit old RT / sessionKey / userName', () => {
    const record = mergeAuthSessionRecord(
      current,
      { accessToken: 'at-login', clientType: 'mobile-app' },
      { ...MOBILE, mode: 'login' },
    )
    expect(record).toEqual({
      accessToken: 'at-login',
      refreshToken: '',
      sessionKey: '',
      userName: '',
    })
  })

  it('refresh keeps old RT / sessionKey when absent; rotates when present', () => {
    const kept = mergeAuthSessionRecord(current, { accessToken: 'at-2' }, MOBILE)
    expect(kept).toEqual({ ...current, accessToken: 'at-2' })

    const rotated = mergeAuthSessionRecord(
      current,
      { accessToken: 'at-3', refreshToken: 'rt-3', sessionKey: 'sk-3' },
      MOBILE,
    )
    expect(rotated).toEqual({
      accessToken: 'at-3',
      refreshToken: 'rt-3',
      sessionKey: 'sk-3',
      userName: 'old-user',
    })
  })

  it('requireRefreshToken rejects a missing RT in login mode; rotate with a new RT passes', () => {
    expectCode(
      () =>
        mergeAuthSessionRecord(
          current,
          { accessToken: 'at-2' },
          {
            ...MOBILE,
            mode: 'login',
            requireRefreshToken: true,
          },
        ),
      'MISSING_REFRESH_TOKEN',
    )
    const fromPayload = mergeAuthSessionRecord(
      current,
      { accessToken: 'at-2', refreshToken: 'rt-2' },
      { ...MOBILE, mode: 'rotate', requireRefreshToken: true },
    )
    expect(fromPayload.refreshToken).toBe('rt-2')

    // refresh 模式即使当前会话有旧 RT，requireRefreshToken 也要求响应真正回传新 RT。
    expectCode(
      () =>
        mergeAuthSessionRecord(
          current,
          { accessToken: 'at-2' },
          {
            ...MOBILE,
            mode: 'refresh',
            requireRefreshToken: true,
          },
        ),
      'MISSING_REFRESH_TOKEN',
    )
  })

  it('requireSessionKey falls back to fallbackSessionKey / current, or rejects when still empty', () => {
    const withFallback = mergeAuthSessionRecord(
      null,
      { accessToken: 'at', refreshToken: 'rt' },
      { ...MOBILE, mode: 'login', fallbackSessionKey: 'handshake-sk' },
    )
    expect(withFallback.sessionKey).toBe('handshake-sk')

    expectCode(
      () =>
        mergeAuthSessionRecord(
          null,
          { accessToken: 'at', refreshToken: 'rt' },
          {
            ...MOBILE,
            mode: 'login',
            requireSessionKey: true,
          },
        ),
      'INVALID_TOKEN_PAYLOAD',
    )
  })

  it('userName: AT claim beats old value; explicit userName beats claim', () => {
    const token = makeJwt({ ct: 'mobile-app', userName: 'JWT User' })
    const record = mergeAuthSessionRecord(
      { ...current, userName: 'old' },
      { accessToken: token },
      MOBILE,
    )
    expect(record.userName).toBe('JWT User')

    const explicit = mergeAuthSessionRecord(
      { ...current, userName: 'old' },
      { accessToken: token },
      { ...MOBILE, userName: 'Explicit User' },
    )
    expect(explicit.userName).toBe('Explicit User')
  })

  it('isSessionRecordForClientType allows opaque / no-ct tokens and rejects mismatched ct', () => {
    expect(isSessionRecordForClientType({ accessToken: 'opaque' }, 'mobile-app')).toBe(true)
    expect(
      isSessionRecordForClientType({ accessToken: makeJwt({ ct: 'miniapp' }) }, 'mobile-app'),
    ).toBe(false)
    expect(
      isSessionRecordForClientType({ accessToken: makeJwt({ ct: 'mobile-app' }) }, 'mobile-app'),
    ).toBe(true)
  })
})

describe('buildAuthSessionView', () => {
  it('contains only non-secret display fields', () => {
    const token = makeJwt({
      ct: 'mobile-app',
      realm: 'admin',
      userId: 'u1',
      sid: 'sid-1',
      mfaVerified: true,
      exp: 1_800_000_000,
    })
    const view = buildAuthSessionView(
      { accessToken: token, refreshToken: 'rt', sessionKey: 'sk', userName: 'alice' },
      'mobile-app',
    )
    expect(view).toEqual({
      userName: 'alice',
      userId: 'u1',
      realm: 'admin',
      clientType: 'mobile-app',
      sid: 'sid-1',
      mfaVerified: true,
      accessTokenExpiresAt: 1_800_000_000_000,
    })
    const serialized = JSON.stringify(view)
    expect(serialized).not.toContain('"rt"')
    expect(serialized).not.toContain(token)
  })
})

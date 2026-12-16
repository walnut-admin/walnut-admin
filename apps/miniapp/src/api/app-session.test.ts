import { afterEach, describe, expect, it } from 'vitest'
import {
  applyAuthTokenPayload,
  MiniAppAuthError,
  resolveUserNameFromAccessToken,
} from './app-session'
import {
  clearAuthSession,
  clearDeviceId,
  getAccessToken,
  getRefreshToken,
  getSignCredentials,
  setAuthSession,
  setRefreshToken,
  setSignCredentials,
} from './auth-token'

/**
 * 登录响应 → 端侧凭证存储的管道（OTP / 基础 openid 共用）。
 *
 * OPAQUE 登录已移除：小程序运行期没有标准 WebAssembly，服务端入口也不允许 miniapp；
 * 完整登录链分别由 `otp.test.ts` / `wechat.test.ts` 覆盖。
 */

const JWT = 'header.eyJ1c2VyTmFtZSI6ImFsaWNlIiwidXNlcklkIjoidTEifQ.signature'

describe('applyAuthTokenPayload（登录响应落 AT + RT）', () => {
  afterEach(() => {
    clearAuthSession()
    clearDeviceId()
  })

  it('响应含 refreshToken ⇒ AT 与 RT 分键落存储', () => {
    const session = applyAuthTokenPayload(
      { accessToken: 'at-1', sessionKey: 'sk-1', refreshToken: 'rt-1' },
      'alice',
    )

    expect(session).toEqual({ accessToken: 'at-1', sessionKey: 'sk-1', userName: 'alice' })
    expect(getAccessToken()).toBe('at-1')
    expect(getRefreshToken()).toBe('rt-1')
  })

  it('响应没有 sessionKey 时用调用方兜底值', () => {
    const session = applyAuthTokenPayload(
      { accessToken: 'at-2', sessionKey: '', refreshToken: 'rt-2' },
      'bob',
      'otp-session-key',
    )

    expect(session.sessionKey).toBe('otp-session-key')
  })

  it('响应没有 refreshToken 时保留已有 RT（不误清新值）', () => {
    setRefreshToken('existing-jti')

    applyAuthTokenPayload({ accessToken: 'at-3', sessionKey: '' }, 'carol')

    expect(getAccessToken()).toBe('at-3')
    expect(getRefreshToken()).toBe('existing-jti')
  })

  it('login 模式换会话：响应缺 RT / signKey 时清掉旧凭据，不继承上一会话', () => {
    setRefreshToken('old-rt')
    setSignCredentials({ signKey: 'old-key', signKeyId: 'old-id', expiresAt: 1 })

    applyAuthTokenPayload(
      { accessToken: 'at-login', sessionKey: 'new-sk', refreshToken: 'new-rt' },
      'new-user',
      '',
      { mode: 'login' },
    )

    expect(getAccessToken()).toBe('at-login')
    expect(getRefreshToken()).toBe('new-rt')
    // 响应不带 signKey 三件套 ⇒ 旧 signKey 必须清掉（下一笔业务请求重新签发）。
    expect(getSignCredentials()).toBeNull()

    // 响应也不带 refreshToken 的换会话（如换绑返回缺字段）：旧 RT 不复活。
    applyAuthTokenPayload({ accessToken: 'at-login-2', sessionKey: 'sk' }, 'new-user', '', {
      mode: 'login',
    })
    expect(getRefreshToken()).toBe('')
  })
})

describe('applyAuthTokenPayload（clientType / signKey）', () => {
  afterEach(() => {
    clearAuthSession()
  })

  it('clientType=miniapp + signKey 三件套 ⇒ 写入签名凭据槽', () => {
    const expiresAt = Date.now() + 3_600_000

    applyAuthTokenPayload(
      {
        accessToken: 'at-wechat',
        sessionKey: 'sk',
        refreshToken: 'rt',
        clientType: 'miniapp',
        signKey: 'sign-key',
        signKeyId: 'sign-key-id',
        signKeyExpiresAt: expiresAt,
      },
      'wechat-user',
    )

    expect(getSignCredentials()).toEqual({
      signKey: 'sign-key',
      signKeyId: 'sign-key-id',
      expiresAt,
    })
  })

  it('signKey 三件套不齐时跳过（不写半套凭据）', () => {
    applyAuthTokenPayload(
      { accessToken: 'at', clientType: 'miniapp', signKey: 'k', signKeyId: 'id' },
      'u',
    )

    expect(getSignCredentials()).toBeNull()
  })

  it('clientType 非 miniapp ⇒ CLIENT_MISMATCH（不落任何 token）', () => {
    expect(() =>
      applyAuthTokenPayload({ accessToken: 'at', clientType: 'admin-web' }, 'u'),
    ).toThrowError(expect.objectContaining({ code: 'CLIENT_MISMATCH' }))
    expect(getAccessToken()).toBe('')
  })

  it('缺 accessToken ⇒ INVALID_TOKEN_PAYLOAD（不伪造登录态）', () => {
    expect(() =>
      applyAuthTokenPayload({ sessionKey: 'sk', clientType: 'miniapp' }, 'u'),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_TOKEN_PAYLOAD' }))
  })
})

describe('resolveUserNameFromAccessToken', () => {
  afterEach(() => {
    clearAuthSession()
  })

  it('从 JWT payload 解出 userName', () => {
    expect(resolveUserNameFromAccessToken(JWT)).toBe('alice')
  })

  it('解不出时回落到当前会话（登录前为空串）', () => {
    expect(resolveUserNameFromAccessToken('not-a-jwt')).toBe('')

    setAuthSession({ accessToken: 'at', sessionKey: '', userName: 'fallback' })
    expect(resolveUserNameFromAccessToken('not-a-jwt')).toBe('fallback')
  })
})

describe('miniAppAuthError', () => {
  it('保留 code / httpCode 与 name', () => {
    const error = new MiniAppAuthError('CLIENT_MISMATCH', 'mismatch', 40121)
    expect(error).toMatchObject({
      name: 'MiniAppAuthError',
      code: 'CLIENT_MISMATCH',
      httpCode: 40121,
      message: 'mismatch',
    })
  })
})

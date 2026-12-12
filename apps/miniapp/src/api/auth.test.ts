import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { afterEach, describe, expect, it } from 'vitest'
import { MiniAppHttpError } from '@/http/http-client'
import { applyAuthTokenPayload, toMiniAppAuthError } from './auth'
import {
  clearAuthSession,
  clearDeviceId,
  getAccessToken,
  getRefreshToken,
  getSignCredentials,
  setRefreshToken,
} from './auth-token'

/**
 * 登录响应 → 端侧凭证存储的管道。
 *
 * 注意：`loginWithOpaque` 的完整 4 步依赖标准 WebAssembly（小程序运行期不存在）与
 * 服务端 OPAQUE 入口白名单（当前仅 admin-web/admin-desktop），因此本文件只把
 * 「响应落 RT」这一层做成可测纯函数；完整登录见文末 `describe.skip`。
 */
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

  it('响应没有 sessionKey 时用 OPAQUE finish 的会话密钥兜底', () => {
    const session = applyAuthTokenPayload(
      { accessToken: 'at-2', sessionKey: '', refreshToken: 'rt-2' },
      'bob',
      'opaque-session-key',
    )

    expect(session.sessionKey).toBe('opaque-session-key')
  })

  it('响应没有 refreshToken 时保留已有 RT（不误清新值）', () => {
    setRefreshToken('existing-jti')

    applyAuthTokenPayload({ accessToken: 'at-3', sessionKey: '' }, 'carol')

    expect(getAccessToken()).toBe('at-3')
    expect(getRefreshToken()).toBe('existing-jti')
  })
})

describe('toMiniAppAuthError（终态码不落到 UNKNOWN）', () => {
  it.each([
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH, 'CLIENT_MISMATCH'],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED, 'CLIENT_NOT_ALLOWED'],
    [
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
      'SESSION_ABSOLUTE_EXPIRED',
    ],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED, 'RT_REUSE_DETECTED'],
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH, 'DUPLICATE_SIGN_IN'],
  ])('%i → %s', (code, expected) => {
    const mapped = toMiniAppAuthError(new MiniAppHttpError(code, `code ${code}`))

    expect(mapped.code).toBe(expected)
    expect(mapped.httpCode).toBe(code)
  })
})

describe('applyAuthTokenPayload（微信登录：clientType / signKey）', () => {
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

  it('缺 accessToken ⇒ 抛错（不伪造登录态）', () => {
    expect(() =>
      applyAuthTokenPayload({ sessionKey: 'sk', clientType: 'miniapp' }, 'u'),
    ).toThrowError(expect.objectContaining({ code: 'UNKNOWN' }))
  })
})

describe.skip('loginWithOpaque（登录路线未对小程序开放，管道单测已就绪）', () => {
  /**
   * 跳过原因（不是假通过）：小程序运行期没有标准 WebAssembly，`isOpaqueRuntimeSupported()`
   * 恒 false；服务端 OPAQUE 入口只允许 admin-web/admin-desktop（40122），本端声明
   * `x-client-type: miniapp` 会被白名单拒绝。登录路线拍板后接上真实后端再启用。
   */
  it('start → finish 成功后 AT/RT 落存储', () => {
    expect(true).toBe(true)
  })
})

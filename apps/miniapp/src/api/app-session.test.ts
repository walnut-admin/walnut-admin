import { Buffer } from 'node:buffer'
import { isExportKey } from '@walnut/sign-sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { resetMiniAppAuthClientForTests } from '@/http/business/auth-client'
import { getExportKey, setExportKey } from '@/utils/export-key'
import {
  applyAuthTokenPayload,
  MiniAppAuthError,
  resolveUserNameFromAccessToken,
} from './app-session'
import {
  clearAuthSession,
  clearDeviceId,
  getAccessToken,
  getAuthSession,
  getRefreshToken,
  setAuthSession,
  setRefreshToken,
} from './auth-token'

/**
 * 登录响应 → 端侧凭证存储的管道（OTP / 基础 openid 共用）。
 *
 * OPAQUE 登录已移除：小程序运行期没有标准 WebAssembly，服务端入口也不允许 miniapp；
 * 完整登录链分别由 `otp.test.ts` / `wechat.test.ts` 覆盖。
 *
 * 落盘现在由 `@walnut/auth-sdk` 的 `commitAuthResponse` 提交（校验 / 合并 / login 清旧会话 /
 * 写加密存储 / version++）；本文件断言端侧可观察结果不变。
 */

const JWT = 'header.eyJ1c2VyTmFtZSI6ImFsaWNlIiwidXNlcklkIjoidTEifQ.signature'

describe('applyAuthTokenPayload（登录响应落 AT + RT）', () => {
  afterEach(() => {
    clearAuthSession()
    clearDeviceId()
    resetMiniAppAuthClientForTests()
  })

  it('响应含 refreshToken ⇒ AT 与 RT 分键落存储', async () => {
    const session = await applyAuthTokenPayload(
      { accessToken: 'at-1', sessionKey: 'sk-1', refreshToken: 'rt-1' },
      'alice',
    )

    expect(session).toEqual({ accessToken: 'at-1', sessionKey: 'sk-1', userName: 'alice' })
    expect(getAccessToken()).toBe('at-1')
    expect(getRefreshToken()).toBe('rt-1')
  })

  it('响应没有 sessionKey 时用调用方兜底值', async () => {
    const session = await applyAuthTokenPayload(
      { accessToken: 'at-2', sessionKey: '', refreshToken: 'rt-2' },
      'bob',
      'otp-session-key',
    )

    expect(session.sessionKey).toBe('otp-session-key')
  })

  it('响应没有 refreshToken 时保留已有 RT（不误清新值）', async () => {
    // 轮换（默认 mode）发生在已有会话内：缺 RT 时 SDK 合并回落旧 RT。
    setAuthSession({ accessToken: 'at-old', sessionKey: '', userName: 'carol' })
    setRefreshToken('existing-jti')

    await applyAuthTokenPayload({ accessToken: 'at-3', sessionKey: '' }, 'carol')

    expect(getAccessToken()).toBe('at-3')
    expect(getRefreshToken()).toBe('existing-jti')
  })

  it('mfa 轮换 requireRefreshToken:true：响应缺 RT 时拒绝，不保留已换锁的旧 RT', async () => {
    setAuthSession({ accessToken: 'at-old', sessionKey: '', userName: 'carol' })
    setRefreshToken('rotated-away-jti')

    await expect(
      applyAuthTokenPayload({ accessToken: 'at-mfa', sessionKey: '' }, 'carol', '', {
        requireRefreshToken: true,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_TOKEN_PAYLOAD' })
    // SDK 校验发生在落盘前：旧记录未被半截覆盖（调用方按错误处理，不当作验证成功）。
    expect(getAccessToken()).toBe('at-old')

    // 响应带新 RT 时正常轮换。
    await applyAuthTokenPayload({ accessToken: 'at-mfa-2', refreshToken: 'new-jti' }, 'carol', '', {
      requireRefreshToken: true,
    })
    expect(getAccessToken()).toBe('at-mfa-2')
    expect(getRefreshToken()).toBe('new-jti')
  })

  it('login 模式换会话：响应缺 RT 时清掉旧 RT，sessionKey 用新响应（不继承上一会话）', async () => {
    setAuthSession({ accessToken: 'at-old', sessionKey: 'old-sk', userName: 'old-user' })
    setRefreshToken('old-rt')

    await applyAuthTokenPayload(
      { accessToken: 'at-login', sessionKey: 'new-sk', refreshToken: 'new-rt' },
      'new-user',
      '',
      { mode: 'login' },
    )

    expect(getAccessToken()).toBe('at-login')
    expect(getRefreshToken()).toBe('new-rt')
    // sessionKey 落加密存储（随 ACCESS 记录），新登录不继承旧会话的 sessionKey。
    expect(getAuthSession()?.sessionKey).toBe('new-sk')

    // 响应也不带 refreshToken 的换会话（如换绑返回缺字段）：旧 RT 不复活。
    await applyAuthTokenPayload({ accessToken: 'at-login-2', sessionKey: 'sk' }, 'new-user', '', {
      mode: 'login',
    })
    expect(getRefreshToken()).toBe('')
  })
})

describe('applyAuthTokenPayload（clientType / 旧 signKey 字段失效）', () => {
  afterEach(() => {
    clearAuthSession()
    resetMiniAppAuthClientForTests()
  })

  it('旧服务端仍回 signKey 三件套：只落 AT/sessionKey/RT，不再保存 signKey（不再产生 signKey 请求）', async () => {
    await applyAuthTokenPayload(
      {
        accessToken: 'at-wechat',
        sessionKey: 'sk',
        refreshToken: 'rt',
        clientType: 'miniapp',
        signKey: 'sign-key',
        signKeyId: 'sign-key-id',
        signKeyExpiresAt: Date.now() + 3_600_000,
      },
      'wechat-user',
    )
    expect(getAuthSession()).toMatchObject({ accessToken: 'at-wechat', sessionKey: 'sk' })
    // AuthCredentialStore 已无 signKey API（旧槽只在清理时删除）。
    const { createAuthCredentialStore } = await import('./auth-token')
    const store = createAuthCredentialStore({
      getItem: () => null,
      setItem: () => true,
      removeItem: () => {},
    }) as unknown as Record<string, unknown>
    expect('getSignCredentials' in store).toBe(false)
  })

  it('clientType 非 miniapp ⇒ CLIENT_MISMATCH（不落任何 token）', async () => {
    await expect(
      applyAuthTokenPayload({ accessToken: 'at', clientType: 'admin-web' }, 'u'),
    ).rejects.toMatchObject({ code: 'CLIENT_MISMATCH' })
    expect(getAccessToken()).toBe('')
  })

  it('缺 accessToken ⇒ INVALID_TOKEN_PAYLOAD（不伪造登录态）', async () => {
    await expect(
      applyAuthTokenPayload({ sessionKey: 'sk', clientType: 'miniapp' }, 'u'),
    ).rejects.toMatchObject({ code: 'INVALID_TOKEN_PAYLOAD' })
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

/**
 * 客户端加密根 `exportKey`（64B base64url / 86 字符；登录响应不含该字段，客户端本地获得）：
 * - OPAQUE：loginWithOpaque 把 `finishOpaqueLogin().exportKey` 经 options 传入 → 原样写入；
 * - 其他登录方式（OTP / 微信）：登录成功（mode=login）且未传 → 本地 CSPRNG 生成；
 * - rotate / MFA：不重新生成 → 保留当前值；login 换会话 → 生成新的（不继承上一会话）；
 * - 只存内存，不写 storage / 日志；clearAuthSession 清空。
 */
describe('applyAuthTokenPayload（exportKey：客户端加密根）', () => {
  const OPAQUE_EXPORT_KEY = Buffer.from(
    Uint8Array.from({ length: 64 }, (_, index) => (index * 17 + 9) & 0xff),
  ).toString('base64url')

  afterEach(() => {
    clearAuthSession()
    clearDeviceId()
    resetMiniAppAuthClientForTests()
  })

  it('opaque：options.exportKey（finishOpaqueLogin().exportKey）原样写入统一状态并返回；不混入 AuthSession 落盘形状', async () => {
    const session = await applyAuthTokenPayload(
      {
        accessToken: 'at-opaque',
        sessionKey: 'sk-opaque',
        refreshToken: 'rt-opaque',
      },
      'alice',
      '',
      { mode: 'login', exportKey: OPAQUE_EXPORT_KEY },
    )

    expect(isExportKey(OPAQUE_EXPORT_KEY)).toBe(true)
    expect(session.exportKey).toBe(OPAQUE_EXPORT_KEY)
    expect(getExportKey()).toBe(OPAQUE_EXPORT_KEY)
    // 会话落盘形状（AuthSession）不包含该字段；它只活在独立内存模块里
    expect(JSON.stringify(getAuthSession())).not.toContain(OPAQUE_EXPORT_KEY)
  })

  it('其他登录方式（未传 exportKey）→ 登录成功本地生成 64B exportKey；两次登录不同', async () => {
    const first = await applyAuthTokenPayload(
      { accessToken: 'at-otp', sessionKey: 'sk-otp', refreshToken: 'rt-otp' },
      'alice',
      '',
      { mode: 'login' },
    )
    expect(isExportKey(first.exportKey)).toBe(true)
    expect(first.exportKey).toHaveLength(86)
    expect(getExportKey()).toBe(first.exportKey)

    const second = await applyAuthTokenPayload(
      { accessToken: 'at-wechat', sessionKey: 'sk-wechat', refreshToken: 'rt-wechat' },
      'alice',
      '',
      { mode: 'login' },
    )
    expect(isExportKey(second.exportKey)).toBe(true)
    // 新登录 = 新随机会话根（OPAQUE 的稳定性来自其 client-only exportKey；非 OPAQUE 每次登录随机）
    expect(second.exportKey).not.toBe(first.exportKey)
  })

  it('rotate / MFA 不重新生成 → 保留同会话已有 exportKey（不重发）', async () => {
    await applyAuthTokenPayload({ accessToken: 'at-1', sessionKey: 'sk' }, 'alice', '', {
      mode: 'login',
      exportKey: OPAQUE_EXPORT_KEY,
    })

    await applyAuthTokenPayload({ accessToken: 'at-2', sessionKey: '' }, 'alice', '', {
      mode: 'rotate',
    })

    expect(getExportKey()).toBe(OPAQUE_EXPORT_KEY)
  })

  it('login 换会话但未传 exportKey → 生成新根替换上一会话（不继承旧值、也不留空）', async () => {
    setExportKey(OPAQUE_EXPORT_KEY)

    await applyAuthTokenPayload({ accessToken: 'at-new', sessionKey: 'sk-new' }, 'bob', '', {
      mode: 'login',
    })
    const generated = getExportKey()
    expect(isExportKey(generated)).toBe(true)
    expect(generated).not.toBe(OPAQUE_EXPORT_KEY)
  })

  it('clearAuthSession → 清空内存 exportKey', async () => {
    setExportKey(OPAQUE_EXPORT_KEY)
    expect(getExportKey()).toBe(OPAQUE_EXPORT_KEY)
    clearAuthSession()
    expect(getExportKey()).toBe('')
  })
})

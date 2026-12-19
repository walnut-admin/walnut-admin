import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { resolveCodePolicy } from '@walnut/request/code-policy'
import { describe, expect, it } from 'vitest'
import { MOBILE_CODE_OVERRIDES } from '../business/policy'

/**
 * 四端错误码决策矩阵（mobile-app 列）的机械守护：
 * canonical = `@walnut/request/code-policy`；mobile 唯一 override = 40100 business（只抛错不清态）。
 * 页面表现（无全局 toast，由页面按 code 内联）由 `fetch-client.request-layer.test.ts` /
 * `views/**` 的页面测试覆盖，这里锁定「自动动作 / notify / 类型」不漂移。
 */
describe('四端错误码矩阵：mobile-app 的 canonical / override 决策', () => {
  const resolve = (code: number, meta?: Record<string, unknown>) =>
    resolveCodePolicy(code, 'mobile-app', MOBILE_CODE_OVERRIDES, meta)

  it('登录意图 40050–40066：login-intent + notify never（扫码页内联；无全局 toast）', () => {
    for (let code = 40050; code <= 40057; code += 1) {
      expect(resolve(code), String(code)).toMatchObject({
        class: 'login-intent',
        action: 'business',
        notify: 'never',
      })
    }
    for (let code = 40060; code <= 40066; code += 1) {
      expect(resolve(code), String(code)).toMatchObject({
        class: 'login-intent',
        action: 'business',
        notify: 'never',
      })
    }
  })

  it('显式业务类型：参数 / not-found / 5xx / 503 / timeout', () => {
    expect(resolve(Code.BAD_REQUEST_DATA_STALE)).toMatchObject({
      class: 'request-invalid',
      action: 'business',
      notify: 'auto',
    })
    expect(resolve(Code.NOT_FOUND_DATA_NOT_FOUND)).toMatchObject({
      class: 'not-found',
      notify: 'auto',
    })
    expect(resolve(Code.INTERNAL_SERVER_ERROR_DATABASE)).toMatchObject({
      class: 'server-error',
      notify: 'auto',
    })
    expect(resolve(Code.SERVICE_UNAVAILABLE_ENDPOINT_DOWN)).toMatchObject({
      class: 'service-unavailable',
      notify: 'auto',
    })
    expect(resolve(Code.GATEWAY_TIMEOUT)).toMatchObject({ class: 'timeout', notify: 'auto' })
  })

  it('登录业务码：business + notify auto（login-flow 按 code 呈现内联文案）', () => {
    for (const code of [
      Code.UNAUTHORIZED_INVALID_CREDENTIALS,
      Code.UNAUTHORIZED_ACCOUNT_BANNED,
      Code.UNAUTHORIZED_SIGNUP_BANNED,
      Code.UNAUTHORIZED_IDENTITY_REALM_CONFLICT,
    ]) {
      expect(resolve(code), String(code)).toMatchObject({ action: 'business', notify: 'auto' })
    }
    // 40137 / 42901 / 50301 / 40099 在 mobile OTP/OPAQUE 映射里都有页面级分类。
    expect(resolve(Code.UNAUTHORIZED_IDENTITY_REALM_CONFLICT).action).toBe('business')
    expect(resolve(Code.TOO_MANY_REQUESTS_RATE_LIMITED)).toMatchObject({
      action: 'rateLimited',
      notify: 'auto',
    })
  })

  it('mobile 保留的端差异：40100 business；40102-rotate 保留会话（refreshRace）；40111/42900 走 canonical', () => {
    expect(resolve(Code.UNAUTHORIZED)).toMatchObject({
      class: 'business',
      action: 'business',
      notify: 'auto',
    })
    expect(
      resolve(Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED, { revokeReason: 'rotate' }),
    ).toMatchObject({ class: 'auth-refresh-race', action: 'refreshRace', notify: 'never' })
    // admin 把 40111 / 42900 映射成 not-allowed；mobile 不下发该页，保持 canonical（CAP 求解 / 限流提示）。
    expect(resolve(Code.UNAUTHORIZED_BOT_VERIFY_FAILED)).toMatchObject({
      action: 'cap',
      notify: 'auto',
    })
    expect(resolve(Code.TOO_MANY_REQUESTS)).toMatchObject({
      action: 'rateLimited',
      notify: 'auto',
    })
    // 40112/40113 自愈重签；mobile 组合根传 signRetryExhausted:'business'（耗尽只抛错不清态）。
    expect(resolve(Code.UNAUTHORIZED_INVALID_SIGNATURE)).toMatchObject({ action: 'sign' })
    expect(resolve(Code.UNAUTHORIZED_EXPIRED_SIGNATURE)).toMatchObject({ action: 'sign' })
  })

  it('40122 能力拒绝保留会话；40109 重复认证 / 40121+ 终态语义与 canonical 一致', () => {
    expect(resolve(Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED)).toMatchObject({
      class: 'capability-denied',
      action: 'capability',
      notify: 'never',
    })
    expect(resolve(Code.UNAUTHORIZED_DUPLICATE_AUTH)).toMatchObject({
      action: 'duplicateAuth',
      endReason: 'duplicate-auth',
      revoke: true,
    })
    expect(resolve(Code.UNAUTHORIZED_CLIENT_MISMATCH)).toMatchObject({
      action: 'terminal',
      endReason: 'client-mismatch',
      revoke: true,
    })
    expect(resolve(Code.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED)).toMatchObject({
      action: 'terminal',
      endReason: 'session-absolute-expired',
    })
    expect(resolve(Code.UNAUTHORIZED_RT_REUSE_DETECTED)).toMatchObject({
      action: 'terminal',
      endReason: 'rt-reuse',
    })
  })
})

import {
  AuthRoutes,
  WalnutAdminConstAppResponseCode as Code,
  SecurityRoutes,
  SystemEndpointRoutes,
} from '@walnut/contract'
import { getTerminalAuthErrorMessage } from '@walnut/error-presentation'
import { resolveCodePolicy } from '@walnut/request/code-policy'
import { createEndpointResolver } from '@walnut/request/endpoints'
import { describe, expect, it } from 'vitest'
import { DUPLICATE_AUTH_HEALED_MESSAGE } from '../../interceptors/response/duplicateAuth'
import { resolveAdminError, resolveForbiddenTarget } from '../error-presentation'
import {
  ADMIN_CODE_OVERRIDES,
  ADMIN_ENDPOINTS,
  ADMIN_NOT_ALLOWED_PRESENTATION_CODES,
  ADMIN_PAGE_OWNED_ERROR_PATHS,
} from '../overrides'

describe('admin 兼容覆盖（ADMIN_CODE_OVERRIDES）与旧行为 parity', () => {
  const resolve = (code: number, meta?: Record<string, unknown>) =>
    resolveCodePolicy(code, 'admin-web', ADMIN_CODE_OVERRIDES, meta)

  it('40122 已裁决（D1）：admin 不再 override → canonical 能力拒绝（保留会话、不 revoke、无终态文案）', () => {
    const policy = resolve(Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED)
    expect(policy).toMatchObject({
      class: 'capability-denied',
      action: 'capability',
      reason: 'notAllowed',
      notify: 'never',
      source: 'builtin',
    })
    // 终态/revoke/固定文案字段均不再存在：runtime 不会 endSession、不会端上提示 Session Ended。
    expect(policy.endReason).toBeUndefined()
    expect(policy.revoke).toBeUndefined()
    expect(policy.message).toBeUndefined()
    // 与不带 admin 覆盖的 canonical 解一致
    expect(policy).toEqual(resolveCodePolicy(Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED, 'admin-web'))
    // 旧回滚管线与 @walnut/client 的 auth-error 终态集合已删除（文案迁至 @walnut/error-presentation terminal-copy）
  })

  it('40100 legacy：business（toast + 抛错，不主动清态）; 40112/40113 重放耗尽由 signRetryExhausted=business 保 legacy', () => {
    const legacy40100 = resolve(Code.UNAUTHORIZED)
    expect(legacy40100).toMatchObject({ class: 'business', action: 'business', notify: 'auto' })
    // action 已是 business → runtime 不会读 endReason / revoke；不会清态（旧行为仅 toast + 抛错）。
    expect(legacy40100.code).toBe(40100)
  })

  it('40111 → forbidden(capjsTokenInvalid) + Not Allowed；42900 → forbidden(tooManyRequests) + Not Allowed', () => {
    expect(resolve(Code.UNAUTHORIZED_BOT_VERIFY_FAILED)).toMatchObject({
      class: 'forbidden',
      action: 'forbidden',
      reason: 'capjsTokenInvalid',
      message: 'Not Allowed',
      notify: 'never',
    })
    expect(resolve(Code.TOO_MANY_REQUESTS)).toMatchObject({
      class: 'forbidden',
      action: 'forbidden',
      reason: 'tooManyRequests',
      message: 'Not Allowed',
      notify: 'never',
    })
    // 42901 不在 not-allowed 集合：保持 toast（不 override 成 forbidden）
    expect(resolve(Code.TOO_MANY_REQUESTS_RATE_LIMITED)).toMatchObject({
      action: 'rateLimited',
      notify: 'auto',
    })
    expect(resolve(Code.TOO_MANY_REQUESTS_RATE_LIMITED).message).toBeUndefined()
  })

  it('40113 保留旧 admin 的 re-key（失效签名材料）；40112 canonical 失效不动', () => {
    expect(resolve(Code.UNAUTHORIZED_EXPIRED_SIGNATURE).invalidateSignMaterial).toBe(true)
    expect(resolve(Code.UNAUTHORIZED_INVALID_SIGNATURE).invalidateSignMaterial).toBe(true)
  })

  it('40102：非 rotate → terminal + Refresh Token Expired；rotate 仍是 refresh-race（只补文案、不终态）', () => {
    expect(resolve(Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED)).toMatchObject({
      action: 'terminal',
      endReason: 'refresh-expired',
      revoke: false,
      message: 'Refresh Token Expired',
    })
    expect(
      resolve(Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED, { revokeReason: 'rotate' }),
    ).toMatchObject({
      class: 'auth-refresh-race',
      action: 'refreshRace',
      notify: 'never',
      message: 'Refresh Token Expired',
    })
  })

  it('终态固定文案：40121/40123 → Session Ended；40124 → Refresh Token Reuse Detected；40109 → DUPLICATE_AUTH_HEALED_MESSAGE', () => {
    expect(resolve(Code.UNAUTHORIZED_CLIENT_MISMATCH).message).toBe(
      getTerminalAuthErrorMessage(Code.UNAUTHORIZED_CLIENT_MISMATCH),
    )
    expect(resolve(Code.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED).message).toBe('Session Ended')
    expect(resolve(Code.UNAUTHORIZED_RT_REUSE_DETECTED).message).toBe(
      'Refresh Token Reuse Detected',
    )
    expect(resolve(Code.UNAUTHORIZED_DUPLICATE_AUTH).message).toBe(DUPLICATE_AUTH_HEALED_MESSAGE)
    // 40121 revoke 仍为 true（旧 Signout(true)）；40123/40124 不 revoke
    expect(resolve(Code.UNAUTHORIZED_CLIENT_MISMATCH).revoke).toBe(true)
    expect(resolve(Code.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED).revoke).toBe(false)
    expect(resolve(Code.UNAUTHORIZED_RT_REUSE_DETECTED).revoke).toBe(false)
  })

  it('round12 Sign v3：40125–40129 走 canonical 策略；40127 终态 + Session Key Revoked 文案', () => {
    expect(resolve(Code.UNAUTHORIZED_SESSION_KEY_REQUIRED)).toMatchObject({
      class: 'auth-signature',
      action: 'sessionKey',
      // FALLBACK_NOTIFY_ACTIONS：自愈耗尽时兜底 notify（中间重试不提示）。
      notify: 'auto',
    })
    expect(resolve(Code.UNAUTHORIZED_SESSION_KEY_INVALID)).toMatchObject({
      action: 'resign',
      notify: 'auto',
    })
    expect(resolve(Code.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID)).toMatchObject({
      action: 'business',
      notify: 'auto',
    })
    // 40129 reserved / 不再 emit：无 v2 可回退 → 与 40128 同按 business 报错（不重放）。
    expect(resolve(Code.UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED)).toMatchObject({
      class: 'business',
      action: 'business',
      notify: 'auto',
    })
    expect(resolve(Code.UNAUTHORIZED_SESSION_KEY_REVOKED)).toMatchObject({
      class: 'auth-session-terminal',
      action: 'terminal',
      endReason: 'session-key-revoked',
      revoke: false,
      message: 'Session Key Revoked',
    })
    // V3R-02：40127 rotation_in_progress 是 rotate 的可回滚 / 可重试拒绝，不是终态；
    // admin 专用文案，不套 Session Key Revoked，不清会话（endReason / revoke 不存在）。
    const rotation = resolve(Code.UNAUTHORIZED_SESSION_KEY_REVOKED, {
      reason: 'rotation_in_progress',
    })
    expect(rotation).toMatchObject({
      class: 'business',
      action: 'business',
      notify: 'auto',
      message: 'Rotation In Progress',
    })
    expect(rotation.endReason).toBeUndefined()
    expect(rotation.revoke).toBeUndefined()
    // 其它 reason 仍是终态（fail-closed：缺 reason 也 terminal）。
    for (const meta of [{ reason: 'key_state_revoked' }, undefined]) {
      expect(resolve(Code.UNAUTHORIZED_SESSION_KEY_REVOKED, meta)).toMatchObject({
        action: 'terminal',
        endReason: 'session-key-revoked',
        message: 'Session Key Revoked',
      })
    }
  })

  it('流程信号文案：MFA Required / MFA Verified / User Locked（main.ts / user-auth.ts / UnlockPanel 的字符串兼容面）', () => {
    expect(resolve(Code.UNAUTHORIZED_MFA_REQUIRED).message).toBe('MFA Required')
    expect(resolve(Code.UNAUTHORIZED_MFA_VERIFY_FAILED).message).toBe('MFA Verified')
    expect(resolve(Code.UNAUTHORIZED_ACCOUNT_LOCKED).message).toBe('User Locked')
    // 这些码仍由端口做 UX、不自动 toast
    for (const code of [
      Code.UNAUTHORIZED_MFA_REQUIRED,
      Code.UNAUTHORIZED_MFA_VERIFY_FAILED,
      Code.UNAUTHORIZED_ACCOUNT_LOCKED,
    ]) {
      expect(resolve(code).notify, String(code)).toBe('never')
    }
  })

  it('旧 not-allowed 路由集合（12 码）：9 个仍走 not-allowed（type 来自 resolver）；40606/40607 改设备页；40666 死码 log-only', () => {
    const expected: Record<number, string> = {
      [Code.UNAUTHORIZED_BOT_VERIFY_FAILED]: 'capjsTokenInvalid',
      [Code.NOT_ACCEPTABLE]: 'notAllowed',
      [Code.NOT_ACCEPTABLE_OS_UNSUPPORTED]: 'os',
      [Code.NOT_ACCEPTABLE_BROWSER_UNSUPPORTED]: 'browser',
      [Code.NOT_ACCEPTABLE_IP_BLOCKED]: 'ip',
      [Code.NOT_ACCEPTABLE_USER_AGENT_UNSUPPORTED]: 'userAgent',
      [Code.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED]: 'device',
      [Code.NOT_ACCEPTABLE_BOT_DETECTED]: 'notAllowed',
      [Code.TOO_MANY_REQUESTS]: 'tooManyRequests',
    }
    expect([...ADMIN_NOT_ALLOWED_PRESENTATION_CODES].sort((a, b) => a - b)).toEqual(
      Object.keys(expected)
        .map(Number)
        .sort((a, b) => a - b),
    )
    for (const [code, type] of Object.entries(expected)) {
      const policy = resolve(Number(code))
      // 40605 先走 deviceReset 自愈（成功后重放）；只有自愈失败回落才走 forbidden('device') 路由。
      expect(policy.action, `code ${code}`).toBe(
        Number(code) === Code.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED ? 'deviceReset' : 'forbidden',
      )
      expect(policy.reason, `code ${code}`).toBe(type)
      expect(policy.message, `code ${code}`).toBe('Not Allowed')
      // 表现层 type 必须来自 resolver 的 notAllowedType（不再有手写 map）。
      const target = resolveForbiddenTarget(Number(code), undefined)
      expect(target?.page, `code ${code}`).toBe('not-allowed')
      expect(target?.notAllowedType, `code ${code}`).toBe(type)
    }
    // 40605：reason 仍为 device（自愈失败回落时 onForbidden 用 code 查 map → device）
    expect(resolve(Code.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED).reason).toBe('device')

    // 40606/40607：从旧 not-allowed 改为专用设备页（locked 语义；migration 兼容旧链接）。
    expect(resolve(Code.NOT_ACCEPTABLE_DEVICE_LOCKED)).toMatchObject({
      action: 'forbidden',
      notify: 'auto',
    })
    expect(resolve(Code.NOT_ACCEPTABLE_DEVICE_LOCKED).message).toBeUndefined()
    expect(resolveForbiddenTarget(Code.NOT_ACCEPTABLE_DEVICE_LOCKED)).toMatchObject({
      page: 'device-locked',
    })
    expect(resolveForbiddenTarget(Code.NOT_ACCEPTABLE_DEVICE_BANNED)).toMatchObject({
      page: 'device-blocked',
    })

    // 40666：死码保持 log-only + reserved（不建 UI、不路由、不改写文案）。
    expect(resolve(Code.NOT_ACCEPTABLE_RISK_TOO_HIGH).message).toBeUndefined()
    expect(resolveForbiddenTarget(Code.NOT_ACCEPTABLE_RISK_TOO_HIGH)).toBeNull()
    expect(resolveAdminError(Code.NOT_ACCEPTABLE_RISK_TOO_HIGH)).toMatchObject({
      ui: 'console',
      locked: true,
      evidence: 'drill-only',
    })
    expect(resolveAdminError(Code.NOT_ACCEPTABLE_RISK_TOO_HIGH).tags).toContain('reserved')
  })

  it('不在旧 not-allowed 集合的 forbidden 码保持 toast（无 Not Allowed 覆盖）：40105/40106/40300/40609/40610/40667', () => {
    for (const code of [
      Code.UNAUTHORIZED_NO_PERMISSION,
      Code.UNAUTHORIZED_NO_ROLE_PERMISSION,
      Code.FORBIDDEN,
      Code.NOT_ACCEPTABLE_SUSPICIOUS_REQUEST,
      Code.NOT_ACCEPTABLE_BLACK_LIST_PATH_DETECTED,
      Code.NOT_ACCEPTABLE_RISK_UNAVAILABLE,
    ]) {
      const policy = resolve(code)
      expect(policy.action, String(code)).toBe('forbidden')
      expect(policy.message, String(code)).toBeUndefined()
      expect(policy.notify, String(code)).toBe('auto')
      expect(ADMIN_NOT_ALLOWED_PRESENTATION_CODES, String(code)).not.toContain(code)
      expect(resolveForbiddenTarget(code), String(code)).toBeNull()
    }
  })
})

describe('admin 端点覆盖（ADMIN_ENDPOINTS）', () => {
  const resolver = createEndpointResolver(ADMIN_ENDPOINTS)

  it('refresh / signout：生命周期、静默、不自动 refresh/sign 重放/40109 自愈', () => {
    for (const path of [AuthRoutes.REFRESH, AuthRoutes.SIGNOUT]) {
      expect(resolver('POST', path), path).toMatchObject({
        refresh: 'none',
        signRetry: 'none',
        duplicateAuthHeal: 'none',
        sessionLifecycle: true,
        silent: true,
      })
    }
  })

  it('signout：SignFree 端点上不签名（已先 revoke/清本地 sk1；否则 no-key → ensure → 40127 死锁）', () => {
    // 服务端 `/auth/signout` 是 @WalnutAdminGuardSignFree（@Public + JwtRefreshGuard，身份来自 RT）；
    // `Signout()` 已先 revoke + 清本地 sk1：还 auto 签名 → no-key → ensure → 40127 → terminal →
    // `Signout(false)` 撞 Signout 单飞 → `/auth/signout` 永不发出（J6）。故 sign:none。
    expect(resolver('POST', AuthRoutes.SIGNOUT).sign).toBe('none')
    // refresh 仍走 v3 签名（本次不改 refresh；只收窄 signout 这条 SignFree 端点）。
    expect(resolver('POST', AuthRoutes.REFRESH).sign).toBe('auto')
  })

  it('aes-key：SignFree 不签名（空 aesKey 冷启动不再 fail-closed）；保留可刷新、非静默、不自动 sign 重放', () => {
    expect(resolver('POST', SecurityRoutes.SIGN_AES_KEY)).toMatchObject({
      sign: 'none',
      refresh: 'auto',
      signRetry: 'none',
      duplicateAuthHeal: 'none',
      sessionLifecycle: false,
      silent: false,
    })
  })

  it('signFree 握手/引导族：sign=none（冷启动无 aesKey 不得签名；服务端 SignFree 放行）', () => {
    const signFreePaths = [
      SystemEndpointRoutes.DEVICE_INITIAL,
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_INITIAL,
      SecurityRoutes.SIGN_AES_KEY,
      SecurityRoutes.SIGN_RESET,
      SecurityRoutes.RSA_PUBLIC_KEY,
      SecurityRoutes.CAP_CHALLENGE,
      SecurityRoutes.CAP_REDEEM,
    ]
    for (const path of signFreePaths) {
      expect(resolver('POST', path).sign, path).toBe('none')
    }
    // 登录端点需要 v3-pre 预签名（或 v2）—— 绝不能因为 SignFree 引导族而变成 sign:none。
    for (const path of [
      AuthRoutes.OPAQUE_LOGIN_START,
      AuthRoutes.OPAQUE_LOGIN_FINISH,
      AuthRoutes.OTP_SEND,
      AuthRoutes.OTP_VERIFY,
      AuthRoutes.QR_TICKET,
      AuthRoutes.MFA_STATUS,
    ]) {
      expect(resolver('POST', path).sign, path).toBe('auto')
    }
  })

  it('普通端点不受影响：refresh auto / sign auto / 非静默；CAP raw 仍生效（若走客户端）', () => {
    expect(resolver('GET', '/system/user/me/profile')).toMatchObject({
      refresh: 'auto',
      sign: 'auto',
      duplicateAuthHeal: 'auto',
      silent: false,
    })
    expect(resolver('POST', SecurityRoutes.CAP_CHALLENGE)).toMatchObject({
      response: 'raw',
      auth: 'none',
      sign: 'none',
    })
  })

  it('sign v3 生命周期端点：signRetry=none（防 ensure 递归），40127 非 rotation 仍 terminal；不覆盖普通端点', () => {
    for (const path of [
      AuthRoutes.SESSION_KEY,
      AuthRoutes.SESSION_KEY_CHALLENGE,
      AuthRoutes.SESSION_KEY_REGISTER,
      AuthRoutes.SESSION_KEY_ROTATE,
      AuthRoutes.SESSION_KEY_STATUS,
    ]) {
      expect(resolver('GET', path), path).toMatchObject({
        signRetry: 'none',
        duplicateAuthHeal: 'none',
        endSession: 'auto',
      })
    }
    expect(resolver('GET', '/system/user/me/profile').signRetry).toBe('auto')
  })

  it('qr / device 页面自有错误态：端点 silent（不重复 toast），不影响普通端点', () => {
    for (const path of [
      AuthRoutes.QR_TICKET,
      AuthRoutes.QR_STATUS,
      AuthRoutes.QR_SCAN,
      AuthRoutes.QR_CONFIRM,
      AuthRoutes.QR_CANCEL,
      AuthRoutes.QR_EXCHANGE,
      AuthRoutes.DEVICE_INTENT,
      AuthRoutes.DEVICE_INTENT_CLAIM,
      AuthRoutes.DEVICE_KEY,
      AuthRoutes.DEVICE_KEY_LIST,
    ]) {
      expect(resolver('POST', path).silent, path).toBe(true)
      expect(ADMIN_PAGE_OWNED_ERROR_PATHS, path).toContain(path)
    }
    expect(resolver('GET', '/system/user/me/profile').silent).toBe(false)
  })
})

describe('四端错误码矩阵：admin（Web；Desktop 同产物）的 canonical / override 决策', () => {
  const resolve = (code: number, meta?: Record<string, unknown>) =>
    resolveCodePolicy(code, 'admin-web', ADMIN_CODE_OVERRIDES, meta)

  it('40050–40066 登录意图：canonical login-intent + notify never（二维码 / 设备页内联，不全局 toast）', () => {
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

  it('显式业务类型：参数 / not-found / 5xx / 503 / timeout 都是 business + notify auto（toast 服务端文案）', () => {
    for (const code of [
      Code.BAD_REQUEST,
      Code.BAD_REQUEST_DATA_EXISTS,
      Code.BAD_REQUEST_INVALID_ID,
      Code.BAD_REQUEST_DATA_STALE,
      Code.BAD_REQUEST_DATA_ERROR,
    ]) {
      expect(resolve(code), String(code)).toMatchObject({
        class: 'request-invalid',
        action: 'business',
        notify: 'auto',
      })
    }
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

  it('登录 / 账号业务码仍是 business + toast（页面无自持错误态时由全局提示兜底）', () => {
    for (const code of [
      Code.UNAUTHORIZED_INVALID_CREDENTIALS,
      Code.UNAUTHORIZED_ACCOUNT_BANNED,
      Code.UNAUTHORIZED_OAUTH_FAILED,
      Code.UNAUTHORIZED_SIGNUP_BANNED,
      Code.UNAUTHORIZED_SIGNOUT_FAILED,
      Code.UNAUTHORIZED_IDENTITY_REALM_CONFLICT,
    ]) {
      expect(resolve(code), String(code)).toMatchObject({
        action: 'business',
        notify: 'auto',
      })
    }
  })

  it('admin 保留的端差异仍成立：40100 business、40111/42900 not-allowed、40113 re-key、40102-rotate refreshRace', () => {
    expect(resolve(Code.UNAUTHORIZED)).toMatchObject({
      class: 'business',
      action: 'business',
      notify: 'auto',
    })
    expect(resolve(Code.UNAUTHORIZED_BOT_VERIFY_FAILED)).toMatchObject({
      action: 'forbidden',
      reason: 'capjsTokenInvalid',
      notify: 'never',
    })
    expect(resolve(Code.TOO_MANY_REQUESTS)).toMatchObject({
      action: 'forbidden',
      reason: 'tooManyRequests',
      notify: 'never',
    })
    expect(resolve(Code.UNAUTHORIZED_EXPIRED_SIGNATURE).invalidateSignMaterial).toBe(true)
    expect(
      resolve(Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED, { revokeReason: 'rotate' }),
    ).toMatchObject({ action: 'refreshRace', notify: 'never' })
  })
})

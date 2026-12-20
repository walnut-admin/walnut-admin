import type { CodePolicyOverride } from './types'
import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  classifyHttpStatus,
  DEFAULT_CODE_POLICY,
  errorKindForPolicy,
  isRotateRaceError,
  isSessionKeyRotationInProgressError,
  isSuccessEnvelope,
  resolveCodePolicy,
} from './code-policy'

describe('canonical code policy', () => {
  it.each([
    [Code.SUCCESS, 'success', 'success'],
    [Code.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED, 'auth-refresh', 'refresh'],
    [Code.UNAUTHORIZED_AUTHZ_VERSION_STALE, 'auth-refresh', 'refresh'],
    [Code.UNAUTHORIZED_INVALID_SIGNATURE, 'auth-signature', 'sign'],
    [Code.UNAUTHORIZED_EXPIRED_SIGNATURE, 'auth-signature', 'sign'],
    [Code.UNAUTHORIZED_SESSION_KEY_REQUIRED, 'auth-signature', 'sessionKey'],
    [Code.UNAUTHORIZED_SESSION_KEY_INVALID, 'auth-signature', 'resign'],
    [Code.UNAUTHORIZED_SESSION_KEY_REVOKED, 'auth-session-terminal', 'terminal'],
    [Code.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID, 'business', 'business'],
    [Code.UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED, 'auth-signature', 'signVersionFallback'],
    [Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED, 'auth-session-terminal', 'terminal'],
    [Code.UNAUTHORIZED, 'auth-session-terminal', 'terminal'],
    [Code.UNAUTHORIZED_CLIENT_MISMATCH, 'auth-session-terminal', 'terminal'],
    [Code.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED, 'auth-session-terminal', 'terminal'],
    [Code.UNAUTHORIZED_RT_REUSE_DETECTED, 'auth-session-terminal', 'terminal'],
    [Code.UNAUTHORIZED_DUPLICATE_AUTH, 'auth-duplicate', 'duplicateAuth'],
    [Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED, 'capability-denied', 'capability'],
    [Code.UNAUTHORIZED_BOT_VERIFY_FAILED, 'captcha', 'cap'],
    [Code.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED, 'captcha', 'cap'],
    [Code.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED, 'captcha', 'cap'],
    [Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED, 'step-up', 'stepUp'],
    [Code.UNAUTHORIZED_MFA_REQUIRED, 'mfa-required', 'mfaRequired'],
    [Code.UNAUTHORIZED_MFA_VERIFY_FAILED, 'mfa-verify-failed', 'mfaVerifyFailed'],
    [Code.UNAUTHORIZED_ACCOUNT_LOCKED, 'account-locked', 'accountLocked'],
    [Code.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED, 'device-reset', 'deviceReset'],
    [Code.BAD_REQUEST_DECRYPT_FAILED, 'crypto-stale', 'crypto'],
    [Code.BAD_REQUEST_RSA_PUB_KEY_NOT_FOUND, 'crypto-stale', 'crypto'],
    [Code.NOT_ACCEPTABLE, 'forbidden', 'forbidden'],
    [Code.NOT_ACCEPTABLE_OS_UNSUPPORTED, 'forbidden', 'forbidden'],
    [Code.TOO_MANY_REQUESTS, 'rate-limited', 'rateLimited'],
    [Code.TOO_MANY_REQUESTS_RATE_LIMITED, 'rate-limited', 'rateLimited'],
  ] as const)('%i → %s / %s', (code, cls, action) => {
    const policy = resolveCodePolicy(code, 'admin-web')
    expect(policy.class).toBe(cls)
    expect(policy.action).toBe(action)
    expect(policy.source).toBe('builtin')
  })

  it('40122 canonical 是能力拒绝（不是终态）；40121 才是终态 + revoke', () => {
    const capability = resolveCodePolicy(Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED, 'miniapp')
    expect(capability.action).toBe('capability')
    expect('endReason' in capability).toBe(false)
    expect('revoke' in capability).toBe(false)
    const mismatch = resolveCodePolicy(Code.UNAUTHORIZED_CLIENT_MISMATCH, 'miniapp')
    expect(mismatch).toMatchObject({
      action: 'terminal',
      revoke: true,
      endReason: 'client-mismatch',
    })
  })

  it('终态码的 revoke 口径：40121 revoke、40102/40123/40124/40100 不 revoke', () => {
    expect(resolveCodePolicy(Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED, 'admin-web')).toMatchObject({
      action: 'terminal',
      endReason: 'refresh-expired',
      revoke: false,
    })
    expect(resolveCodePolicy(Code.UNAUTHORIZED_CLIENT_MISMATCH, 'admin-web').revoke).toBe(true)
    expect(
      resolveCodePolicy(Code.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED, 'admin-web'),
    ).toMatchObject({
      revoke: false,
      endReason: 'session-absolute-expired',
    })
    expect(resolveCodePolicy(Code.UNAUTHORIZED_RT_REUSE_DETECTED, 'admin-web')).toMatchObject({
      revoke: false,
      endReason: 'rt-reuse',
    })
    expect(resolveCodePolicy(Code.UNAUTHORIZED, 'admin-web')).toMatchObject({
      action: 'terminal',
      endReason: 'unauthenticated',
      revoke: false,
    })
  })

  it('40112 失效签名材料；40113 canonical 只重放（不失效）', () => {
    expect(
      resolveCodePolicy(Code.UNAUTHORIZED_INVALID_SIGNATURE, 'admin-web').invalidateSignMaterial,
    ).toBe(true)
    expect(
      resolveCodePolicy(Code.UNAUTHORIZED_EXPIRED_SIGNATURE, 'admin-web').invalidateSignMaterial,
    ).toBe(false)
  })

  it('40125–40129 策略：v3 独立动作（不混用 v2 sign）；40127 终态、40128 business；耗尽 notify 口径', () => {
    // 40125：ensure 会话 key 后重签；不失效 v2 签名材料；耗尽按自愈类 auto notify（不走 v2 终态）
    const required = resolveCodePolicy(Code.UNAUTHORIZED_SESSION_KEY_REQUIRED, 'admin-web')
    expect(required).toMatchObject({
      class: 'auth-signature',
      action: 'sessionKey',
      notify: 'auto',
    })
    expect(required.invalidateSignMaterial).toBeUndefined()
    expect(errorKindForPolicy(required)).toBe('session-key')

    // 40126：只重签（resign），不得失效签名材料；语义不是 v2 的 sign（不触发 invalidate / 终态）
    const invalid = resolveCodePolicy(Code.UNAUTHORIZED_SESSION_KEY_INVALID, 'admin-web')
    expect(invalid).toMatchObject({ class: 'auth-signature', action: 'resign', notify: 'auto' })
    expect(invalid.invalidateSignMaterial).toBeUndefined()
    expect(errorKindForPolicy(invalid)).toBe('signature')

    // 40127：终态（不 revoke 服务端会话），清 key + 清会话 → 重登
    expect(resolveCodePolicy(Code.UNAUTHORIZED_SESSION_KEY_REVOKED, 'admin-web')).toMatchObject({
      class: 'auth-session-terminal',
      action: 'terminal',
      endReason: 'session-key-revoked',
      revoke: false,
      notify: 'never',
    })

    // 40128：ensure 内部已重试一次；业务请求层按 business（notify + 抛错），不自动重试 / 不清态
    expect(
      resolveCodePolicy(Code.UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID, 'admin-web'),
    ).toMatchObject({ class: 'business', action: 'business', notify: 'auto' })

    // 40129：仅 auto 客户端经端口查 status 切 v2；耗尽 / force 下 notify + 抛错
    const unsupported = resolveCodePolicy(Code.UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED, 'admin-web')
    expect(unsupported).toMatchObject({
      class: 'auth-signature',
      action: 'signVersionFallback',
      notify: 'auto',
    })
    expect(errorKindForPolicy(unsupported)).toBe('sign-version')

    // v2 的 40112/40113 语义保持不变（回归）
    expect(
      resolveCodePolicy(Code.UNAUTHORIZED_INVALID_SIGNATURE, 'admin-web').invalidateSignMaterial,
    ).toBe(true)
    expect(
      resolveCodePolicy(Code.UNAUTHORIZED_EXPIRED_SIGNATURE, 'admin-web').invalidateSignMaterial,
    ).toBe(false)
  })

  it('v3r-02：40127 rotation_in_progress → business（不清会话 / 不终态）；其它 40127 仍 terminal', () => {
    const rotation = { reason: 'rotation_in_progress' }
    // 无 override：canonical 直接判 business。
    expect(
      resolveCodePolicy(Code.UNAUTHORIZED_SESSION_KEY_REVOKED, 'admin-web', undefined, rotation),
    ).toEqual({
      code: Code.UNAUTHORIZED_SESSION_KEY_REVOKED,
      class: 'business',
      action: 'business',
      notify: 'auto',
      source: 'builtin',
    })

    // 端无条件「40127 → terminal」旧 override 也不能把它改回终态；message 保留（admin 专用文案）。
    const legacyOverride: CodePolicyOverride = {
      code: Code.UNAUTHORIZED_SESSION_KEY_REVOKED,
      class: 'auth-session-terminal',
      action: 'terminal',
      endReason: 'session-key-revoked',
      revoke: false,
      notify: 'never',
      message: 'Session Key Revoked',
    }
    expect(
      resolveCodePolicy(
        Code.UNAUTHORIZED_SESSION_KEY_REVOKED,
        'admin-web',
        [legacyOverride],
        rotation,
      ),
    ).toEqual({
      code: Code.UNAUTHORIZED_SESSION_KEY_REVOKED,
      class: 'business',
      action: 'business',
      notify: 'auto',
      source: 'override',
      message: 'Session Key Revoked',
    })
    // 非 rotation 的 40127 仍按 override / canonical terminal（缺 reason 也算 terminal，fail-closed）。
    for (const meta of [
      { reason: 'key_state_revoked' },
      { reason: 'already_registered' },
      undefined,
    ]) {
      expect(
        resolveCodePolicy(Code.UNAUTHORIZED_SESSION_KEY_REVOKED, 'admin-web', undefined, meta),
      ).toMatchObject({
        class: 'auth-session-terminal',
        action: 'terminal',
        endReason: 'session-key-revoked',
        revoke: false,
      })
    }

    expect(
      isSessionKeyRotationInProgressError({
        code: Code.UNAUTHORIZED_SESSION_KEY_REVOKED,
        meta: rotation,
      }),
    ).toBe(true)
    expect(
      isSessionKeyRotationInProgressError({
        code: Code.UNAUTHORIZED_SESSION_KEY_REVOKED,
        meta: { reason: 'key_state_revoked' },
      }),
    ).toBe(false)
    expect(isSessionKeyRotationInProgressError(null)).toBe(false)
  })

  it('未列出的未来码默认 business：不自动清态 / 刷新 / 重试（新码不会把用户登出）', () => {
    const unknown = resolveCodePolicy(49999, 'admin-web')
    expect(unknown).toMatchObject({ class: 'business', action: 'business', notify: 'auto' })
    expect(DEFAULT_CODE_POLICY[49999]).toBeUndefined()
  })

  it('contract 的每个码都在 DEFAULT_CODE_POLICY 显式登记（exhaustive；禁止落到默认 business 无人管）', () => {
    const contractCodes: number[] = Object.values(Code)
    expect(contractCodes.length).toBe(90)
    const missing = contractCodes.filter((code) => DEFAULT_CODE_POLICY[code] === undefined)
    expect(missing).toEqual([])
    const unknownKeys = Object.keys(DEFAULT_CODE_POLICY)
      .map(Number)
      .filter((code) => !contractCodes.includes(code))
    expect(unknownKeys).toEqual([])
    for (const code of contractCodes) {
      const policy = resolveCodePolicy(code, 'admin-web')
      expect(policy.source, String(code)).toBe('builtin')
      expect(policy.action, String(code)).toBeTruthy()
    }
  })

  it('细分类型：请求参数 / 登录意图 / not-found / 5xx / 503 / timeout 明确成 class + kind', () => {
    expect(resolveCodePolicy(Code.BAD_REQUEST_DATA_STALE, 'admin-web')).toMatchObject({
      class: 'request-invalid',
      action: 'business',
      notify: 'auto',
    })
    expect(errorKindForPolicy(resolveCodePolicy(Code.BAD_REQUEST_DATA_STALE, 'admin-web'))).toBe(
      'request-invalid',
    )
    expect(resolveCodePolicy(Code.NOT_FOUND_DATA_NOT_FOUND, 'admin-web')).toMatchObject({
      class: 'not-found',
      action: 'business',
    })
    expect(errorKindForPolicy(resolveCodePolicy(Code.NOT_FOUND_DATA_NOT_FOUND, 'admin-web'))).toBe(
      'not-found',
    )
    expect(resolveCodePolicy(Code.INTERNAL_SERVER_ERROR_DATABASE, 'admin-web')).toMatchObject({
      class: 'server-error',
      action: 'business',
    })
    expect(
      errorKindForPolicy(resolveCodePolicy(Code.INTERNAL_SERVER_ERROR_DATABASE, 'admin-web')),
    ).toBe('server-error')
    expect(resolveCodePolicy(Code.SERVICE_UNAVAILABLE_ENDPOINT_DOWN, 'admin-web')).toMatchObject({
      class: 'service-unavailable',
      action: 'business',
    })
    expect(
      errorKindForPolicy(resolveCodePolicy(Code.SERVICE_UNAVAILABLE_ENDPOINT_DOWN, 'admin-web')),
    ).toBe('service-unavailable')
    expect(resolveCodePolicy(Code.GATEWAY_TIMEOUT, 'admin-web')).toMatchObject({
      class: 'timeout',
      action: 'business',
    })
    expect(errorKindForPolicy(resolveCodePolicy(Code.GATEWAY_TIMEOUT, 'admin-web'))).toBe('timeout')
  })

  it('40050–40066 登录意图码全部 login-intent + notify never（由登录页 / 扫码页内联承接）', () => {
    const codes = [
      40050, 40051, 40052, 40053, 40054, 40055, 40056, 40057, 40060, 40061, 40062, 40063, 40064,
      40065, 40066,
    ]
    for (const code of codes) {
      const policy = resolveCodePolicy(code, 'admin-web')
      expect(policy, String(code)).toMatchObject({
        class: 'login-intent',
        action: 'business',
        notify: 'never',
      })
      expect(errorKindForPolicy(policy)).toBe('login-intent')
    }
    // 其它业务码仍保留默认自动提示
    expect(resolveCodePolicy(Code.BAD_REQUEST, 'admin-web').notify).toBe('auto')
    expect(resolveCodePolicy(Code.INTERNAL_SERVER_ERROR, 'admin-web').notify).toBe('auto')
  })

  it('自愈类码的兜底会 notify（预算耗尽 / 无端口时不是静默失败）', () => {
    for (const code of [
      Code.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
      Code.UNAUTHORIZED_INVALID_SIGNATURE,
      Code.BAD_REQUEST_DECRYPT_FAILED,
      Code.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED,
      Code.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
      Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
      Code.UNAUTHORIZED_DUPLICATE_AUTH,
      Code.UNAUTHORIZED_NO_PERMISSION,
    ]) {
      expect(resolveCodePolicy(code, 'admin-web').notify, String(code)).toBe('auto')
    }
    // 由端口做 UX 的码永不自动 toast
    for (const code of [
      Code.UNAUTHORIZED_MFA_REQUIRED,
      Code.UNAUTHORIZED_MFA_VERIFY_FAILED,
      Code.UNAUTHORIZED_ACCOUNT_LOCKED,
      Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    ]) {
      expect(resolveCodePolicy(code, 'admin-web').notify, String(code)).toBe('never')
    }
  })
})

describe('40102 + revokeReason=rotate（多标签宽限期）', () => {
  const rotateMeta = { revokeReason: 'rotate' }

  it('canonical：40102-rotate 是 refresh-race（不终态、不 revoke、不 notify）', () => {
    const policy = resolveCodePolicy(
      Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
      'admin-web',
      undefined,
      rotateMeta,
    )
    expect(policy).toMatchObject({
      class: 'auth-refresh-race',
      action: 'refreshRace',
      notify: 'never',
    })
    expect(policy.endReason).toBeUndefined()
    expect(policy.revoke).toBeUndefined()
  })

  it('非 rotate 的 40102 仍是终态 refresh-expired（不 revoke）', () => {
    const policy = resolveCodePolicy(
      Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
      'admin-web',
      undefined,
      { revokeReason: 'other' },
    )
    expect(policy).toMatchObject({
      action: 'terminal',
      endReason: 'refresh-expired',
      revoke: false,
    })
  })

  it('admin 只补文案（Refresh Token Expired）不会把 rotate 改回终态', () => {
    const adminLike: readonly CodePolicyOverride[] = [
      { code: Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED, message: 'Refresh Token Expired' },
    ]
    const rotate = resolveCodePolicy(
      Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
      'admin-web',
      adminLike,
      rotateMeta,
    )
    expect(rotate.action).toBe('refreshRace')
    expect(rotate.message).toBe('Refresh Token Expired')

    const expired = resolveCodePolicy(
      Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
      'admin-web',
      adminLike,
    )
    expect(expired.action).toBe('terminal')
    expect(expired.message).toBe('Refresh Token Expired')
  })
})

describe('admin 兼容覆盖（不污染 canonical）', () => {
  const adminLike: readonly CodePolicyOverride[] = [
    { code: Code.UNAUTHORIZED, class: 'business', action: 'business', notify: 'auto' },
    {
      code: Code.UNAUTHORIZED_BOT_VERIFY_FAILED,
      class: 'forbidden',
      action: 'forbidden',
      reason: 'capjsTokenInvalid',
      notify: 'never',
    },
    { code: Code.UNAUTHORIZED_EXPIRED_SIGNATURE, invalidateSignMaterial: true },
    { code: Code.UNAUTHORIZED_MFA_REQUIRED, message: 'MFA Required' },
    { code: Code.UNAUTHORIZED_MFA_VERIFY_FAILED, message: 'MFA Verified' },
    { code: Code.UNAUTHORIZED_ACCOUNT_LOCKED, message: 'User Locked' },
    { code: Code.UNAUTHORIZED_CLIENT_MISMATCH, message: 'Session Ended' },
    { code: Code.UNAUTHORIZED_RT_REUSE_DETECTED, message: 'Refresh Token Reuse Detected' },
    { code: Code.NOT_ACCEPTABLE, message: 'Not Allowed' },
  ]

  it('40122 已裁决：admin 现行覆盖不再含 40122 → canonical capability；显式 override 机制本身仍可用', () => {
    const admin = resolveCodePolicy(Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED, 'admin-web', adminLike)
    expect(admin).toMatchObject({
      class: 'capability-denied',
      action: 'capability',
      reason: 'notAllowed',
      source: 'builtin',
    })
    expect(admin.endReason).toBeUndefined()
    expect(admin.revoke).toBeUndefined()
    expect(admin.message).toBeUndefined()
    expect(resolveCodePolicy(Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED, 'admin-web')).toEqual(admin)

    // 覆盖机制仍可显式把码改为终态（仅证明 override 能力仍在；admin 已不再这样配置）。
    const legacyOnly: readonly CodePolicyOverride[] = [
      {
        code: Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
        class: 'auth-session-terminal',
        action: 'terminal',
        endReason: 'client-not-allowed',
        revoke: true,
        notify: 'never',
        message: 'Session Ended',
      },
    ]
    expect(
      resolveCodePolicy(Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED, 'admin-web', legacyOnly),
    ).toMatchObject({
      action: 'terminal',
      revoke: true,
      message: 'Session Ended',
      source: 'override',
    })
  })

  it('40111 → forbidden(capjsTokenInvalid)；40100 → business；40113 → re-key；文案保留', () => {
    expect(
      resolveCodePolicy(Code.UNAUTHORIZED_BOT_VERIFY_FAILED, 'admin-web', adminLike),
    ).toMatchObject({
      action: 'forbidden',
      reason: 'capjsTokenInvalid',
    })
    expect(resolveCodePolicy(Code.UNAUTHORIZED, 'admin-web', adminLike).action).toBe('business')
    expect(
      resolveCodePolicy(Code.UNAUTHORIZED_EXPIRED_SIGNATURE, 'admin-web', adminLike)
        .invalidateSignMaterial,
    ).toBe(true)
    expect(resolveCodePolicy(Code.UNAUTHORIZED_MFA_REQUIRED, 'admin-web', adminLike).message).toBe(
      'MFA Required',
    )
    expect(
      resolveCodePolicy(Code.UNAUTHORIZED_MFA_VERIFY_FAILED, 'admin-web', adminLike).message,
    ).toBe('MFA Verified')
    expect(
      resolveCodePolicy(Code.UNAUTHORIZED_ACCOUNT_LOCKED, 'admin-web', adminLike).message,
    ).toBe('User Locked')
    expect(
      resolveCodePolicy(Code.UNAUTHORIZED_RT_REUSE_DETECTED, 'admin-web', adminLike).message,
    ).toBe('Refresh Token Reuse Detected')
    // 40600 的 action 仍是 canonical forbidden，只补了文案
    expect(resolveCodePolicy(Code.NOT_ACCEPTABLE, 'admin-web', adminLike)).toMatchObject({
      action: 'forbidden',
      reason: 'notAllowed',
      message: 'Not Allowed',
    })
  })

  it('多条 override 按顺序累积：先改 action，再补 message', () => {
    const overrides: readonly CodePolicyOverride[] = [
      {
        code: Code.TOO_MANY_REQUESTS,
        class: 'forbidden',
        action: 'forbidden',
        reason: 'tooManyRequests',
        notify: 'never',
      },
      { code: Code.TOO_MANY_REQUESTS, message: 'Not Allowed' },
    ]
    const policy = resolveCodePolicy(Code.TOO_MANY_REQUESTS, 'admin-web', overrides)
    expect(policy).toMatchObject({
      action: 'forbidden',
      reason: 'tooManyRequests',
      message: 'Not Allowed',
      notify: 'never',
    })
  })

  it('when 谓词可按 meta 精确命中', () => {
    const overrides: readonly CodePolicyOverride[] = [
      {
        code: Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
        when: ({ meta }) => meta?.revokeReason === 'rotate',
        message: 'rotate-only',
      },
    ]
    expect(
      resolveCodePolicy(Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED, 'admin-web', overrides, {
        revokeReason: 'rotate',
      }).message,
    ).toBe('rotate-only')
    expect(
      resolveCodePolicy(Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED, 'admin-web', overrides, {}).message,
    ).toBeUndefined()
  })
})

describe('classifyHttpStatus（无信封 / 非 2xx raw）', () => {
  it('401 → 终态（revoke 与旧 admin catch.ts Signout() 对齐）', () => {
    expect(classifyHttpStatus(401)).toMatchObject({
      action: 'terminal',
      endReason: 'unauthenticated',
      revoke: true,
      source: 'http-status',
    })
  })
  it('403 → forbidden；429 → rate-limited；5xx → http/business；其它 4xx → business', () => {
    expect(classifyHttpStatus(403)).toMatchObject({ action: 'forbidden', reason: 'forbidden' })
    expect(classifyHttpStatus(429)).toMatchObject({ action: 'rateLimited', reason: 'rateLimited' })
    expect(classifyHttpStatus(502)).toMatchObject({ class: 'http', action: 'business' })
    expect(classifyHttpStatus(404)).toMatchObject({ class: 'http', action: 'business' })
  })
})

describe('isSuccessEnvelope（cache / throttle 与响应策略共享判据）', () => {
  it('认对象 / JSON 字符串；坏 JSON / 非 20000 / 空值 → false', () => {
    expect(isSuccessEnvelope({ code: 20000, data: 1 })).toBe(true)
    expect(isSuccessEnvelope(JSON.stringify({ code: 20000, data: 1 }))).toBe(true)
    expect(isSuccessEnvelope(JSON.stringify({ code: 40101, msg: 'x' }))).toBe(false)
    expect(isSuccessEnvelope({ code: 20000.1 })).toBe(false)
    expect(isSuccessEnvelope('{bad json')).toBe(false)
    expect(isSuccessEnvelope(null)).toBe(false)
    expect(isSuccessEnvelope(undefined)).toBe(false)
    expect(isSuccessEnvelope('<html>502</html>')).toBe(false)
  })
})

describe('isRotateRaceError（从 auth-sdk 迁出的唯一判定）', () => {
  it('仅 40102 + meta.revokeReason=rotate 为 true', () => {
    expect(
      isRotateRaceError({
        code: Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED,
        meta: { revokeReason: 'rotate' },
      }),
    ).toBe(true)
    expect(isRotateRaceError({ code: Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED })).toBe(false)
    expect(isRotateRaceError({ code: Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED, meta: {} })).toBe(
      false,
    )
    expect(isRotateRaceError({ code: Code.UNAUTHORIZED_CLIENT_MISMATCH })).toBe(false)
    expect(isRotateRaceError(null)).toBe(false)
    expect(isRotateRaceError('40102')).toBe(false)
  })
})

describe('errorKindForPolicy', () => {
  it('动作 → kind（流程判断不依赖 message 字符串）', () => {
    expect(errorKindForPolicy(resolveCodePolicy(Code.UNAUTHORIZED_MFA_REQUIRED, 'admin-web'))).toBe(
      'mfa-required',
    )
    expect(
      errorKindForPolicy(resolveCodePolicy(Code.UNAUTHORIZED_ACCOUNT_LOCKED, 'admin-web')),
    ).toBe('account-locked')
    expect(
      errorKindForPolicy(resolveCodePolicy(Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED, 'admin-web')),
    ).toBe('capability')
    expect(
      errorKindForPolicy(resolveCodePolicy(Code.UNAUTHORIZED_DUPLICATE_AUTH, 'admin-web')),
    ).toBe('duplicate-auth')
    expect(
      errorKindForPolicy(
        resolveCodePolicy(Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED, 'admin-web', undefined, {
          revokeReason: 'rotate',
        }),
      ),
    ).toBe('refresh-race')
    expect(errorKindForPolicy(resolveCodePolicy(49999, 'admin-web'))).toBe('business')
  })
})

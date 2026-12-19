import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'
import type { MobileAuthCapabilities } from '@/api/capabilities'
import { RoleMode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { MobileOpaqueError } from '@/api/opaque'
import { FetchHttpError } from '@/http/fetch-client'
import {
  canSelectLoginMethod,
  canSubmitPasswordLogin,
  createMfaStatusCheckingState,
  describeMobileOpaqueError,
  describeOpaqueLoginError,
  MFA_SESSION_ENDED_MESSAGE,
  MFA_SETUP_REQUIRED_MESSAGE,
  MFA_STATUS_FAILED_MESSAGE,
  MFA_TOTP_PROMPT_MESSAGE,
  MFA_TOTP_UNAVAILABLE_MESSAGE,
  resolveLoginMethodAvailability,
  resolveMfaStatusTransition,
  resolveMfaVerifyTransition,
  resolvePostLoginMfaDecision,
} from './login-flow'

function capabilitiesWithOpaque(enabled: boolean): MobileAuthCapabilities {
  return {
    carrier: {
      clientType: 'mobile-app',
      refreshToken: 'body',
      capSolver: 'cap-js',
      sign: 'session',
      mfaFactorUi: true,
      qrConfirmUi: true,
      opaqueClient: true,
    },
    channels: {
      otp: {
        sms: { enabled: true, sendEnabled: true, configured: true },
        email: { enabled: true, sendEnabled: true, configured: true },
      },
      opaque: { enabled },
      qr: { enabled: true },
      oauth: {
        enabled: false,
        providers: { google: false, github: false, gitee: false },
      },
      wechat: { enabled: false, legacy: true },
    },
    registration: { allowed: false, targetRealm: null, allowedRealms: ['app'] },
  }
}

describe('login-flow：密码 tab 能力驱动显隐', () => {
  it('capabilities.opaque.enabled 才开放密码登录；探测失败（null）隐藏', () => {
    expect(resolveLoginMethodAvailability(capabilitiesWithOpaque(true))).toEqual({
      otp: true,
      password: true,
    })
    expect(resolveLoginMethodAvailability(capabilitiesWithOpaque(false)).password).toBe(false)
    expect(resolveLoginMethodAvailability(null).password).toBe(false)
    expect(resolveLoginMethodAvailability(undefined).password).toBe(false)
  })

  it('选择密码方式受能力门禁；otp 始终可选', () => {
    expect(canSelectLoginMethod('otp', null)).toBe(true)
    expect(canSelectLoginMethod('password', null)).toBe(false)
    expect(canSelectLoginMethod('password', capabilitiesWithOpaque(false))).toBe(false)
    expect(canSelectLoginMethod('password', capabilitiesWithOpaque(true))).toBe(true)
  })
})

describe('login-flow：密码登录提交条件', () => {
  const base = {
    deviceReady: true,
    submitting: false,
    identifier: 'admin',
    password: 'password-1',
  }

  it('设备就绪且标识 / 口令非空才可提交', () => {
    expect(canSubmitPasswordLogin(base)).toBe(true)
    expect(canSubmitPasswordLogin({ ...base, deviceReady: false })).toBe(false)
    expect(canSubmitPasswordLogin({ ...base, submitting: true })).toBe(false)
    expect(canSubmitPasswordLogin({ ...base, identifier: '  ' })).toBe(false)
    expect(canSubmitPasswordLogin({ ...base, password: '  ' })).toBe(false)
  })
})

describe('login-flow：错误文案', () => {
  it('按错误码映射可读文案，未知错误透出 message', () => {
    expect(describeMobileOpaqueError(new MobileOpaqueError('INVALID_CREDENTIALS', 'x'))).toBe(
      '账号或密码错误',
    )
    expect(describeMobileOpaqueError(new MobileOpaqueError('SERVER_KEY_MISMATCH', 'x'))).toBe(
      '登录服务安全校验失败，请稍后重试',
    )
    expect(describeMobileOpaqueError(new MobileOpaqueError('UNKNOWN', 'boom'))).toBe('boom')
    expect(describeOpaqueLoginError(new Error('unexpected'))).toBe('unexpected')
  })
})

describe('login-flow：MFA 登录后分流（按 AT payload，不按 realm 硬编码）', () => {
  const basePayload: IWalnutAdminAccessTokenPayload = {
    userName: 'alice',
    userId: 'u1',
    roleIds: ['r1'],
    roleNames: ['app-user'],
    currentRole: 'r1',
    roleMode: RoleMode.SWITCH,
    currentRoleName: 'app-user',
    realm: 'app',
    mfaSetup: false,
    mfaVerified: false,
  }

  it('已绑定未验证 → verify（admin / app 同规则）', () => {
    for (const realm of ['admin', 'app'] as const) {
      expect(
        resolvePostLoginMfaDecision({
          ...basePayload,
          realm,
          mfaSetup: true,
          mfaVerified: false,
        }),
      ).toBe('verify')
    }
  })

  it('策略要求但未绑定 → setup-required；未要求 / 已验证 / 无 payload → home', () => {
    expect(
      resolvePostLoginMfaDecision({
        ...basePayload,
        mfaSetup: false,
        mfaSetupRequired: true,
      }),
    ).toBe('setup-required')
    expect(MFA_SETUP_REQUIRED_MESSAGE).toContain('MFA 绑定')
    expect(
      resolvePostLoginMfaDecision({
        ...basePayload,
        mfaSetup: false,
        mfaSetupRequired: false,
      }),
    ).toBe('home')
    expect(resolvePostLoginMfaDecision({ ...basePayload, mfaSetup: true, mfaVerified: true })).toBe(
      'home',
    )
    expect(resolvePostLoginMfaDecision(null)).toBe('home')
    expect(resolvePostLoginMfaDecision(undefined)).toBe('home')
  })
})

describe('login-flow：mfa/status 分流（F3 fail-closed）', () => {
  it('探测中：不展示验证码、不给错误提示（checking）', () => {
    expect(createMfaStatusCheckingState()).toEqual({
      phase: 'checking',
      canVerify: false,
      error: '',
      info: '',
    })
  })

  it('status 成功且有 TOTP：进入 ready，允许输入动态码', () => {
    expect(resolveMfaStatusTransition({ ok: true, hasTotp: true })).toEqual({
      phase: 'ready',
      canVerify: true,
      error: '',
      info: MFA_TOTP_PROMPT_MESSAGE,
    })
  })

  it('status 成功但没有可用 TOTP：failed 且不可验证（不得据此进首页）', () => {
    const transition = resolveMfaStatusTransition({ ok: true, hasTotp: false })
    expect(transition.phase).toBe('failed')
    expect(transition.canVerify).toBe(false)
    expect(transition.error).toBe(MFA_TOTP_UNAVAILABLE_MESSAGE)
    expect(transition.info).toBe('')
  })

  it('status 请求失败（网络/CORS）：failed 可重试提示 + 保留可读原因，绝不返回首页态', () => {
    const transition = resolveMfaStatusTransition({
      ok: false,
      error: new Error('Failed to fetch'),
    })
    expect(transition.phase).toBe('failed')
    expect(transition.canVerify).toBe(false)
    expect(transition.error).toContain(MFA_STATUS_FAILED_MESSAGE)
    expect(transition.error).toContain('Failed to fetch')
    // 没有任何「去首页」字段：调用方只能停在 MFA 错误态
    expect(transition).not.toHaveProperty('navigateTo')
  })

  it('status 请求失败但无 Error.message：仍给出稳定兜底文案', () => {
    const transition = resolveMfaStatusTransition({ ok: false, error: 'boom' })
    expect(transition.phase).toBe('failed')
    expect(transition.error).toBe(MFA_STATUS_FAILED_MESSAGE)
  })
})

describe('login-flow：MFA verify 状态迁移（成功 / 失败 / 40102 退回登录）', () => {
  it('验证成功：清输入并导航首页', () => {
    expect(resolveMfaVerifyTransition({ ok: true })).toEqual({
      step: 'mfa',
      navigateTo: 'home',
      error: '',
      info: '',
      clearCode: true,
    })
  })

  it('非终态失败（40115 / 40122）留在 MFA 步骤可重试', () => {
    for (const error of [
      new FetchHttpError(40115, '验证码错误或已失效'),
      new FetchHttpError(40122, 'client not allowed'),
    ]) {
      const transition = resolveMfaVerifyTransition({
        ok: false,
        error,
        sessionPresent: true,
      })
      expect(transition.step).toBe('mfa')
      expect(transition.navigateTo).toBeNull()
      expect(transition.error).toBe(error.message)
      expect(transition.clearCode).toBe(false)
    }
  })

  it('40102（会话已清）：退回登录步骤并给明确错误，清理输入不导航', () => {
    const transition = resolveMfaVerifyTransition({
      ok: false,
      error: new FetchHttpError(40102, 'refresh token expired'),
      sessionPresent: false,
    })
    expect(transition).toEqual({
      step: 'login',
      navigateTo: null,
      error: MFA_SESSION_ENDED_MESSAGE,
      info: '',
      clearCode: true,
    })
    expect(MFA_SESSION_ENDED_MESSAGE).toContain('重新登录')
  })

  it('终态业务码即使 sessionPresent 未传入也退回登录步骤', () => {
    for (const code of [40102, 40109, 40121, 40123, 40124]) {
      expect(
        resolveMfaVerifyTransition({
          ok: false,
          error: new FetchHttpError(code, 'session ended'),
        }).step,
      ).toBe('login')
    }
  })

  it('本地会话已清（sessionPresent=false）时任何失败都退回登录', () => {
    const transition = resolveMfaVerifyTransition({
      ok: false,
      error: new Error('storage lost'),
      sessionPresent: false,
    })
    expect(transition.step).toBe('login')
    expect(transition.error).toBe(MFA_SESSION_ENDED_MESSAGE)
  })

  it('未知错误统一给可读兜底文案', () => {
    expect(resolveMfaVerifyTransition({ ok: false, error: 'boom', sessionPresent: true })).toEqual({
      step: 'mfa',
      navigateTo: null,
      error: '第二因子验证失败，请重试',
      info: '',
      clearCode: false,
    })
  })
})

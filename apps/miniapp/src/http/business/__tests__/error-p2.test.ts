import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { resolveCodePolicy } from '@walnut/request/code-policy'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearAuthSession,
  getAccessToken,
  getRefreshToken,
  setAuthSession,
  setRefreshToken,
} from '@/api/auth-token'
import { axiosInstance, miniappAxiosConfig } from '@/http/axios-client'
import { MiniAppHttpError } from '@/http/http-client'
import {
  getMiniAppAccountLockedMessage,
  MINIAPP_ACCOUNT_LOCKED_FALLBACK,
  MINIAPP_ACCOUNT_LOCKED_ROUTE,
  pickMiniAppAccountLockedMessage,
  resetMiniAppAccountLockedForTests,
  showMiniAppAccountLocked,
} from '../account-lock'
import { MINIAPP_CODE_OVERRIDES } from '../overrides'
import {
  MINIAPP_STEP_UP_ROUTE,
  readMiniAppStepUpState,
  resetMiniAppStepUpForTests,
  resolveMiniAppStepUp,
} from '../step-up'

type ResponseInterceptor = NonNullable<
  (typeof miniappAxiosConfig.transformers)['responseInterceptors']
>

function throughInterceptor(status: number, data: unknown, config?: Record<string, unknown>) {
  const interceptor = miniappAxiosConfig.transformers.responseInterceptors
  if (!interceptor) throw new Error('response interceptor not configured')
  return interceptor({
    status,
    data,
    config,
  } as unknown as Parameters<ResponseInterceptor>[0]) as Promise<unknown>
}

function envelope(code: number, msg = `code ${code}`, extra: Record<string, unknown> = {}) {
  return JSON.stringify({ code, msg, data: null, ...extra })
}

function seedSession(accessToken = 'current-token') {
  setAuthSession({ accessToken, sessionKey: '', userName: 'me' })
  setRefreshToken('current-jti')
}

const CONFIG = { url: '/system/user/me', headers: { Authorization: 'Bearer current-token' } }

const STEP_UP_META = {
  challengeId: 'ch_step_up_1',
  needsVerification: true,
  level: 'account_critical',
  operationType: 'identity_manage',
  availableMethods: ['mfa'],
  preferredMethod: 'mfa',
}

describe('错误码收尾（miniapp）：40118 锁定页 / 40119 step-up / 40100 三端对齐', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    clearAuthSession()
    resetMiniAppAccountLockedForTests()
    resetMiniAppStepUpForTests()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    clearAuthSession()
    resetMiniAppAccountLockedForTests()
    resetMiniAppStepUpForTests()
    vi.unstubAllGlobals()
  })

  it('40118：reLaunch 锁定页；错误以 account-locked 抛出（不静默成功、不清态、不重试）', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    const error = await throughInterceptor(
      401,
      envelope(Code.UNAUTHORIZED_ACCOUNT_LOCKED, '账号已被锁定'),
      CONFIG,
    ).catch((reason: unknown) => reason)

    expect(error).toBeInstanceOf(MiniAppHttpError)
    expect(error).toMatchObject({
      code: Code.UNAUTHORIZED_ACCOUNT_LOCKED,
      kind: 'account-locked',
      message: '账号已被锁定',
    })
    expect(reLaunch).toHaveBeenCalledTimes(1)
    expect(reLaunch).toHaveBeenCalledWith({ url: MINIAPP_ACCOUNT_LOCKED_ROUTE })
    // 40118 不清会话：锁定页的主操作才显式清态回登录；请求层不自动重试。
    expect(getAccessToken()).toBe('current-token')
    expect(getRefreshToken()).toBe('current-jti')
    expect(getMiniAppAccountLockedMessage()).toBe('账号已被锁定')
  })

  it('40118 并发 / 短时间重复：只 reLaunch 一次（不循环跳转）', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    const errors = await Promise.all(
      [
        throughInterceptor(401, envelope(40118, '账号已被锁定'), CONFIG),
        throughInterceptor(401, envelope(40118, '账号已被锁定'), CONFIG),
      ].map((pending) => pending.catch((reason: unknown) => reason)),
    )

    for (const error of errors) {
      expect(error).toMatchObject({ code: 40118, kind: 'account-locked' })
    }
    expect(reLaunch).toHaveBeenCalledTimes(1)
  })

  it('40118 锁定页文案：服务端 en_US msg（Account Locked）回落 resolver 中文兜底；错误仍保留服务端原文', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    const error = await throughInterceptor(
      401,
      envelope(Code.UNAUTHORIZED_ACCOUNT_LOCKED, 'Account Locked'),
      CONFIG,
    ).catch((reason: unknown) => reason)

    // 抛给调用方的错误仍原样携带服务端 msg（不改写 / 不吞）；只有锁定页展示文案按页面语言收口
    expect(error).toMatchObject({
      code: Code.UNAUTHORIZED_ACCOUNT_LOCKED,
      kind: 'account-locked',
      message: 'Account Locked',
    })
    expect(reLaunch).toHaveBeenCalledWith({ url: MINIAPP_ACCOUNT_LOCKED_ROUTE })
    expect(getMiniAppAccountLockedMessage()).toBe(MINIAPP_ACCOUNT_LOCKED_FALLBACK)
    expect(getMiniAppAccountLockedMessage()).toContain('账号已被锁定')
    expect(getMiniAppAccountLockedMessage()).not.toContain('Account Locked')
  })

  it('锁定页主文案判据：按是否含中文采纳服务端 msg（不是只认英文常量）', () => {
    // 中文已本地化 → 跟随服务端文案
    expect(pickMiniAppAccountLockedMessage('账号已被锁定')).toBe('账号已被锁定')
    expect(pickMiniAppAccountLockedMessage('  账号已被锁定，请 5 分钟后重试  ')).toBe(
      '账号已被锁定，请 5 分钟后重试',
    )
    // 空 / 英文 / 其它语言 → resolver 中文兜底（不只拦 Account Locked 某个英文常量）
    for (const message of [
      undefined,
      '',
      '   ',
      'Account Locked',
      'アカウントがロックされています',
    ]) {
      expect(pickMiniAppAccountLockedMessage(message), String(message)).toBe(
        MINIAPP_ACCOUNT_LOCKED_FALLBACK,
      )
    }
  })

  it('锁定页：showMiniAppAccountLocked 记录服务端文案；缺省 / 非中文用固定兜底文案', () => {
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    showMiniAppAccountLocked({ msg: '账号已被锁定' })
    expect(getMiniAppAccountLockedMessage()).toBe('账号已被锁定')
    expect(reLaunch).toHaveBeenCalledWith({ url: MINIAPP_ACCOUNT_LOCKED_ROUTE })

    resetMiniAppAccountLockedForTests()
    showMiniAppAccountLocked()
    expect(getMiniAppAccountLockedMessage()).toContain('账号已被锁定')

    resetMiniAppAccountLockedForTests()
    showMiniAppAccountLocked({ msg: 'Account Locked' })
    expect(getMiniAppAccountLockedMessage()).toBe(MINIAPP_ACCOUNT_LOCKED_FALLBACK)
  })

  it('40119：打开 step-up 指引页 → 用户确认后重放原请求 1 次（attempts.stepUp=1）', async () => {
    seedSession()
    const navigateTo = vi.fn()
    vi.stubGlobal('wx', { navigateTo })
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue('replayed')

    const pending = throughInterceptor(
      401,
      envelope(Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED, '敏感操作需要确认', {
        meta: STEP_UP_META,
      }),
      CONFIG,
    )

    await vi.waitFor(() => {
      expect(navigateTo).toHaveBeenCalledWith({ url: MINIAPP_STEP_UP_ROUTE })
    })
    const state = readMiniAppStepUpState()
    expect(state?.challenge).toEqual({
      challengeId: 'ch_step_up_1',
      needsVerification: true,
      level: 'account_critical',
      operationType: 'identity_manage',
      availableMethods: ['mfa'],
      preferredMethod: 'mfa',
    })

    // Round7：验证成功返回一次性 ticket（StepUpPort 的 `{ ticket, expiresAt }`）→ runtime
    // 把它挂到重放 state（prepare 阶段写 `X-Sign-Ticket`，在签名之前）。
    resolveMiniAppStepUp(state!.id, { ticket: 'st_miniapp_ticket', expiresAt: 1 })
    await expect(pending).resolves.toBe('replayed')

    expect(requestSpy).toHaveBeenCalledTimes(1)
    const replayConfig = requestSpy.mock.calls[0]?.[0] as {
      url?: string
      _walnut?: { state?: { attempts?: { stepUp?: number }; sensitiveTicket?: string } }
    }
    expect(replayConfig.url).toBe('/system/user/me')
    expect(replayConfig._walnut?.state?.attempts?.stepUp).toBe(1)
    expect(replayConfig._walnut?.state?.sensitiveTicket).toBe('st_miniapp_ticket')
  })

  it('40119：用户取消 → 不重放、错误仍抛出；描述符非法 → 不弹页也不重放', async () => {
    seedSession()
    const navigateTo = vi.fn()
    vi.stubGlobal('wx', { navigateTo })
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue('should-not-replay')

    const pending = throughInterceptor(
      401,
      envelope(40119, '敏感操作需要确认', { meta: STEP_UP_META }),
      CONFIG,
    )
    await vi.waitFor(() => expect(navigateTo).toHaveBeenCalledTimes(1))
    resolveMiniAppStepUp(readMiniAppStepUpState()!.id, false)
    await expect(pending).rejects.toMatchObject({
      code: 40119,
      kind: 'step-up',
      message: '敏感操作需要确认',
    })
    expect(requestSpy).not.toHaveBeenCalled()

    // meta 缺 level/operationType：不打开无法完成的页面，直接落回错误。
    const invalid = await throughInterceptor(
      401,
      envelope(40119, '敏感操作需要确认', { meta: { availableMethods: ['mfa'] } }),
      CONFIG,
    ).catch((reason: unknown) => reason)
    expect(invalid).toMatchObject({ code: 40119, kind: 'step-up' })
    expect(navigateTo).toHaveBeenCalledTimes(1)
    expect(requestSpy).not.toHaveBeenCalled()
  })

  it('40119：重放后仍 40119 → stepUp 预算耗尽，不再弹窗 / 重放（不循环）', async () => {
    seedSession()
    const navigateTo = vi.fn()
    vi.stubGlobal('wx', { navigateTo })
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue('replayed')

    const pending = throughInterceptor(
      401,
      envelope(40119, '敏感操作需要确认', { meta: STEP_UP_META }),
      CONFIG,
    )
    await vi.waitFor(() => expect(navigateTo).toHaveBeenCalledTimes(1))
    resolveMiniAppStepUp(readMiniAppStepUpState()!.id, true)
    await expect(pending).resolves.toBe('replayed')
    const replayState = (
      requestSpy.mock.calls[0]?.[0] as { _walnut?: { state?: Record<string, unknown> } }
    )?._walnut?.state

    const persistent = await throughInterceptor(
      401,
      envelope(40119, '敏感操作需要确认', { meta: STEP_UP_META }),
      { ...CONFIG, _walnut: { state: replayState } },
    ).catch((reason: unknown) => reason)

    expect(persistent).toMatchObject({ code: 40119, kind: 'step-up' })
    expect(navigateTo).toHaveBeenCalledTimes(1)
    expect(requestSpy).toHaveBeenCalledTimes(1)
  })

  it('40119 与 40115 不共用流程：40115 仍只抛 mfa-verify-failed，不打开 step-up 页', async () => {
    seedSession()
    const navigateTo = vi.fn()
    vi.stubGlobal('wx', { navigateTo })

    const error = await throughInterceptor(
      401,
      envelope(Code.UNAUTHORIZED_MFA_VERIFY_FAILED, 'MFA Verified'),
      CONFIG,
    ).catch((reason: unknown) => reason)

    expect(error).toMatchObject({
      code: Code.UNAUTHORIZED_MFA_VERIFY_FAILED,
      kind: 'mfa-verify-failed',
    })
    expect(navigateTo).not.toHaveBeenCalled()
  })

  it('40100 三端对齐：override 后的有效策略为 business + notify auto（kind=business）', () => {
    expect(
      resolveCodePolicy(Code.UNAUTHORIZED, 'miniapp', MINIAPP_CODE_OVERRIDES),
      '40100 override 后应与 admin / mobile 一致',
    ).toMatchObject({
      class: 'business',
      action: 'business',
      notify: 'auto',
      source: 'override',
    })
  })
})

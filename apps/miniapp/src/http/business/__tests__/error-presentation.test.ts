import { AuthRoutes, WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { ALL_ERROR_CODES } from '@walnut/error-presentation'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearAuthSession,
  clearDeviceId,
  getAccessToken,
  getRefreshToken,
  setAuthSession,
  setDeviceId,
  setRefreshToken,
} from '@/api/auth-token'
import { axiosInstance, miniappAxiosConfig } from '@/http/axios-client'
import { MiniAppHttpError } from '@/http/http-client'
import { resetMiniAppAccountLockedForTests } from '../account-lock'
import {
  clearMiniAppDeviceBlockState,
  consumeMiniAppDeviceLoginNotice,
  maskDeviceId,
  readMiniAppDeviceBlockState,
  readMiniAppDeviceBlockView,
  rememberMiniAppDeviceLoginNotice,
  resetMiniAppDeviceBlockForTests,
  showMiniAppDeviceBlocked,
} from '../device-block'
import { createMiniAppEffectPorts } from '../effects'
import {
  isMiniAppMfaLanding,
  isMiniAppResponseSignatureFailure,
  isMiniAppSessionTerminal,
  MINIAPP_DEVICE_PAGE_ROUTES,
  resolveMiniAppDevicePage,
  resolveMiniAppErrorFromUnknown,
  resolveMiniAppErrorPresentation,
  translateMiniAppErrorCopy,
} from '../error-presentation'
import { resetMiniAppMfaLandingForTests } from '../mfa-landing'
import {
  clearMiniAppSessionEndNotice,
  consumeMiniAppSessionEndNotice,
  peekMiniAppSessionEndNotice,
  rememberMiniAppSessionEndNotice,
  resetMiniAppSessionEndNoticeForTests,
} from '../session-end-notice'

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

const DEVICE_ID = 'd1_abcdefghijklmnopqrstuv'
const CONFIG = { url: '/system/user/me', headers: { Authorization: 'Bearer current-token' } }

function seedSession(accessToken = 'current-token'): void {
  setAuthSession({ accessToken, sessionKey: '', userName: 'me' })
  setRefreshToken('current-jti')
}

function setCurrentRoute(route: string): void {
  vi.stubGlobal('getCurrentPages', () => [{ route }])
}

describe('miniapp error-presentation adapter（resolver 机械翻译）', () => {
  it('40606 → device-locked：refresh/logout 动作、warning、locked、copy key', () => {
    const resolution = resolveMiniAppErrorPresentation(40606)
    expect(resolution).toMatchObject({
      ui: 'page',
      page: 'device-locked',
      severity: 'warning',
      locked: true,
      source: 'base',
      copy: {
        titleKey: 'errors.deviceLocked.title',
        messageKey: 'errors.deviceLocked.message',
        fallbackTitle: '设备已被锁定',
      },
    })
    expect(resolution.actions).toEqual(['route', 'refresh', 'logout'])
    expect(resolution.tags).toEqual(['device-locked'])
    expect(resolveMiniAppDevicePage(resolution)).toBe('device-locked')
    expect(MINIAPP_DEVICE_PAGE_ROUTES['device-locked']).toBe('/pages/device-locked/index')
  })

  it('40607 → device-blocked：logout/clear-session（无 refresh）、error、locked、copy key', () => {
    const resolution = resolveMiniAppErrorPresentation(40607)
    expect(resolution).toMatchObject({
      ui: 'page',
      page: 'device-blocked',
      severity: 'error',
      locked: true,
      copy: {
        titleKey: 'errors.deviceBlocked.title',
        messageKey: 'errors.deviceBlocked.message',
        fallbackTitle: '设备已被禁用',
      },
    })
    expect(resolution.actions).toEqual(['route', 'logout', 'clear-session'])
    expect(resolution.actions).not.toContain('refresh')
    expect(resolution.tags).toEqual(['device-banned'])
    expect(resolveMiniAppDevicePage(resolution)).toBe('device-blocked')
    expect(MINIAPP_DEVICE_PAGE_ROUTES['device-blocked']).toBe('/pages/device-blocked/index')
  })

  it('40102 + revokeReason 变体：强制下线 / rotate（miniapp 特例）/ deviceBanned', () => {
    const forced = resolveMiniAppErrorPresentation(40102, {
      meta: { revokeReason: 'forceQuitOnline' },
    })
    expect(forced).toMatchObject({ page: 'login', once: true, source: 'variant' })
    expect(forced.actions).toEqual(['route', 'terminal'])
    expect(forced.tags).toEqual(['session-ended', 'force-quit'])
    expect(isMiniAppSessionTerminal(forced)).toBe(true)

    const rotate = resolveMiniAppErrorPresentation(40102, { meta: { revokeReason: 'rotate' } })
    // miniapp 单端单实例特例：仍然 terminal 回登录（已知端差异，不跟 Web/mobile 统一）。
    expect(rotate).toMatchObject({ page: 'login', once: true, source: 'override' })
    expect(rotate.actions).toEqual(['route', 'terminal'])

    const banned = resolveMiniAppErrorPresentation(40102, {
      meta: { revokeReason: 'deviceBanned' },
    })
    expect(banned).toMatchObject({ page: 'device-blocked', once: false, source: 'variant' })
    expect(banned.actions).toEqual(['route', 'logout', 'clear-session'])
    expect(banned.tags).toEqual(['session-ended', 'device-banned'])
    expect(resolveMiniAppDevicePage(banned)).toBe('device-blocked')
  })

  it('40114 / 40115 → inline + MFA tags；不落 Web 路由 / 不产生设备页', () => {
    for (const code of [40114, 40115]) {
      const resolution = resolveMiniAppErrorPresentation(code)
      expect(resolution.ui).toBe('inline')
      expect(resolution.page).toBeUndefined()
      expect(resolution.notAllowedType).toBeUndefined()
      expect(isMiniAppMfaLanding(resolution)).toBe(true)
      expect(isMiniAppSessionTerminal(resolution)).toBe(false)
      expect(resolveMiniAppDevicePage(resolution)).toBeNull()
    }
    expect(resolveMiniAppErrorPresentation(40114).tags).toEqual(['mfa-required'])
    expect(resolveMiniAppErrorPresentation(40115).tags).toEqual(['mfa-verify-failed'])
  })

  it('40118 → account-locked：route + logout（native 无 retry / 无解锁面板）', () => {
    const resolution = resolveMiniAppErrorPresentation(40118)
    expect(resolution).toMatchObject({ page: 'account-locked', source: 'override' })
    expect(resolution.actions).toEqual(['route', 'logout'])
    expect(resolution.actions).not.toContain('retry')
    expect(isMiniAppMfaLanding(resolution)).toBe(false)
    expect(resolveMiniAppDevicePage(resolution)).toBeNull()
  })

  it('40119：有 challengeId → step-up 页；无 → silent + sign-recovery（不进通用 step-up）', () => {
    const meta = {
      challengeId: 'ch_1',
      needsVerification: true,
      level: 'account_critical',
      operationType: 'identity_manage',
      availableMethods: ['mfa'],
      preferredMethod: 'mfa',
    }
    const withChallenge = resolveMiniAppErrorPresentation(40119, { meta })
    expect(withChallenge).toMatchObject({ ui: 'page', page: 'step-up' })
    expect(withChallenge.actions).toEqual(['route', 'step-up'])
    expect(withChallenge.tags).toEqual(['step-up'])

    const withoutChallenge = resolveMiniAppErrorPresentation(40119, {
      meta: { ...meta, challengeId: '' },
    })
    // resolver 的 `silent` 动作派生 ui = 'none'（无任何 UI）。
    expect(withoutChallenge.ui).toBe('none')
    expect(withoutChallenge.page).toBeUndefined()
    expect(withoutChallenge.tags).toEqual(['sign-recovery'])
    expect(resolveMiniAppDevicePage(withoutChallenge)).toBeNull()
    expect(isMiniAppMfaLanding(withoutChallenge)).toBe(false)
  })

  it('40122 locked + inline（保留会话）；40125–29 自愈 silent / 40127 rotation 不终态 / 非 rotate 终态', () => {
    const capability = resolveMiniAppErrorPresentation(40122)
    expect(capability).toMatchObject({ ui: 'inline', locked: true, source: 'override' })
    expect(capability.page).toBeUndefined()
    expect(isMiniAppSessionTerminal(capability)).toBe(false)

    // 40125 / 40126 / 40129 为自愈 silent（ui none）；40128 为 business（native inline）——都不终态、不跳页。
    for (const code of [40125, 40126, 40129]) {
      const resolution = resolveMiniAppErrorPresentation(code)
      expect(resolution.ui).toBe('none')
      expect(isMiniAppSessionTerminal(resolution)).toBe(false)
      expect(isMiniAppMfaLanding(resolution)).toBe(false)
    }
    expect(resolveMiniAppErrorPresentation(40128).ui).toBe('inline')

    const rotating = resolveMiniAppErrorPresentation(40127, {
      meta: { reason: 'rotation_in_progress' },
    })
    expect(rotating.ui).toBe('none')
    expect(rotating.tags).toEqual([])
    expect(isMiniAppSessionTerminal(rotating)).toBe(false)

    const revoked = resolveMiniAppErrorPresentation(40127, {
      meta: { reason: 'key_state_revoked' },
    })
    expect(revoked).toMatchObject({ page: 'login', once: true })
    expect(revoked.actions).toEqual(['route', 'terminal'])
    expect(isMiniAppSessionTerminal(revoked)).toBe(true)
  })

  it('40099 response-signature：仅 stage=response-signature 时给专属 tag / copy / severity', () => {
    const plain = resolveMiniAppErrorPresentation(40099)
    expect(plain.ui).toBe('inline')
    expect(plain.tags).toEqual([])
    expect(isMiniAppResponseSignatureFailure(plain)).toBe(false)

    const signed = resolveMiniAppErrorPresentation(40099, { kind: 'response-signature' })
    expect(signed).toMatchObject({
      ui: 'inline',
      severity: 'error',
      source: 'override',
      copy: {
        titleKey: 'errors.responseSignature.title',
        messageKey: 'errors.responseSignature.message',
        fallbackMessage: '响应完整性校验失败，请重试。',
      },
    })
    expect(signed.tags).toEqual(['response-signature'])
    expect(isMiniAppResponseSignatureFailure(signed)).toBe(true)

    const fromError = resolveMiniAppErrorFromUnknown(
      new MiniAppHttpError(40099, '响应完整性校验失败，请重试', { kind: 'response-signature' }),
    )
    expect(fromError?.tags).toEqual(['response-signature'])
    expect(fromError?.copy.fallbackMessage).toBe('响应完整性校验失败，请重试。')
  })

  it('未知码：native 安全 inline fallback，不落登录 / 设备页 / MFA', () => {
    const resolution = resolveMiniAppErrorPresentation(99999)
    expect(resolution).toMatchObject({
      known: false,
      ui: 'inline',
      locked: true,
      source: 'unknown-fallback',
      tags: ['unknown-code'],
    })
    expect(resolution.page).toBeUndefined()
    expect(isMiniAppSessionTerminal(resolution)).toBe(false)
    expect(isMiniAppMfaLanding(resolution)).toBe(false)
    expect(resolveMiniAppDevicePage(resolution)).toBeNull()
  })

  it('90 码 × miniapp：绝不 toast / not-allowed / notAllowedType；page 都在本端可承接槽位内', () => {
    const supportedPages = new Set([
      'device-blocked',
      'device-locked',
      'login',
      'account-locked',
      'step-up',
    ])
    for (const code of ALL_ERROR_CODES) {
      const resolution = resolveMiniAppErrorPresentation(code)
      expect(resolution.ui, `code ${code} ui`).not.toBe('toast')
      expect(resolution.page, `code ${code} page`).not.toBe('not-allowed')
      expect(resolution.notAllowedType, `code ${code} notAllowedType`).toBeUndefined()
      if (resolution.page !== undefined) {
        expect(supportedPages.has(resolution.page), `code ${code} page ${resolution.page}`).toBe(
          true,
        )
      }
    }
  })

  it('copy key：t(key, fallback) 优先查表；缺 key / 缺 fallback 回落服务端 msg', () => {
    const copy = resolveMiniAppErrorPresentation(40607).copy
    expect(
      translateMiniAppErrorCopy(copy, (key, fallback) =>
        key === 'errors.deviceBlocked.title' ? '已翻译：设备停用' : fallback,
      ),
    ).toEqual({
      title: '已翻译：设备停用',
      message: '此设备已被管理员停用，暂时无法访问或登录。请使用其他设备或联系管理员。',
    })

    expect(
      translateMiniAppErrorCopy({ messageKey: 'x.y' }, (key, fallback) => `${key}:${fallback}`, {
        serverMessage: '服务端文案',
      }),
    ).toEqual({ title: '', message: 'x.y:服务端文案' })
  })
})

describe('miniapp 全局表现收口（axios 拦截器 → resolver → 页面 / notice）', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    clearAuthSession()
    clearDeviceId()
    resetMiniAppDeviceBlockForTests()
    resetMiniAppSessionEndNoticeForTests()
    resetMiniAppMfaLandingForTests()
    resetMiniAppAccountLockedForTests()
    setCurrentRoute('pages/home/index')
    setDeviceId(DEVICE_ID)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    clearAuthSession()
    clearDeviceId()
    resetMiniAppDeviceBlockForTests()
    resetMiniAppSessionEndNoticeForTests()
    resetMiniAppMfaLandingForTests()
    resetMiniAppAccountLockedForTests()
    vi.unstubAllGlobals()
  })

  it('40607 → onForbidden → reLaunch device-blocked；记录脱敏设备号；不自动清会话 / 不重试', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue('unused')

    const error = await throughInterceptor(406, envelope(40607, '设备已被禁用'), CONFIG).catch(
      (reason: unknown) => reason,
    )

    expect(error).toMatchObject({ code: 40607, kind: 'forbidden', message: '设备已被禁用' })
    expect(reLaunch).toHaveBeenCalledTimes(1)
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/device-blocked/index' })
    expect(requestSpy).not.toHaveBeenCalled()

    const state = readMiniAppDeviceBlockState()
    expect(state).toMatchObject({
      kind: 'blocked',
      code: 40607,
      rawDeviceId: DEVICE_ID,
      maskedDeviceId: 'd1_••••••stuv',
    })
    expect(state?.resolution.page).toBe('device-blocked')
    // 响应 / 重放不自动重试；40607 是 forbidden（非 refresh/sign/deviceReset 自愈）。
    expect(getAccessToken()).toBe('current-token')
    expect(getRefreshToken()).toBe('current-jti')

    const view = readMiniAppDeviceBlockView('blocked')
    expect(view).toMatchObject({ severity: 'error', canRecheck: false, canLogout: true })
    expect(view.canClearSession).toBe(true)
    expect(view.actions).toEqual(['route', 'logout', 'clear-session'])
  })

  it('40606 → onForbidden → reLaunch device-locked；保留会话；动作含手动「重新检测」', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    const error = await throughInterceptor(406, envelope(40606, '设备已被锁定'), CONFIG).catch(
      (reason: unknown) => reason,
    )

    expect(error).toMatchObject({ code: 40606, kind: 'forbidden' })
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/device-locked/index' })
    expect(getAccessToken()).toBe('current-token')
    const view = readMiniAppDeviceBlockView('locked')
    expect(view).toMatchObject({ severity: 'warning', canRecheck: true, canLogout: true })
    expect(view.actions).toEqual(['route', 'refresh', 'logout'])
    expect(view.resolution.page).toBe('device-locked')
  })

  it('40607 并发 / 重复（onForbidden + layer 收口）只 reLaunch 一次（不循环跳转）', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    const errors = await Promise.all(
      [
        throughInterceptor(406, envelope(40607, '设备已被禁用'), CONFIG),
        throughInterceptor(406, envelope(40607, '设备已被禁用'), CONFIG),
      ].map((pending) => pending.catch((reason: unknown) => reason)),
    )

    for (const error of errors) expect(error).toMatchObject({ code: 40607, kind: 'forbidden' })
    expect(reLaunch).toHaveBeenCalledTimes(1)
  })

  it('40102 + revokeReason=forceQuitOnline → 清态回登录 + 一次性原因（不写 URL）；consume 一次', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })
    const requestSpy = vi.spyOn(axiosInstance, 'request').mockResolvedValue('unused')

    const error = await throughInterceptor(
      401,
      envelope(Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED, '会话已结束', {
        meta: { revokeReason: 'forceQuitOnline' },
      }),
      CONFIG,
    ).catch((reason: unknown) => reason)

    expect(error).toMatchObject({
      code: 40102,
      kind: 'session-terminal',
      sessionEnded: true,
    })
    expect(getAccessToken()).toBe('')
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
    expect(requestSpy).not.toHaveBeenCalled()

    const notice = consumeMiniAppSessionEndNotice()
    expect(notice).toMatchObject({
      kind: 'force-quit',
      reason: 'forceQuitOnline',
      fallbackTitle: '已被强制下线',
      severity: 'warning',
      present: true,
    })
    expect(notice?.fallback).toContain('强制下线')
    expect(consumeMiniAppSessionEndNotice()).toBeNull()
    expect(peekMiniAppSessionEndNotice()).toBeNull()
  })

  it('40101 → refresh 返回 40102 + userKickOther（真端同路径）：原因 notice 记录且登录只 reLaunch 一次', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })
    setCurrentRoute('pages/profile/index')
    vi.spyOn(axiosInstance, 'post').mockImplementation(async (config: unknown) => {
      const url = (config as { url?: string }).url
      if (url === AuthRoutes.SIGNOUT) return true
      if (url === AuthRoutes.REFRESH) {
        // 模拟嵌套 refresh 请求走完整响应拦截器（真实端路径）：40102 终态 + meta.revokeReason。
        return (await throughInterceptor(
          401,
          envelope(40102, 'refresh expired', { meta: { revokeReason: 'userKickOther' } }),
          {
            url: AuthRoutes.REFRESH,
            method: 'post',
            headers: {
              Authorization: 'Bearer current-token',
              'x-refresh-token': 'current-jti',
            },
          },
        )) as never
      }
      return 'unexpected'
    })

    const error = await throughInterceptor(401, envelope(40101, 'AT expired'), {
      url: '/system/user/me/profile',
      headers: { Authorization: 'Bearer current-token' },
    }).catch((reason: unknown) => reason)

    expect(error).toMatchObject({ code: 40102, sessionEnded: true })
    expect(getAccessToken()).toBe('')
    const loginCalls = reLaunch.mock.calls.filter(
      (call) => (call[0] as { url?: string }).url === '/pages/login/index',
    )
    expect(loginCalls).toHaveLength(1)
    expect(consumeMiniAppSessionEndNotice()).toMatchObject({
      kind: 'force-quit',
      reason: 'userKickOther',
      fallbackTitle: '已在其他设备登录',
    })
  })

  it('40102 + revokeReason=rotate：miniapp 仍回登录，但 present:false → 不记录原因', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    const error = await throughInterceptor(
      401,
      envelope(40102, 'rotate grace', { meta: { revokeReason: 'rotate' } }),
      CONFIG,
    ).catch((reason: unknown) => reason)

    expect(error).toMatchObject({ code: 40102, sessionEnded: true })
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/login/index' })
    expect(peekMiniAppSessionEndNotice()).toBeNull()
  })

  it('40102 + revokeReason=deviceBanned → resolver variant 落 device-blocked（非登录页）', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    const error = await throughInterceptor(
      401,
      envelope(40102, 'device banned', { meta: { revokeReason: 'deviceBanned' } }),
      CONFIG,
    ).catch((reason: unknown) => reason)

    expect(error).toMatchObject({ code: 40102, sessionEnded: true })
    expect(getAccessToken()).toBe('')
    // clearSession 的 session:cleared → 登录 reLaunch 之后，终态收口覆盖为设备封禁页。
    const urls = reLaunch.mock.calls.map((call) => (call[0] as { url: string }).url)
    expect(urls).toContain('/pages/device-blocked/index')
    expect(urls[urls.length - 1]).toBe('/pages/device-blocked/index')
    expect(readMiniAppDeviceBlockState()).toMatchObject({ kind: 'blocked', code: 40102 })
    expect(peekMiniAppSessionEndNotice()).toBeNull()
  })

  it('40109 duplicateAuth → 一次性 duplicateAuth 原因；40123 → absoluteExpired', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })
    const duplicate = await throughInterceptor(401, envelope(40109, '重复登录'), CONFIG).catch(
      (reason: unknown) => reason,
    )
    expect(duplicate).toMatchObject({ code: 40109, sessionEnded: true })
    expect(consumeMiniAppSessionEndNotice()).toMatchObject({
      kind: 'duplicate',
      reason: 'duplicateAuth',
    })

    seedSession()
    const absolute = await throughInterceptor(401, envelope(40123, '已过期'), CONFIG).catch(
      (reason: unknown) => reason,
    )
    expect(absolute).toMatchObject({ code: 40123, sessionEnded: true })
    expect(consumeMiniAppSessionEndNotice()).toMatchObject({
      kind: 'expired',
      reason: 'absoluteExpired',
    })
  })

  it('40114 非登录页 → 统一 reLaunch 到 MFA 页（带白名单 redirect）；MFA/登录/恢复页内联不切页', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    await throughInterceptor(401, envelope(40114, '需要 MFA 验证'), CONFIG).catch(() => undefined)
    expect(reLaunch).toHaveBeenCalledWith({
      url: '/pages/mfa/index?redirect=%2Fpages%2Fhome%2Findex',
    })

    for (const route of ['pages/mfa/index', 'pages/login/index', 'pages/sign-recovery/index']) {
      setCurrentRoute(route)
      reLaunch.mockClear()
      resetMiniAppMfaLandingForTests()
      await throughInterceptor(401, envelope(40114, '需要 MFA 验证'), CONFIG).catch(() => undefined)
      expect(reLaunch, `route ${route}`).not.toHaveBeenCalled()
    }
  })

  it('40115 非登录页 → 统一 MFA 落点（与 40119 step-up 不共用页面 / 流程）', async () => {
    seedSession()
    const reLaunch = vi.fn()
    const navigateTo = vi.fn()
    vi.stubGlobal('wx', { reLaunch, navigateTo })
    setCurrentRoute('pages/profile/index')

    const error = await throughInterceptor(401, envelope(40115, 'MFA 验证失败'), CONFIG).catch(
      (reason: unknown) => reason,
    )

    expect(error).toMatchObject({ code: 40115, kind: 'mfa-verify-failed' })
    expect(reLaunch).toHaveBeenCalledWith({
      url: '/pages/mfa/index?redirect=%2Fpages%2Fprofile%2Findex',
    })
    expect(navigateTo).not.toHaveBeenCalled()
  })

  it('40119 无 challengeId → 不打开通用 step-up 页；错误仍抛给调用方（sign-recovery tag）', async () => {
    seedSession()
    const navigateTo = vi.fn()
    vi.stubGlobal('wx', { navigateTo })

    const error = await throughInterceptor(
      401,
      envelope(40119, '敏感操作需要确认', {
        meta: {
          needsVerification: true,
          level: 'account_critical',
          operationType: 'identity_manage',
        },
      }),
      CONFIG,
    ).catch((reason: unknown) => reason)

    expect(error).toMatchObject({ code: 40119, kind: 'step-up' })
    expect(navigateTo).not.toHaveBeenCalled()
  })

  it('40122 能力拒绝：保留会话、不 reLaunch、不记录原因（resolver inline + locked）', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    const error = await throughInterceptor(401, envelope(40122, 'not allowed'), CONFIG).catch(
      (reason: unknown) => reason,
    )

    expect(error).toMatchObject({ code: 40122, kind: 'capability' })
    expect(getAccessToken()).toBe('current-token')
    expect(reLaunch).not.toHaveBeenCalled()
    expect(peekMiniAppSessionEndNotice()).toBeNull()
  })

  it('40099（普通 / response-signature）无全局导航与 notice；不误当设备页 / 登录页', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })
    const error = await throughInterceptor(40099, envelope(40099, '参数错误'), CONFIG).catch(
      (reason: unknown) => reason,
    )
    expect(error).toMatchObject({ code: 40099 })
    expect(reLaunch).not.toHaveBeenCalled()
    expect(peekMiniAppSessionEndNotice()).toBeNull()

    const signed = resolveMiniAppErrorFromUnknown(
      new MiniAppHttpError(40099, '响应完整性校验失败，请重试', { kind: 'response-signature' }),
    )
    expect(signed?.tags).toEqual(['response-signature'])
    expect(resolveMiniAppDevicePage(signed!)).toBeNull()
  })

  it('40118：reLaunch account-locked，文案兜底来自 resolver；不自动清会话', async () => {
    seedSession()
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })

    const error = await throughInterceptor(401, envelope(40118, ''), CONFIG).catch(
      (reason: unknown) => reason,
    )
    expect(error).toMatchObject({ code: 40118, kind: 'account-locked' })
    expect(reLaunch).toHaveBeenCalledWith({ url: '/pages/account-locked/index' })
    expect(getAccessToken()).toBe('current-token')
  })
})

describe('miniapp 设备页状态模块', () => {
  beforeEach(() => {
    resetMiniAppDeviceBlockForTests()
    resetMiniAppAccountLockedForTests()
    setCurrentRoute('pages/home/index')
  })

  afterEach(() => {
    resetMiniAppDeviceBlockForTests()
    vi.unstubAllGlobals()
  })

  it('maskDeviceId：首 3 / 尾 4 + 固定掩码；短编号不全露', () => {
    expect(maskDeviceId('d1_abcdefghijklmnopqrstuv')).toBe('d1_••••••stuv')
    expect(maskDeviceId('abcdefgh')).toBe('ab••••gh')
    expect(maskDeviceId('abc')).toBe('••••')
    expect(maskDeviceId('')).toBe('')
  })

  it('showMiniAppDeviceBlocked：resolver page 不符（如传 40606）时不记录 / 不导航', () => {
    const reLaunch = vi.fn()
    vi.stubGlobal('wx', { reLaunch })
    expect(showMiniAppDeviceBlocked({ code: 40606 })).toBe(false)
    expect(reLaunch).not.toHaveBeenCalled()
    expect(readMiniAppDeviceBlockState()).toBeNull()
  })

  it('设备页退出原因一次性：remember → consume；再 consume 为 null', () => {
    rememberMiniAppDeviceLoginNotice('locked')
    expect(consumeMiniAppDeviceLoginNotice()).toBe('locked')
    expect(consumeMiniAppDeviceLoginNotice()).toBeNull()
    clearMiniAppDeviceBlockState()
  })
})

describe('miniapp session-end notice 模块（describeSessionEndNotice 消费）', () => {
  beforeEach(() => resetMiniAppSessionEndNoticeForTests())
  afterEach(() => resetMiniAppSessionEndNoticeForTests())

  it('仅终态码记录；present:false / deviceBanned 不记；同一 reason 幂等', () => {
    expect(rememberMiniAppSessionEndNotice({ code: 40118 })).toBeNull()
    // 40102 无 meta：resolver 仍落 login（BASE），原因回落 generic。
    expect(rememberMiniAppSessionEndNotice({ code: 40102 })).toMatchObject({
      kind: 'generic',
      reason: 'generic',
    })
    const forced = rememberMiniAppSessionEndNotice({
      code: 40102,
      meta: { revokeReason: 'userKickOther' },
    })
    expect(forced).toMatchObject({ kind: 'force-quit', reason: 'userKickOther' })
    expect(
      rememberMiniAppSessionEndNotice({ code: 40102, meta: { revokeReason: 'rotate' } }),
    ).toBeNull()
    expect(
      rememberMiniAppSessionEndNotice({ code: 40102, meta: { revokeReason: 'deviceBanned' } }),
    ).toBeNull()
    expect(peekMiniAppSessionEndNotice()).toMatchObject({ reason: 'userKickOther' })
    clearMiniAppSessionEndNotice()
    expect(peekMiniAppSessionEndNotice()).toBeNull()
  })

  it('onSessionExpired 消费 request 透传的 meta（40102 + revokeReason）；无 meta 不先用 generic 覆盖', () => {
    const effects = createMiniAppEffectPorts()
    effects.onSessionExpired?.({
      reason: 'refresh-expired',
      code: 40102,
      meta: { revokeReason: 'versionUpgrade' },
    })
    expect(peekMiniAppSessionEndNotice()).toMatchObject({
      kind: 'version-upgrade',
      reason: 'versionUpgrade',
    })
    clearMiniAppSessionEndNotice()

    // request 尚未透传 meta（旧版本）→ effect 不记 generic；留给 layer 从错误对象 meta 记录。
    effects.onSessionExpired?.({ reason: 'refresh-expired', code: 40102 })
    expect(peekMiniAppSessionEndNotice()).toBeNull()

    // 非 40102 的终态码仅凭 code 即可记录（40123 → absoluteExpired）。
    effects.onSessionExpired?.({ reason: 'refresh-expired', code: 40123 })
    expect(peekMiniAppSessionEndNotice()).toMatchObject({
      kind: 'expired',
      reason: 'absoluteExpired',
    })
  })
})

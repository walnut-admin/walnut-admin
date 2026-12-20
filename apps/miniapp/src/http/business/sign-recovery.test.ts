import { SecurityRoutes } from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearAuthSession, setAuthSession } from '@/api/auth-token'
import { MiniAppHttpError } from '@/http/http-client'
import {
  MINIAPP_SIGN_RECOVERY_ROUTE,
  notifyMiniAppSignRecoveryRequired,
  resetMiniAppSignRecoveryNavigationForTests,
  showMiniAppSignRecovery,
  SIGN_RECOVERY_NAV_DEBOUNCE_MS,
} from './sign-recovery'

/**
 * 恢复页导航（miniapp）：不 mock `@/pages/login/guard`（共享 vitest 预设 isolate:false，文件级
 * mock 会跨文件泄漏）；改用真实 `getCurrentRoute` + stub 全局 `getCurrentPages`。
 */
describe('r2-B 恢复页导航（miniapp）', () => {
  let navigateTo: ReturnType<typeof vi.fn>

  beforeEach(() => {
    resetMiniAppSignRecoveryNavigationForTests()
    navigateTo = vi.fn()
    vi.stubGlobal('wx', { navigateTo })
  })

  afterEach(() => {
    resetMiniAppSignRecoveryNavigationForTests()
    clearAuthSession()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('navigateTo 恢复页；去抖窗口内并发只导航一次', () => {
    let now = 2_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    showMiniAppSignRecovery()
    showMiniAppSignRecovery()
    expect(navigateTo).toHaveBeenCalledTimes(1)
    expect(navigateTo).toHaveBeenCalledWith({ url: MINIAPP_SIGN_RECOVERY_ROUTE })

    now += SIGN_RECOVERY_NAV_DEBOUNCE_MS + 1
    showMiniAppSignRecovery()
    expect(navigateTo).toHaveBeenCalledTimes(2)
  })

  it('已在恢复页 → 不再叠页（恢复页自己的 reset 失败也会触发检测）', () => {
    vi.stubGlobal('getCurrentPages', () => [{ route: 'pages/sign-recovery/index' }])
    showMiniAppSignRecovery()
    expect(navigateTo).not.toHaveBeenCalled()
  })

  it('navigateTo 抛错（页面栈满 / 未就绪）不向上抛：错误仍由请求层原样抛出', () => {
    navigateTo.mockImplementation(() => {
      throw new Error('webviewId not found')
    })
    expect(() => showMiniAppSignRecovery()).not.toThrow()
    expect(navigateTo).toHaveBeenCalledTimes(1)
  })

  it('统一触发点：同会话同恢复需求只自动导航一次（去抖窗口过后也不重复）；换会话后可再次导航', () => {
    let now = 5_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    setAuthSession({ accessToken: 'at-1', sessionKey: 'sk-session-1', userName: 'tester' })
    const requirement = new MiniAppHttpError(40119, '敏感操作需要确认', {
      path: SecurityRoutes.SIGN_RESET,
      kind: 'step-up',
      meta: { availableMethods: ['mfa'] },
    })

    expect(notifyMiniAppSignRecoveryRequired(requirement)).toBe(true)
    expect(navigateTo).toHaveBeenCalledTimes(1)

    // 超过去抖窗口，同一会话 / 同一需求仍不再重复 push（暖会话后续请求不循环导航）。
    now += SIGN_RECOVERY_NAV_DEBOUNCE_MS + 1_000
    expect(notifyMiniAppSignRecoveryRequired(requirement)).toBe(true)
    expect(navigateTo).toHaveBeenCalledTimes(1)

    // 重新登录 = 新 sessionKey → 新会话，允许再次自动导航（如真的又丢钥）。
    setAuthSession({ accessToken: 'at-2', sessionKey: 'sk-session-2', userName: 'tester' })
    now += SIGN_RECOVERY_NAV_DEBOUNCE_MS + 1_000
    expect(notifyMiniAppSignRecoveryRequired(requirement)).toBe(true)
    expect(navigateTo).toHaveBeenCalledTimes(2)
  })

  it('统一触发点：old-key-proof-required 视为恢复需求；已在恢复页不 push、返回后同会话也不再自动 push', () => {
    setAuthSession({ accessToken: 'at-1', sessionKey: 'sk-session-1', userName: 'tester' })
    const oldKey = Object.assign(new Error('old key proof required'), {
      code: 'old-key-proof-required',
    })

    // 已在恢复页：不叠页。
    vi.stubGlobal('getCurrentPages', () => [{ route: 'pages/sign-recovery/index' }])
    expect(notifyMiniAppSignRecoveryRequired(oldKey)).toBe(true)
    expect(navigateTo).not.toHaveBeenCalled()

    // 离开恢复页后同会话同需求不再自动 push（靠显式入口兜底）。
    vi.stubGlobal('getCurrentPages', () => [{ route: 'pages/profile/index' }])
    expect(notifyMiniAppSignRecoveryRequired(oldKey)).toBe(true)
    expect(navigateTo).not.toHaveBeenCalled()
  })

  it('统一触发点：普通 40119 step-up / response-signature fail-closed / 瞬态 transport 不误触发', () => {
    vi.stubGlobal('getCurrentPages', () => [{ route: 'pages/profile/index' }])
    const cases = [
      new MiniAppHttpError(40119, '敏感操作需要确认', {
        path: '/system/user/me/profile',
        kind: 'step-up',
        meta: { availableMethods: ['mfa'] },
      }),
      new MiniAppHttpError(40099, '响应完整性校验失败，请重试', {
        path: '/system/user/me/profile',
        kind: 'response-signature',
      }),
      new MiniAppHttpError(0, 'Network Error', {
        path: SecurityRoutes.SIGN_RESET,
        kind: 'transport',
      }),
      new Error('network down'),
    ]
    for (const error of cases) {
      expect(notifyMiniAppSignRecoveryRequired(error)).toBe(false)
    }
    expect(navigateTo).not.toHaveBeenCalled()

    // initial 的 40099 旧 proof 失败属于恢复需求 → 导航。
    const oldProof = new MiniAppHttpError(40099, 'old proof required', {
      path: SecurityRoutes.SIGN_INITIAL,
      kind: 'request-invalid',
    })
    expect(notifyMiniAppSignRecoveryRequired(oldProof)).toBe(true)
    expect(navigateTo).toHaveBeenCalledTimes(1)
  })
})

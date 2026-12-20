import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MINIAPP_SIGN_RECOVERY_ROUTE,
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
})

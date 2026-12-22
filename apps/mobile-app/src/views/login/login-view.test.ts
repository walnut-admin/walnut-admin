// @vitest-environment jsdom
import type { App } from 'vue'
import type { Router } from 'vue-router'
import type { StoredAuthSession } from '@/session/session'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createMemoryHistory } from 'vue-router'
import {
  authCapabilitiesApi,
  deviceApi,
  http,
  mfaApi,
  otpApi,
  sessionApi,
  sessionStore,
} from '@/api'
import AppView from '@/App.vue'
import {
  consumeMobileDeviceLoginNotice,
  rememberMobileDeviceLoginNotice,
  resetMobileDeviceBlockForTests,
} from '@/http/business/flows'
import {
  peekMobileSessionEndNotice,
  rememberMobileSessionEndNotice,
  resetMobileSessionEndNoticeForTests,
} from '@/http/business/session-end-notice'
import { sessionStorageReady } from '@/http/http'
import { createMobileRouter } from '@/router'
import { mfaStepUpTracker } from '@/session/mfa-step-up'
import { flushPromises, makeAccessToken, waitFor } from '@/test-support'

/**
 * F3 登录页回归（真实组件 + 真实路由守卫挂载）：
 * - `completeLogin` 的 `verify` 分流必须等 `mfa/status` 确认有 TOTP 才能展示验证码；
 *   请求失败 / 无可用 TOTP 时停在 MFA 错误态（可重试），绝不导航首页；
 * - 重试成功 / TOTP verify 成功（`trusted=false`，轮换 AT 仍 `mfaVerified=false`）后能进入首页，
 *   不被 F3 守卫弹回（F3-R 回归）；
 * - 冷启动未验证仍停在 MFA，已验证（本地 step-up 标记）可直接恢复首页。
 */

function createMfaPendingSession(sid = 'sid-login-test'): StoredAuthSession {
  return {
    accessToken: makeAccessToken({
      sid,
      realm: 'admin',
      userName: 'admin',
      userId: 'u1',
      mfaSetup: true,
      mfaVerified: false,
    }),
    refreshToken: 'rt-1',
    sessionKey: 'sk-1',
    userName: 'admin',
  }
}

/** verify 轮换后的会话：同 sid、新 AT，但 trusted=false → mfaVerified 仍为 false。 */
function createRotatedSession(sid = 'sid-login-test'): StoredAuthSession {
  return {
    ...createMfaPendingSession(sid),
    accessToken: makeAccessToken({
      sid,
      realm: 'admin',
      userName: 'admin',
      userId: 'u1',
      mfaSetup: true,
      mfaVerified: false,
      iat: Math.floor(Date.now() / 1000),
    }),
    refreshToken: 'rt-2',
  }
}

let mountedApp: App | null = null
let mountedContainer: HTMLElement | null = null

async function mountLogin(): Promise<{ container: HTMLElement; router: Router }> {
  // 与生产同一路由表/守卫（F3-R 只有真实守卫才能覆盖）：/home 渲染真实 HomeView
  const router = createMobileRouter(createMemoryHistory())
  await router.push('/login')
  await router.isReady()

  const container = document.createElement('div')
  document.body.appendChild(container)
  // 与生产一致经 App.vue 的 RouterView 挂载：导航到 home 后登录页卸载、首页真正渲染
  const app = createApp(AppView)
  app.use(router)
  app.mount(container)

  mountedApp = app
  mountedContainer = container
  await flushPromises()
  return { container, router }
}

async function submitOtpLogin(container: HTMLElement): Promise<void> {
  // 设备登记完成（footer 文案）后按钮才可能可用；先填两项再断言 canSubmit
  await waitFor(
    () => container.querySelector('.foot')?.textContent?.includes('设备已登记') === true,
  )
  const identifier = container.querySelector<HTMLInputElement>('input[autocomplete="username"]')!
  const verifyCode = container.querySelector<HTMLInputElement>(
    'input[autocomplete="one-time-code"]',
  )!
  identifier.value = 'admin'
  identifier.dispatchEvent(new Event('input', { bubbles: true }))
  verifyCode.value = '123456'
  verifyCode.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()

  const submit = container.querySelector<HTMLButtonElement>('[data-testid="login-submit"]')!
  expect(submit.disabled).toBe(false)
  submit.click()
  await flushPromises()
}

beforeAll(async () => {
  await sessionStorageReady
})

beforeEach(() => {
  localStorage.clear()
  mfaStepUpTracker.clear()
  sessionStore.clearAuthSession()
  resetMobileDeviceBlockForTests()
  resetMobileSessionEndNoticeForTests()
  vi.spyOn(authCapabilitiesApi, 'load').mockResolvedValue(null)
  vi.spyOn(deviceApi, 'ensureRegistered').mockResolvedValue('d1_test_device')
  // Sign v3 登记在真实流程里由 `http.ensureSessionKeyAfterLogin` 发 challenge/register；本文件只测
  // 登录页状态机（CORS/网络域），默认打桩成功；失败路径见下方专门用例与 session-key 测试。
  vi.spyOn(http, 'ensureSessionKeyAfterLogin').mockResolvedValue(undefined)
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = null
  mountedContainer?.remove()
  mountedContainer = null
  mfaStepUpTracker.clear()
  sessionStore.clearAuthSession()
  resetMobileDeviceBlockForTests()
  resetMobileSessionEndNoticeForTests()
  vi.restoreAllMocks()
})

describe('登录页 completeLogin · F3：mfa/status 失败不得伪装已登录', () => {
  it('mfa/status 失败：停在 MFA 错误态（不导航首页），重试成功后展示验证码并可完成验证进入首页', async () => {
    const session = createMfaPendingSession()
    vi.spyOn(otpApi, 'login').mockImplementation(async () => {
      sessionStore.setSession(session)
      return session
    })
    const getStatus = vi
      .spyOn(mfaApi, 'getStatus')
      .mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockResolvedValueOnce([{ type: 'totp', enabled: true }] as never)
    // verify 轮换：trusted=false → 新 AT 仍 mfaVerified=false（真实后端语义）
    const rotated = createRotatedSession()
    const verifyTotp = vi.spyOn(mfaApi, 'verifyTotp').mockImplementation(async () => {
      sessionStore.setSession(rotated)
      return rotated
    })

    const { container, router } = await mountLogin()
    await submitOtpLogin(container)

    await waitFor(() => container.querySelector('[data-testid="mfa-status-retry"]') !== null)

    // 核心断言：没有进首页 / 没有显示「已登录」；仍停在 MFA 错误态
    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.path).toBe('/login')
    expect(container.querySelector('[data-testid="home-screen"]')).toBeNull()
    expect(container.textContent).not.toContain('已登录')
    expect(container.querySelector('[data-testid="mfa-step"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="login-error"]')?.textContent).toContain(
      '无法确认两步验证方式',
    )
    expect(container.querySelector('[data-testid="login-error"]')?.textContent).toContain('重试')
    // 通道未确认前不渲染验证码输入/完成验证
    expect(container.querySelector('[data-testid="mfa-code"]')).toBeNull()
    expect(container.querySelector('[data-testid="mfa-submit"]')).toBeNull()
    expect(getStatus).toHaveBeenCalledTimes(1)
    expect(verifyTotp).not.toHaveBeenCalled()

    // 重试：mfa/status 恢复 → 展示验证码表单，仍不导航
    container.querySelector<HTMLButtonElement>('[data-testid="mfa-status-retry"]')!.click()
    await waitFor(() => container.querySelector('[data-testid="mfa-code"]') !== null)
    expect(router.currentRoute.value.name).toBe('login')
    expect(container.querySelector('[data-testid="login-error"]')).toBeNull()
    expect(getStatus).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[data-testid="login-info"]')?.textContent).toContain('动态码')

    // 只有真正完成 MFA 验证才进入首页
    const codeInput = container.querySelector<HTMLInputElement>('[data-testid="mfa-code"]')!
    codeInput.value = '123456'
    codeInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    container.querySelector<HTMLButtonElement>('[data-testid="mfa-submit"]')!.click()
    await waitFor(() => router.currentRoute.value.name === 'home')

    expect(verifyTotp).toHaveBeenCalledWith('123456')
    // F3-R：轮换 AT 仍 mfaVerified=false，但本地 step-up 标记让路由守卫放行首页
    expect(container.querySelector('[data-testid="home-screen"]')).not.toBeNull()
    expect(mfaStepUpTracker.isVerified(sessionStore.getSession())).toBe(true)
  })

  it('mfa/status 成功但没有可用 TOTP 通道：同样 fail-closed 停在 MFA 错误态，不进首页', async () => {
    const session = createMfaPendingSession()
    vi.spyOn(otpApi, 'login').mockImplementation(async () => {
      sessionStore.setSession(session)
      return session
    })
    const getStatus = vi
      .spyOn(mfaApi, 'getStatus')
      .mockResolvedValue([{ type: 'totp', enabled: false }] as never)
    const verifyTotp = vi.spyOn(mfaApi, 'verifyTotp')

    const { container, router } = await mountLogin()
    await submitOtpLogin(container)

    await waitFor(() => container.querySelector('[data-testid="mfa-status-retry"]') !== null)

    expect(router.currentRoute.value.name).toBe('login')
    expect(container.querySelector('[data-testid="home-screen"]')).toBeNull()
    expect(container.querySelector('[data-testid="mfa-code"]')).toBeNull()
    expect(container.querySelector('[data-testid="login-error"]')?.textContent).toContain('TOTP')
    expect(getStatus).toHaveBeenCalledTimes(1)
    expect(verifyTotp).not.toHaveBeenCalled()
  })

  it('冷启动恢复：已持久化但 MFA 未验证的会话挂载登录页时恢复 MFA 步骤并探测；失败可退出重新登录', async () => {
    sessionStore.setSession(createMfaPendingSession())
    vi.spyOn(mfaApi, 'getStatus').mockRejectedValue(new Error('Failed to fetch'))
    const signout = vi.spyOn(sessionApi, 'signout').mockImplementation(async () => {
      sessionStore.clearAuthSession()
    })

    const { container, router } = await mountLogin()

    await waitFor(() => container.querySelector('[data-testid="mfa-status-retry"]') !== null)
    // 恢复的是 MFA 步骤，不是登录表单；也没有进首页
    expect(container.querySelector('[data-testid="mfa-step"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="login-submit"]')).toBeNull()
    expect(container.querySelector('[data-testid="home-screen"]')).toBeNull()
    expect(router.currentRoute.value.name).toBe('login')
    expect(container.querySelector('[data-testid="login-error"]')?.textContent).toContain(
      '无法确认两步验证方式',
    )

    // 错误态出口：撤会话并回到登录表单（避免被卡在 MFA 错误页）
    container.querySelector<HTMLButtonElement>('[data-testid="mfa-signout"]')!.click()
    await waitFor(() => container.querySelector('[data-testid="login-submit"]') !== null)

    expect(signout).toHaveBeenCalledTimes(1)
    expect(sessionStore.getSession()).toBeNull()
    expect(container.querySelector('[data-testid="mfa-step"]')).toBeNull()
    expect(container.querySelector('[data-testid="login-error"]')).toBeNull()
    expect(router.currentRoute.value.name).toBe('login')
  })

  it('step-up 标记：trusted=false 验证成功（轮换 AT 仍 mfaVerified=false）→ 进入首页，不被守卫弹回', async () => {
    const session = createMfaPendingSession('sid-trusted-false')
    vi.spyOn(otpApi, 'login').mockImplementation(async () => {
      sessionStore.setSession(session)
      return session
    })
    vi.spyOn(mfaApi, 'getStatus').mockResolvedValue([{ type: 'totp', enabled: true }] as never)
    const rotated = createRotatedSession('sid-trusted-false')
    vi.spyOn(mfaApi, 'verifyTotp').mockImplementation(async () => {
      sessionStore.setSession(rotated)
      return rotated
    })

    const { container, router } = await mountLogin()
    await submitOtpLogin(container)

    await waitFor(() => container.querySelector('[data-testid="mfa-code"]') !== null)
    const codeInput = container.querySelector<HTMLInputElement>('[data-testid="mfa-code"]')!
    codeInput.value = '123456'
    codeInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    container.querySelector<HTMLButtonElement>('[data-testid="mfa-submit"]')!.click()

    await waitFor(() => router.currentRoute.value.name === 'home')
    expect(router.currentRoute.value.name).toBe('home')
    expect(container.querySelector('[data-testid="home-screen"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="login-screen"]')).toBeNull()
    // 轮换 AT 的 mfaVerified 仍为 false（设备信任语义），守卫靠本地 step-up 标记放行
    expect(mfaStepUpTracker.isVerified(sessionStore.getSession())).toBe(true)
  })

  it('step-up 标记：已完成 step-up 的会话冷启动直接回首页（持久化标记，同 sid），不再要求重新 MFA', async () => {
    const session = createMfaPendingSession('sid-cold-verified')
    sessionStore.setSession(session)
    mfaStepUpTracker.markVerified(session)
    const getStatus = vi.spyOn(mfaApi, 'getStatus')

    const { container, router } = await mountLogin()

    await waitFor(
      () =>
        router.currentRoute.value.name === 'home' &&
        container.querySelector('[data-testid="home-screen"]') !== null,
    )
    expect(router.currentRoute.value.name).toBe('home')
    expect(container.querySelector('[data-testid="login-screen"]')).toBeNull()
    expect(getStatus).not.toHaveBeenCalled()
  })

  it('sign v3：无 MFA 登录先 ensure 登记再进首页；登记失败（非 fresh）→ 清会话留在登录页提示重登', async () => {
    // mfaSetup=false → 登录完成直接回首页（不走 MFA 步骤）；此时才应 ensure 登记。
    const session: StoredAuthSession = {
      accessToken: makeAccessToken({
        sid: 'sid-v3-login',
        realm: 'admin',
        userName: 'admin',
        userId: 'u1',
        mfaSetup: false,
      }),
      refreshToken: 'rt-1',
      sessionKey: 'sk-1',
      userName: 'admin',
    }
    vi.spyOn(otpApi, 'login').mockImplementation(async () => {
      sessionStore.setSession(session)
      return session
    })
    // 用真实失败语义模拟：ensure 失败时模块已清会话（fresh 登记失败 → 重登）。
    vi.spyOn(http, 'ensureSessionKeyAfterLogin').mockImplementation(async () => {
      sessionStore.clearAuthSession()
      throw new Error('register_not_fresh')
    })

    const { container, router } = await mountLogin()
    await submitOtpLogin(container)

    await waitFor(
      () =>
        container
          .querySelector('[data-testid="login-error"]')
          ?.textContent?.includes('会话安全初始化失败') === true,
    )
    expect(router.currentRoute.value.name).toBe('login')
    expect(container.querySelector('[data-testid="home-screen"]')).toBeNull()
    expect(sessionStore.getSession()).toBeNull()
    expect(http.ensureSessionKeyAfterLogin).toHaveBeenCalledTimes(1)

    // 重新登录成功（ensure 通过）才允许进首页。
    vi.spyOn(http, 'ensureSessionKeyAfterLogin').mockResolvedValue(undefined)
    await submitOtpLogin(container)
    await waitFor(() => router.currentRoute.value.name === 'home')
    expect(container.querySelector('[data-testid="home-screen"]')).not.toBeNull()
  })

  it('sign v3：MFA 场景首因子登录不登记（等待第二因子）；verify 成功后才 ensure 一次并进首页', async () => {
    const session = createMfaPendingSession('sid-v3-mfa')
    vi.spyOn(otpApi, 'login').mockImplementation(async () => {
      sessionStore.setSession(session)
      return session
    })
    vi.spyOn(mfaApi, 'getStatus').mockResolvedValue([{ type: 'totp', enabled: true }] as never)
    const rotated = createRotatedSession('sid-v3-mfa')
    vi.spyOn(mfaApi, 'verifyTotp').mockImplementation(async () => {
      sessionStore.setSession(rotated)
      return rotated
    })

    const { container, router } = await mountLogin()
    await submitOtpLogin(container)
    await waitFor(() => container.querySelector('[data-testid="mfa-code"]') !== null)
    // 第二因子尚未完成：不能提前登记（服务端 MFA 闸会拒）。
    expect(http.ensureSessionKeyAfterLogin).not.toHaveBeenCalled()

    const codeInput = container.querySelector<HTMLInputElement>('[data-testid="mfa-code"]')!
    codeInput.value = '123456'
    codeInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    container.querySelector<HTMLButtonElement>('[data-testid="mfa-submit"]')!.click()
    await waitFor(() => router.currentRoute.value.name === 'home')
    expect(http.ensureSessionKeyAfterLogin).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-testid="home-screen"]')).not.toBeNull()
  })
})

describe('登录页一次性原因 banner（40102 + revokeReason / 设备页退出）', () => {
  it('40102 + currentUserBanned → 展示原因（describeSessionEndNotice）；关闭后清除', async () => {
    rememberMobileSessionEndNotice({
      code: 40102,
      meta: { revokeReason: 'currentUserBanned' },
    })
    const { container } = await mountLogin()
    await waitFor(() => container.querySelector('[data-testid="login-notice"]') !== null)

    const notice = container.querySelector('[data-testid="login-notice"]')!
    expect(notice.textContent).toContain('账号已被禁用')
    expect(notice.textContent).toContain('账号已被禁用，请联系管理员。')
    // 已展示 → pending 已清空（一次性；不写 URL / 不落盘）。
    expect(peekMobileSessionEndNotice()).toBeNull()

    container.querySelector<HTMLButtonElement>('[data-testid="login-notice-dismiss"]')!.click()
    await flushPromises()
    expect(container.querySelector('[data-testid="login-notice"]')).toBeNull()
  })

  it('设备页「退出登录」回登录页：展示 resolver 设备页原因；device notice 只消费一次', async () => {
    rememberMobileDeviceLoginNotice('locked')
    const { container } = await mountLogin()
    await waitFor(() => container.querySelector('[data-testid="login-notice"]') !== null)

    const notice = container.querySelector('[data-testid="login-notice"]')!
    expect(notice.textContent).toContain('设备已被锁定')
    expect(notice.textContent).toContain('解锁后可重新检测并继续使用')
    expect(consumeMobileDeviceLoginNotice()).toBeNull()
  })

  it('晚到的会话终态原因（onSessionCleared 导航先于记录）也能在已挂载的登录页展示', async () => {
    const { container } = await mountLogin()
    expect(container.querySelector('[data-testid="login-notice"]')).toBeNull()

    rememberMobileSessionEndNotice({ code: 40102, meta: { revokeReason: 'versionUpgrade' } })
    await nextTick()
    await flushPromises()

    await waitFor(() => container.querySelector('[data-testid="login-notice"]') !== null)
    expect(container.querySelector('[data-testid="login-notice"]')!.textContent).toContain(
      '系统已升级',
    )
    expect(peekMobileSessionEndNotice()).toBeNull()
  })
})

describe('登录页占位符口径（P2-2：不展示示例手机号 / 邮箱）', () => {
  it('手机号输入框用「请输入手机号」、邮箱用「请输入邮箱」；40102 banner 同屏也不再出现 13800138000', async () => {
    rememberMobileSessionEndNotice({
      code: 40102,
      meta: { revokeReason: 'userKickOther' },
    })
    const { container } = await mountLogin()
    await waitFor(() => container.querySelector('[data-testid="login-notice"]') !== null)

    const identifier = container.querySelector<HTMLInputElement>('input[autocomplete="username"]')!
    expect(identifier.placeholder).toBe('请输入手机号')
    expect(identifier.placeholder).not.toMatch(/\d{11}/)
    // 与 miniapp 同口径：占位只描述字段，不预填/示例任何号码或邮箱。
    expect(container.innerHTML).not.toContain('13800138000')
    expect(container.innerHTML).not.toContain('name@example.com')

    const emailTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (button) => button.textContent?.includes('邮箱验证码') === true,
    )
    expect(emailTab).toBeDefined()
    emailTab!.click()
    await nextTick()
    await flushPromises()

    const emailInput = container.querySelector<HTMLInputElement>('input[autocomplete="username"]')!
    expect(emailInput.placeholder).toBe('请输入邮箱')
    expect(emailInput.placeholder).not.toContain('@')
  })
})

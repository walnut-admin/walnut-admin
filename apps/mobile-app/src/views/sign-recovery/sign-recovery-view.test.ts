// @vitest-environment jsdom
import type { App } from 'vue'
import type { Router } from 'vue-router'
import { SecurityRoutes } from '@walnut/contract'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { http, sessionApi, sessionStore } from '@/api'
import { resetMobileSignRecoveryForTests, showMobileSignRecovery } from '@/http/business/flows'
import { FetchHttpError } from '@/http/errors'
import { sessionStorageReady } from '@/http/http'
import SignRecoveryView from './index.vue'

/**
 * R2-B 恢复页（mobile-app）真实组件 + 路由测试：
 * - 直接进入 → 先尝试 `reset {}`；40119 → 切到内联 MFA；
 * - 输入 TOTP → `resetSignKey({method:'mfa',credential})` → 成功态；
 * - 错码留在页面可重试、绝不伪造成功；
 * - 无可用 MFA → 只能「退出并重新登录」（signout + 回登录页）。
 */

async function flushPromises(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
  await nextTick()
}

let mountedApp: App | null = null
let mountedContainer: HTMLElement | null = null

async function mountRecovery(): Promise<{ container: HTMLElement; router: Router }> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/sign-recovery', name: 'sign-recovery', component: SignRecoveryView },
      {
        path: '/login',
        name: 'login',
        component: { render: () => h('div', { 'data-testid': 'login-stub' }, 'login') },
      },
      {
        path: '/home',
        name: 'home',
        component: { render: () => h('div', { 'data-testid': 'home-stub' }, 'home') },
      },
    ],
  })
  await router.push('/sign-recovery')
  await router.isReady()

  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp(SignRecoveryView)
  app.use(router)
  app.mount(container)

  mountedApp = app
  mountedContainer = container
  await flushPromises()
  return { container, router }
}

function setInput(container: HTMLElement, testId: string, value: string): void {
  const input = container.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeAll(async () => {
  await sessionStorageReady
})

beforeEach(() => {
  localStorage.clear()
  sessionStore.clearAuthSession()
  resetMobileSignRecoveryForTests()
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = null
  mountedContainer?.remove()
  mountedContainer = null
  sessionStore.clearAuthSession()
  resetMobileSignRecoveryForTests()
  vi.restoreAllMocks()
})

describe('r2-B 旧签名密钥恢复页（mobile-app）', () => {
  it('直接进入（无恢复记录）：先申请 reset {} → 成功显示完成态，可回首页', async () => {
    const resetSignKey = vi.spyOn(http, 'resetSignKey').mockResolvedValue({
      aesKey: 'aes-key',
      hkdfInfo: 'walnut-admin-api-sign-v1',
    })
    const { container, router } = await mountRecovery()

    expect(container.querySelector('[data-testid="sign-recovery-attempt"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="sign-recovery-code"]')).toBeNull()
    expect(container.querySelector('[data-testid="sign-recovery-done"]')).toBeNull()

    container.querySelector<HTMLButtonElement>('[data-testid="sign-recovery-attempt"]')!.click()
    await flushPromises()

    expect(resetSignKey).toHaveBeenCalledTimes(1)
    expect(resetSignKey).toHaveBeenCalledWith({})
    expect(container.querySelector('[data-testid="sign-recovery-done"]')?.textContent).toContain(
      '已安全重置',
    )
    expect(container.querySelector('[data-testid="sign-recovery-attempt"]')).toBeNull()

    container.querySelector<HTMLButtonElement>('[data-testid="sign-recovery-home"]')!.click()
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('home')
  })

  it('直接尝试得到 40119 → 切换内联 MFA 表单；输入动态码提交 → resetSignKey({method,credential}) 成功', async () => {
    const resetSignKey = vi
      .spyOn(http, 'resetSignKey')
      .mockRejectedValueOnce(
        new FetchHttpError(40119, '敏感操作需要确认', {
          kind: 'step-up',
          path: SecurityRoutes.SIGN_RESET,
          meta: { availableMethods: ['mfa'], preferredMethod: 'mfa' },
        }),
      )
      .mockResolvedValueOnce({ aesKey: 'aes-key', hkdfInfo: 'walnut-admin-api-sign-v1' })
    const { container } = await mountRecovery()

    container.querySelector<HTMLButtonElement>('[data-testid="sign-recovery-attempt"]')!.click()
    await flushPromises()

    expect(resetSignKey).toHaveBeenNthCalledWith(1, {})
    expect(container.querySelector('[data-testid="sign-recovery-code"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="sign-recovery-error"]')?.textContent).toContain(
      'MFA',
    )
    const verify = container.querySelector<HTMLButtonElement>(
      '[data-testid="sign-recovery-verify"]',
    )!
    expect(verify.disabled).toBe(true)

    setInput(container, 'sign-recovery-code', '123456')
    await nextTick()
    expect(verify.disabled).toBe(false)
    verify.click()
    await flushPromises()

    expect(resetSignKey).toHaveBeenNthCalledWith(2, { method: 'mfa', credential: '123456' })
    expect(container.querySelector('[data-testid="sign-recovery-done"]')?.textContent).toContain(
      '已安全重置',
    )
    expect(container.querySelector('[data-testid="sign-recovery-error"]')).toBeNull()
  })

  it('内联 MFA 错码（40000）：留在本页显示可操作错误、不显示成功；再次输入可重试成功', async () => {
    showMobileSignRecovery({
      reason: 'step-up-required',
      availableMethods: ['mfa'],
      code: 40119,
    })
    const resetSignKey = vi
      .spyOn(http, 'resetSignKey')
      .mockRejectedValueOnce(
        new FetchHttpError(40000, '验证码错误', { path: SecurityRoutes.SIGN_RESET }),
      )
      .mockResolvedValueOnce({ aesKey: 'aes-key', hkdfInfo: 'walnut-admin-api-sign-v1' })
    const { container } = await mountRecovery()

    setInput(container, 'sign-recovery-code', '000000')
    await nextTick()
    container.querySelector<HTMLButtonElement>('[data-testid="sign-recovery-verify"]')!.click()
    await flushPromises()

    expect(container.querySelector('[data-testid="sign-recovery-done"]')).toBeNull()
    expect(container.querySelector('[data-testid="sign-recovery-error"]')?.textContent).toContain(
      '验证码不正确',
    )
    expect(container.querySelector('[data-testid="sign-recovery-code"]')).not.toBeNull()

    setInput(container, 'sign-recovery-code', '123456')
    await nextTick()
    container.querySelector<HTMLButtonElement>('[data-testid="sign-recovery-verify"]')!.click()
    await flushPromises()
    expect(resetSignKey).toHaveBeenNthCalledWith(2, { method: 'mfa', credential: '123456' })
    expect(container.querySelector('[data-testid="sign-recovery-done"]')).not.toBeNull()
  })

  it('无可用 MFA（40000 无方式）：只展示重新登录；退出并重新登录 → signout + 回登录页', async () => {
    showMobileSignRecovery({
      reason: 'no-verify-method',
      availableMethods: [],
      code: 40000,
    })
    sessionStore.setSession({
      accessToken: 'at-1',
      refreshToken: 'rt-1',
      sessionKey: 'sk-1',
      userName: 'tester',
    })
    const signout = vi.spyOn(sessionApi, 'signout').mockImplementation(async () => {
      sessionStore.clearAuthSession()
    })
    const resetSignKey = vi.spyOn(http, 'resetSignKey')
    const { container, router } = await mountRecovery()

    expect(container.querySelector('[data-testid="sign-recovery-code"]')).toBeNull()
    expect(container.querySelector('[data-testid="sign-recovery-attempt"]')).toBeNull()
    expect(
      container.querySelector('[data-testid="sign-recovery-relogin-hint"]')?.textContent,
    ).toContain('没有可用的 MFA 方式')

    container.querySelector<HTMLButtonElement>('[data-testid="sign-recovery-relogin"]')!.click()
    await flushPromises()

    expect(resetSignKey).not.toHaveBeenCalled()
    expect(signout).toHaveBeenCalledTimes(1)
    expect(sessionStore.getSession()).toBeNull()
    expect(router.currentRoute.value.name).toBe('login')
  })

  it('40119 但可用方式不含 mfa → 不展示 TOTP 输入，只走重新登录', async () => {
    showMobileSignRecovery({
      reason: 'step-up-required',
      availableMethods: ['sms', 'email'],
      code: 40119,
    })
    const { container } = await mountRecovery()
    expect(container.querySelector('[data-testid="sign-recovery-code"]')).toBeNull()
    expect(container.querySelector('[data-testid="sign-recovery-relogin"]')).not.toBeNull()
  })
})

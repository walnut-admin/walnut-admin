// @vitest-environment jsdom
import type { App } from 'vue'
import type { Router } from 'vue-router'
import type { MobileProfile } from '@/api/profile'
import { SecurityRoutes } from '@walnut/contract'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { profileApi, sessionStore } from '@/api'
import { SignKeyResetRequiredError } from '@/crypto/sign-recovery'
import { FetchHttpError } from '@/http/errors'
import { sessionStorageReady } from '@/http/http'
import ProfileView from './index.vue'

const PROFILE = {
  id: 'user-1',
  userName: 'tester',
  nickName: 'Tester',
  description: 'hello',
  age: 28,
  avatar: null,
} as unknown as MobileProfile

async function flushPromises(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
  await nextTick()
}

function seedSession(): void {
  sessionStore.setSession({
    accessToken: 'test-access-token',
    refreshToken: 'rt-1',
    sessionKey: 'sk-1',
    userName: 'tester',
  })
}

let mountedApp: App | null = null
let mountedContainer: HTMLElement | null = null

async function mountProfile(): Promise<{ container: HTMLElement; router: Router }> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/profile', name: 'profile', component: ProfileView },
      { path: '/login', name: 'login', component: { render: () => h('div') } },
      { path: '/home', name: 'home', component: { render: () => h('div') } },
      {
        path: '/sign-recovery',
        name: 'sign-recovery',
        component: { render: () => h('div', { 'data-testid': 'sign-recovery-stub' }) },
      },
    ],
  })
  await router.push('/profile')
  await router.isReady()

  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp(ProfileView)
  app.use(router)
  app.mount(container)

  mountedApp = app
  mountedContainer = container
  await flushPromises()
  return { container, router }
}

beforeAll(async () => {
  await sessionStorageReady
})

beforeEach(() => {
  localStorage.clear()
  sessionStore.clearAuthSession()
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = null
  mountedContainer?.remove()
  mountedContainer = null
  sessionStore.clearAuthSession()
})

describe('个人资料页（profile）', () => {
  it('读取失败且会话已失效：跳转登录页，不留资料页', async () => {
    seedSession()
    let rejectLoad: ((reason?: unknown) => void) | undefined
    vi.spyOn(profileApi, 'getProfile').mockImplementation(
      () =>
        new Promise<MobileProfile>((_, reject) => {
          rejectLoad = reject
        }),
    )
    const updateProfile = vi.spyOn(profileApi, 'updateProfile')

    const { container, router } = await mountProfile()
    expect(container.querySelector('[data-testid="profile-loading"]')).not.toBeNull()

    sessionStore.clearAuthSession()
    rejectLoad?.(new Error('session expired'))
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('login')
    expect(updateProfile).not.toHaveBeenCalled()
  })

  it('加载失败：保存禁用且不发 PUT；点击重新加载后恢复表单', async () => {
    seedSession()
    const getProfile = vi
      .spyOn(profileApi, 'getProfile')
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(PROFILE)
    const updateProfile = vi.spyOn(profileApi, 'updateProfile')

    const { container } = await mountProfile()

    expect(container.querySelector('[data-testid="profile-not-loaded"]')).not.toBeNull()
    expect(container.textContent).toContain('network down')
    const save = container.querySelector<HTMLButtonElement>('[data-testid="profile-save"]')!
    expect(save.disabled).toBe(true)
    save.click()
    await flushPromises()
    expect(updateProfile).not.toHaveBeenCalled()

    const retry = container.querySelector<HTMLButtonElement>('[data-testid="profile-retry"]')!
    expect(retry).not.toBeNull()
    retry.click()
    await flushPromises()

    expect(getProfile).toHaveBeenCalledTimes(2)
    expect(
      container.querySelector<HTMLInputElement>('[data-testid="profile-nickname"]')?.value,
    ).toBe('Tester')
    expect(
      container.querySelector<HTMLButtonElement>('[data-testid="profile-save"]')?.disabled,
    ).toBe(true)
  })

  it('dirty 状态：未改动不能保存；编辑后可保存并提交更新载荷', async () => {
    seedSession()
    vi.spyOn(profileApi, 'getProfile').mockResolvedValue(PROFILE)
    const updateProfile = vi
      .spyOn(profileApi, 'updateProfile')
      .mockResolvedValue({ ...PROFILE, nickName: 'Alicia' })

    const { container } = await mountProfile()

    const save = container.querySelector<HTMLButtonElement>('[data-testid="profile-save"]')!
    expect(save.disabled).toBe(true)

    const nickname = container.querySelector<HTMLInputElement>('[data-testid="profile-nickname"]')!
    nickname.value = 'Alicia'
    nickname.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    expect(save.disabled).toBe(false)
    save.click()
    await flushPromises()

    expect(updateProfile).toHaveBeenCalledWith({
      nickName: 'Alicia',
      description: 'hello',
      avatar: null,
      age: 28,
    })
    expect(container.textContent).toContain('个人资料已更新')
    expect(save.disabled).toBe(true)
  })

  it('设备签名密钥卡片：点击「安全重置本设备密钥」进入 /sign-recovery 恢复页', async () => {
    seedSession()
    vi.spyOn(profileApi, 'getProfile').mockResolvedValue(PROFILE)

    const { container, router } = await mountProfile()
    expect(container.querySelector('[data-testid="sign-key-card"]')).not.toBeNull()
    const entry = container.querySelector<HTMLButtonElement>(
      '[data-testid="sign-key-recovery-entry"]',
    )
    expect(entry).not.toBeNull()
    entry!.click()
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('sign-recovery')
  })

  it('资料加载失败于「本机签名密钥需重置」：显示明确恢复文案与入口，不显示泛化错误', async () => {
    seedSession()
    vi.spyOn(profileApi, 'getProfile').mockRejectedValue(
      new SignKeyResetRequiredError({
        reason: 'step-up-required',
        availableMethods: ['mfa'],
        code: 40119,
      }),
    )

    const { container, router } = await mountProfile()
    const errorText = container.querySelector('[data-testid="profile-error"]')?.textContent ?? ''
    expect(errorText).toContain('设备签名密钥')
    expect(errorText).not.toContain('个人资料')
    const entry = container.querySelector<HTMLButtonElement>(
      '[data-testid="profile-sign-recovery-entry"]',
    )
    expect(entry).not.toBeNull()
    entry!.click()
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('sign-recovery')
  })

  it('资料保存失败于 reset 40119（path=/security/sign/reset）：同样给明确恢复入口', async () => {
    seedSession()
    vi.spyOn(profileApi, 'getProfile').mockResolvedValue(PROFILE)
    vi.spyOn(profileApi, 'updateProfile').mockRejectedValue(
      new FetchHttpError(40119, '敏感操作需要确认', {
        kind: 'step-up',
        path: SecurityRoutes.SIGN_RESET,
        meta: { availableMethods: ['mfa'] },
      }),
    )

    const { container } = await mountProfile()
    const nickname = container.querySelector<HTMLInputElement>('[data-testid="profile-nickname"]')!
    nickname.value = 'Alicia'
    nickname.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    container.querySelector<HTMLButtonElement>('[data-testid="profile-save"]')!.click()
    await flushPromises()

    expect(container.querySelector('[data-testid="profile-error"]')?.textContent).toContain(
      '设备签名密钥',
    )
    expect(container.querySelector('[data-testid="profile-sign-recovery-entry"]')).not.toBeNull()
  })

  it('校验与头像预览：非法字段阻断保存；合法地址显示预览，加载失败回落首字母', async () => {
    seedSession()
    vi.spyOn(profileApi, 'getProfile').mockResolvedValue(PROFILE)
    const updateProfile = vi.spyOn(profileApi, 'updateProfile')

    const { container } = await mountProfile()

    const age = container.querySelector<HTMLInputElement>('[data-testid="profile-age"]')!
    const avatar = container.querySelector<HTMLInputElement>('[data-testid="profile-avatar"]')!
    expect(age.getAttribute('placeholder')).toBe('可选 1-150')
    age.value = '999'
    age.dispatchEvent(new Event('input', { bubbles: true }))
    avatar.value = 'javascript:alert(1)'
    avatar.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    const save = container.querySelector<HTMLButtonElement>('[data-testid="profile-save"]')!
    expect(save.disabled).toBe(false)
    save.click()
    await flushPromises()

    expect(updateProfile).not.toHaveBeenCalled()
    expect(container.textContent).toContain('年龄需为 1-150 的整数，可留空')
    expect(container.textContent).toContain('头像需为 http(s) 链接或站内相对路径')

    avatar.value = 'https://cdn.example/avatar.png'
    avatar.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    const preview = container.querySelector<HTMLImageElement>('[data-testid="avatar-preview"]')
    expect(preview).not.toBeNull()
    expect(preview?.getAttribute('src')).toBe('https://cdn.example/avatar.png')
    expect(container.querySelector('[data-testid="avatar-fallback"]')).toBeNull()

    preview?.dispatchEvent(new Event('error'))
    await nextTick()

    expect(container.querySelector('[data-testid="avatar-preview"]')).toBeNull()
    expect(container.querySelector('[data-testid="avatar-fallback"]')).not.toBeNull()
    expect(container.textContent).toContain('头像预览加载失败，请检查地址是否可访问。')
  })
})

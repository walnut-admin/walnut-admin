// @vitest-environment jsdom
import type { App } from 'vue'
import type { MobileProfile } from '@/api/profile'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from 'vue'
import { createMemoryHistory } from 'vue-router'
import { profileApi, sessionStore } from '@/api'
import AppView from '@/App.vue'
import { sessionStorageReady } from '@/http/http'
import { createMobileRouter } from './index'

const PROFILE = {
  id: 'user-1',
  userName: 'tester',
  nickName: 'Tester',
  description: '',
  age: null,
  avatar: null,
} as unknown as MobileProfile

function seedSession(): void {
  sessionStore.setSession({
    accessToken: 'test-access-token',
    refreshToken: 'rt-1',
    sessionKey: 'sk-1',
    userName: 'tester',
  })
}

async function flushPromises(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await Promise.resolve()
}

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error('waitFor timed out')
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

let mountedApp: App | null = null
let mountedContainer: HTMLElement | null = null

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

describe('移动端路由守卫（/profile）', () => {
  it('未登录访问 /profile：重定向登录页', async () => {
    const router = createMobileRouter(createMemoryHistory())
    await router.push('/profile')
    await router.isReady()

    expect(router.currentRoute.value.name).toBe('login')
  })

  it('已登录访问 /profile：放行资料页', async () => {
    seedSession()
    const router = createMobileRouter(createMemoryHistory())
    await router.push('/profile')
    await router.isReady()

    expect(router.currentRoute.value.name).toBe('profile')
    expect(router.currentRoute.value.path).toBe('/profile')
  })

  it('已登录访问 /login：重定向首页', async () => {
    seedSession()
    const router = createMobileRouter(createMemoryHistory())
    await router.push('/login')
    await router.isReady()

    expect(router.currentRoute.value.name).toBe('home')
  })

  it('首页「个人资料」入口：点击后进入 /profile 并加载资料', async () => {
    seedSession()
    const getProfile = vi.spyOn(profileApi, 'getProfile').mockResolvedValue(PROFILE)
    const router = createMobileRouter(createMemoryHistory())
    await router.push('/home')
    await router.isReady()

    const container = document.createElement('div')
    document.body.appendChild(container)
    const app = createApp(AppView)
    app.use(router)
    app.mount(container)
    mountedApp = app
    mountedContainer = container

    await flushPromises()
    await waitFor(() => container.querySelector('[data-testid="home-screen"]') !== null)

    const entry = container.querySelector<HTMLButtonElement>('[data-testid="profile-entry"]')!
    expect(entry).not.toBeNull()
    entry.click()

    await waitFor(() => router.currentRoute.value.name === 'profile')
    await waitFor(() => container.querySelector('[data-testid="profile-screen"]') !== null)

    expect(
      container.querySelector<HTMLInputElement>('[data-testid="profile-nickname"]')?.value,
    ).toBe('Tester')
    expect(getProfile).toHaveBeenCalledTimes(1)
  })
})

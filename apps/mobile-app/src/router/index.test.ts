// @vitest-environment jsdom
import type { App } from 'vue'
import type { MobileProfile } from '@/api/profile'
import type { StoredAuthSession } from '@/session/session'
import { Buffer } from 'node:buffer'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from 'vue'
import { createMemoryHistory } from 'vue-router'
import { profileApi, sessionStore } from '@/api'
import AppView from '@/App.vue'
import { sessionStorageReady } from '@/http/http'
import { MFA_STEP_UP_STORAGE_KEY, mfaStepUpTracker } from '@/session/mfa-step-up'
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

function makeAccessToken(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({
    userName: 'admin',
    userId: 'u1',
    realm: 'admin',
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...payload,
  })}.sig`
}

/** 已建立会话但 AT 仍声明需要 MFA（mfaSetup=true, mfaVerified=false）。 */
function seedMfaPendingSession(options: { sid?: string; exp?: number } = {}): StoredAuthSession {
  const session = {
    accessToken: makeAccessToken({
      sid: options.sid ?? 'sid-mfa-1',
      mfaSetup: true,
      mfaVerified: false,
      ...(options.exp !== undefined ? { exp: options.exp } : {}),
    }),
    refreshToken: 'rt-1',
    sessionKey: 'sk-1',
    userName: 'admin',
  }
  sessionStore.setSession(session)
  return session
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
  mfaStepUpTracker.clear()
  sessionStore.clearAuthSession()
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = null
  mountedContainer?.remove()
  mountedContainer = null
  mfaStepUpTracker.clear()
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

  it('设备页（device-blocked / device-locked）无会话也可到达，不被守卫送回登录页（防循环）', async () => {
    for (const path of ['/device-blocked', '/device-locked']) {
      const router = createMobileRouter(createMemoryHistory())
      await router.push(path)
      await router.isReady()
      expect(router.currentRoute.value.name, path).toBe(path.slice(1))
      expect(router.currentRoute.value.path, path).toBe(path)
    }
  })

  it('设备页已登录 / MFA pending 会话同样直达（不被登录页 ↔ 首页重定向干扰）', async () => {
    seedMfaPendingSession()
    const router = createMobileRouter(createMemoryHistory())
    await router.push('/device-locked')
    await router.isReady()
    expect(router.currentRoute.value.name).toBe('device-locked')
  })

  it('40114/40115 落点 login?step=mfa：已登录会话放行登录页（不重定向首页）；普通 /login 仍回首页', async () => {
    seedSession()
    const mfaRouter = createMobileRouter(createMemoryHistory())
    await mfaRouter.push({ name: 'login', query: { step: 'mfa' } })
    await mfaRouter.isReady()
    expect(mfaRouter.currentRoute.value.name).toBe('login')
    expect(mfaRouter.currentRoute.value.query.step).toBe('mfa')

    const plainRouter = createMobileRouter(createMemoryHistory())
    await plainRouter.push('/login')
    await plainRouter.isReady()
    expect(plainRouter.currentRoute.value.name).toBe('home')
  })

  it('mfa pending 会话访问 /home → 重定向 login?step=mfa（登录页据此恢复 MFA 步骤）', async () => {
    seedMfaPendingSession()
    const router = createMobileRouter(createMemoryHistory())
    await router.push('/home')
    await router.isReady()
    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.query.step).toBe('mfa')
  })

  it('未完成 MFA 的会话访问 /home 或 /profile：送回登录页（首页不得显示已登录）', async () => {
    seedMfaPendingSession()
    for (const path of ['/home', '/profile']) {
      const router = createMobileRouter(createMemoryHistory())
      await router.push(path)
      await router.isReady()
      expect(router.currentRoute.value.name).toBe('login')
    }
  })

  it('未完成 MFA 的会话访问 /login：放行（登录页负责恢复 MFA 步骤）', async () => {
    seedMfaPendingSession()
    const router = createMobileRouter(createMemoryHistory())
    await router.push('/login')
    await router.isReady()

    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.path).toBe('/login')
  })

  it('step-up 标记：trusted=false 验证成功（AT 仍 mfaVerified=false）凭本地标记放行首页/资料页与刷新', async () => {
    const session = seedMfaPendingSession({ sid: 'sid-stepup' })
    mfaStepUpTracker.markVerified(session)

    for (const path of ['/home', '/profile']) {
      const router = createMobileRouter(createMemoryHistory())
      await router.push(path)
      await router.isReady()
      expect(router.currentRoute.value.name).toBe(path === '/home' ? 'home' : 'profile')
    }

    // 已 step-up 的会话访问 /login：按已登录处理回首页
    const loginRouter = createMobileRouter(createMemoryHistory())
    await loginRouter.push('/login')
    await loginRouter.isReady()
    expect(loginRouter.currentRoute.value.name).toBe('home')

    // refresh 轮换 AT（同 sid、mfaVerified 仍 false）不改变 sid，原标记继续有效
    sessionStore.setSession({
      ...session,
      accessToken: makeAccessToken({
        sid: 'sid-stepup',
        mfaSetup: true,
        mfaVerified: false,
        iat: Math.floor(Date.now() / 1000),
      }),
    })
    const refreshedRouter = createMobileRouter(createMemoryHistory())
    await refreshedRouter.push('/home')
    await refreshedRouter.isReady()
    expect(refreshedRouter.currentRoute.value.name).toBe('home')
  })

  it('step-up 标记：无标记 / 过期 / 已清除 / sid 不匹配的 pending-MFA 会话仍被守门送回登录页', async () => {
    // 1) 冷启动未验证：无标记
    seedMfaPendingSession({ sid: 'sid-guard' })
    let router = createMobileRouter(createMemoryHistory())
    await router.push('/home')
    await router.isReady()
    expect(router.currentRoute.value.name).toBe('login')

    // 2) 标记过期（服务端 verified 缓存同 TTL 语义）
    localStorage.setItem(
      MFA_STEP_UP_STORAGE_KEY,
      JSON.stringify({ sid: 'sid-guard', expiresAt: Date.now() - 1 }),
    )
    router = createMobileRouter(createMemoryHistory())
    await router.push('/profile')
    await router.isReady()
    expect(router.currentRoute.value.name).toBe('login')

    // 3) 标记被清除（登出 / 清会话）
    mfaStepUpTracker.clear()
    router = createMobileRouter(createMemoryHistory())
    await router.push('/home')
    await router.isReady()
    expect(router.currentRoute.value.name).toBe('login')

    // 4) 标记属于另一个 sid：当前会话不能借用
    const other = seedMfaPendingSession({ sid: 'sid-other' })
    mfaStepUpTracker.markVerified(other)
    seedMfaPendingSession({ sid: 'sid-guard' })
    router = createMobileRouter(createMemoryHistory())
    await router.push('/home')
    await router.isReady()
    expect(router.currentRoute.value.name).toBe('login')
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

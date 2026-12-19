// @vitest-environment jsdom
import type { App } from 'vue'
import type { AppLockState } from './state'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { appLock } from '@/app-lock'
import AppView from '@/App.vue'
import { createInitialAppLockState } from './state'
import { enabledBiometricStatus } from './test-helpers'

/**
 * App.vue 顶层门禁测试：锁屏盖住 RouterView 时 `/home` 组件根本不会 mount
 * （即不会提前跑 sessionApi.restore / refresh 等业务副作用）。
 * isolate:false 下 vi.mock 不是文件私有的；这里改为对真实 appLock 单例做 spy，
 * 避免其它文件先 import 真实模块后 mock 失效（CI 顺序相关 flake）。
 */

const mocks = vi.hoisted(() => ({
  state: { gate: 'disabled' } as Record<string, unknown>,
  verify: vi.fn(async () => ({ ok: true })),
  useAnotherWay: vi.fn(async () => undefined),
  retryAfterBlock: vi.fn(async () => ({ ok: false, reason: 'LOCKOUT' })),
}))

function makeState(overrides: Partial<AppLockState> = {}): AppLockState {
  return {
    ...createInitialAppLockState(),
    initialized: true,
    hasSession: true,
    enabled: true,
    unlocked: false,
    status: enabledBiometricStatus(),
    gate: 'locked',
    ...overrides,
  }
}

let mountedApp: App | null = null
let container: HTMLElement | null = null
let homeMounts = 0

const HomeStub = defineComponent({
  name: 'HomeStub',
  setup() {
    homeMounts += 1
    return () => h('div', { 'data-testid': 'home-stub' }, 'home')
  },
})

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
  await nextTick()
}

async function mountGate(state: AppLockState, path = '/home'): Promise<void> {
  mocks.state = reactive(state) as unknown as Record<string, unknown>
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/home' },
      { path: '/home', name: 'home', component: HomeStub },
      { path: '/login', name: 'login', component: { render: () => h('div', 'login') } },
    ],
  })
  await router.push(path)
  await router.isReady()

  container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp(AppView)
  app.use(router)
  app.mount(container)
  mountedApp = app
  await flush()
}

function reactiveState(): AppLockState {
  return mocks.state as unknown as AppLockState
}

beforeEach(() => {
  homeMounts = 0
  mocks.state = { gate: 'disabled' }
  mocks.verify.mockClear()
  mocks.useAnotherWay.mockClear()
  mocks.retryAfterBlock.mockClear()
  vi.spyOn(appLock, 'state', 'get').mockImplementation(() => mocks.state as unknown as AppLockState)
  vi.spyOn(appLock, 'verify').mockImplementation(mocks.verify as never)
  vi.spyOn(appLock, 'useAnotherWay').mockImplementation(mocks.useAnotherWay as never)
  vi.spyOn(appLock, 'retryAfterBlock').mockImplementation(mocks.retryAfterBlock as never)
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = null
  container?.remove()
  container = null
  vi.restoreAllMocks()
})

describe('app 顶层指纹门禁（App.vue）', () => {
  it('冷启动 locked：只渲染锁屏，/home 不 mount；自动弹一次系统验证', async () => {
    await mountGate(makeState())

    expect(container!.querySelector('[data-testid="lock-screen"]')).not.toBeNull()
    expect(container!.querySelector('[data-testid="home-stub"]')).toBeNull()
    expect(homeMounts).toBe(0)
    // 自动弹窗延迟 ~350ms（等 Activity 真正 resume，避免 FragmentManager state saved 静默失败）。
    expect(mocks.verify).toHaveBeenCalledTimes(0)
    await new Promise((resolve) => setTimeout(resolve, 450))
    await flush()
    expect(mocks.verify).toHaveBeenCalledTimes(1)
    expect(container!.textContent).toContain('指纹解锁')
  })

  it('解锁后 gate=unlocked：锁屏消失并首次 mount /home', async () => {
    await mountGate(makeState())
    expect(homeMounts).toBe(0)

    Object.assign(reactiveState(), { unlocked: true, gate: 'unlocked' })
    await flush()

    expect(container!.querySelector('[data-testid="lock-screen"]')).toBeNull()
    expect(container!.querySelector('[data-testid="home-stub"]')).not.toBeNull()
    expect(homeMounts).toBe(1)
  })

  it('已解锁状态直接进入：不显示锁屏、不自动 verify', async () => {
    await mountGate(makeState({ unlocked: true, gate: 'unlocked' }))

    expect(container!.querySelector('[data-testid="lock-screen"]')).toBeNull()
    expect(homeMounts).toBe(1)
    expect(mocks.verify).not.toHaveBeenCalled()
  })

  it('blocked（指纹被清空）：不自动弹 prompt，显示原因；「其他方式登录」走恢复', async () => {
    await mountGate(
      makeState({
        unlocked: false,
        gate: 'blocked',
        block: { reason: 'not_enrolled', source: 'status' },
      }),
    )

    expect(container!.querySelector('[data-testid="home-stub"]')).toBeNull()
    expect(homeMounts).toBe(0)
    expect(mocks.verify).not.toHaveBeenCalled()
    expect(container!.textContent).toContain('系统指纹已不可用')
    expect(container!.querySelector('[data-testid="lock-message"]')).not.toBeNull()

    container!.querySelector<HTMLButtonElement>('[data-testid="lock-use-another-way"]')!.click()
    await flush()
    expect(mocks.useAnotherWay).toHaveBeenCalledTimes(1)
  })

  it('lockout：显示阻塞与重试；点击重试调用 retryAfterBlock', async () => {
    await mountGate(
      makeState({
        unlocked: false,
        gate: 'blocked',
        block: { reason: 'lockout', source: 'prompt' },
        lastReason: 'LOCKOUT',
      }),
    )

    expect(homeMounts).toBe(0)
    const retry = container!.querySelector<HTMLButtonElement>('[data-testid="lock-retry"]')
    expect(retry).not.toBeNull()
    retry!.click()
    await flush()
    expect(mocks.retryAfterBlock).toHaveBeenCalledTimes(1)
    expect(container!.textContent).toContain('指纹暂时被锁定')
  })

  it('恢复期（recovering）：继续盖住业务 UI，只显示「正在返回登录页」，不露操作按钮', async () => {
    await mountGate(
      makeState({
        gate: 'blocked',
        recovering: true,
        enabled: false,
        hasSession: false,
        block: null,
      }),
    )

    expect(homeMounts).toBe(0)
    expect(container!.querySelector('[data-testid="lock-recovering"]')).not.toBeNull()
    expect(container!.querySelector('[data-testid="lock-use-another-way"]')).toBeNull()
    expect(container!.querySelector('[data-testid="lock-retry"]')).toBeNull()
  })

  it('未启用指纹锁（默认）：行为与原来一致，直接渲染 RouterView', async () => {
    await mountGate(
      makeState({ enabled: false, gate: 'disabled', unlocked: false, hasSession: true }),
    )
    expect(container!.querySelector('[data-testid="lock-screen"]')).toBeNull()
    expect(homeMounts).toBe(1)
    expect(mocks.verify).not.toHaveBeenCalled()
  })
})

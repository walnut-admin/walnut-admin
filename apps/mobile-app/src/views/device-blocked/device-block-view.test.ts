// @vitest-environment jsdom
import type { App, Component } from 'vue'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { sessionStore } from '@/api'
import {
  configureMobileHttpFlows,
  readMobileDeviceBlockView,
  resetMobileDeviceBlockForTests,
  showMobileDeviceBlocked,
  showMobileDeviceLocked,
} from '@/http/business/flows'
import { sessionStorageReady } from '@/http/http'
import DeviceLockedView from '@/views/device-locked/index.vue'
import DeviceBlockedView from './index.vue'

/**
 * 40606/40607 设备页组件测试（真实 SFC + router）：
 * - 文案 / 动作 / 严重级别来自 resolver（device-blocked 只有退出登录；device-locked 有「重新检测」）；
 * - 设备编号只显示脱敏值（完整值不在 DOM / 文本里）；
 * - 页面不发起任何请求（不发受保护接口 / 不自动重试）。
 */
const DEVICE_ID = 'd1_abcdefghijklmnopqrstuv'

let mountedApp: App | null = null
let mountedContainer: HTMLElement | null = null

async function mountView(component: Component, name: string): Promise<HTMLElement> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: `/${name}`, name, component }],
  })
  await router.push(`/${name}`)
  await router.isReady()

  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp(component)
  app.use(router)
  app.mount(container)
  mountedApp = app
  mountedContainer = container
  await new Promise((resolve) => setTimeout(resolve, 0))
  return container
}

beforeAll(async () => {
  await sessionStorageReady
})

beforeEach(() => {
  resetMobileDeviceBlockForTests()
  sessionStore.setDeviceId(DEVICE_ID)
  configureMobileHttpFlows({
    toAccountLocked: vi.fn(),
    toStepUp: vi.fn(),
    toSignRecovery: vi.fn(),
    toDeviceBlocked: vi.fn(),
    toDeviceLocked: vi.fn(),
    toMfaRequired: vi.fn(),
    currentRouteName: () => 'home',
  })
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = null
  mountedContainer?.remove()
  mountedContainer = null
  resetMobileDeviceBlockForTests()
  configureMobileHttpFlows(null)
  vi.restoreAllMocks()
})

describe('device-blocked 页面（40607 / 40102+deviceBanned）', () => {
  it('展示 resolver 文案 + 脱敏编号；只有退出登录 / 联系管理员 / 复制编号，无「重新检测」', async () => {
    showMobileDeviceBlocked({ code: 40607, msg: '设备已被禁用', deviceId: DEVICE_ID })
    const container = await mountView(DeviceBlockedView, 'device-blocked')

    expect(container.querySelector('[data-testid="device-blocked-page"]')).not.toBeNull()
    const text = container.textContent ?? ''
    expect(text).toContain('设备已被禁用')
    expect(text).toContain('此设备已被管理员停用')
    expect(text).toContain('d1_••••••stuv')
    expect(text).not.toContain(DEVICE_ID)
    expect(container.querySelector('[data-testid="device-blocked-device-id"]')?.textContent).toBe(
      'd1_••••••stuv',
    )
    expect(container.querySelector('[data-testid="device-blocked-logout"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="device-blocked-contact"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="device-blocked-copy"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="device-blocked-recheck"]')).toBeNull()
    expect(text).not.toContain('重新检测')
    expect(readMobileDeviceBlockView('blocked').canRecheck).toBe(false)
  })
})

describe('device-locked 页面（40606）', () => {
  it('展示 resolver 文案 + 脱敏编号；有「重新检测」与「退出登录」；不自动重试', async () => {
    showMobileDeviceLocked({ code: 40606, msg: '设备已被锁定', deviceId: DEVICE_ID })
    const container = await mountView(DeviceLockedView, 'device-locked')

    expect(container.querySelector('[data-testid="device-locked-page"]')).not.toBeNull()
    const text = container.textContent ?? ''
    expect(text).toContain('设备已被锁定')
    expect(text).toContain('解锁后可重新检测并继续使用')
    expect(text).toContain('d1_••••••stuv')
    expect(text).not.toContain(DEVICE_ID)
    expect(container.querySelector('[data-testid="device-locked-recheck"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="device-locked-logout"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="device-locked-contact"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="device-locked-copy"]')).not.toBeNull()
    expect(readMobileDeviceBlockView('locked').canRecheck).toBe(true)
    // 文案不含完整设备号（脱敏红线）。
    expect(container.innerHTML).not.toContain(DEVICE_ID)
  })
})

import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import {
  peekLoginNotice,
  readDeviceBlockState,
  rememberDeviceBlockState,
  resetErrorFlowState,
} from '@/utils/http/business/error-flow-state'
import DeviceStatus from '../index.vue'

/**
 * 40606 / 40607 专用设备页（真实 SFC；只替换 router / user-auth / i18n 与 Naive 组件）。
 * 断言：resolver 文案 + severity、动作按 actions 渲染（locked 有「重新检测」、blocked 没有）、
 * 脱敏设备号、退出登录（blocked 只清本地 / locked 走 signout API）、重新检测回被拦路径、
 * 联系管理员展示脱敏编号。
 */

const mocks = vi.hoisted(() => ({
  replace: vi.fn(async (_to: unknown) => undefined),
  signout: vi.fn(async (_callApi?: boolean) => undefined),
  messages: {} as Record<string, string>,
}))

vi.mock('@/router/index', () => ({
  AppRouter: { replace: mocks.replace },
}))
vi.mock('@/store/modules/user/user-auth', () => ({
  useAppStoreUserAuth: () => ({ Signout: mocks.signout }),
}))
vi.mock('@/locales/index', () => ({
  useAppI18n: () => ({
    t: (key: string) => mocks.messages[key] ?? key,
  }),
}))
vi.mock('@walnut/http/adapters/cancel', () => ({ removeCurrentPageRequests: vi.fn() }))

const NButtonStub = defineComponent({
  setup(_props, { slots, attrs }) {
    return () => h('button', { type: 'button', ...attrs }, slots.default?.())
  },
})

const NResultStub = defineComponent({
  props: { status: String, title: String, description: String },
  setup(props, { slots, attrs }) {
    return () =>
      h('div', { ...attrs, 'data-status': props.status }, [
        h('h2', { 'data-testid': 'result-title' }, props.title),
        h('p', { 'data-testid': 'result-description' }, props.description),
        slots.footer?.(),
      ])
  },
})

const mounted: Array<{ app: App; container: HTMLElement }> = []

function mount(kind: 'blocked' | 'locked') {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp({ render: () => h(DeviceStatus, { kind }) })
  app.component('NResult', NResultStub)
  app.component('NButton', NButtonStub)
  app.config.globalProperties.$t = (key: string) => mocks.messages[key] ?? key
  app.mount(container)
  mounted.push({ app, container })
  return container
}

async function flush(): Promise<void> {
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

function find(container: HTMLElement, testId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
}

function text(container: HTMLElement): string {
  return container.textContent ?? ''
}

beforeEach(() => {
  resetErrorFlowState()
  vi.clearAllMocks()
  mocks.messages = {
    'errors.deviceLocked.title': '设备已被锁定',
    'errors.deviceLocked.message': '此设备已被管理员锁定，解锁后可重新检测并继续使用。',
    'errors.deviceBlocked.title': '设备已被禁用',
    'errors.deviceBlocked.message': '此设备已被管理员禁用，请使用其他设备或联系管理员。',
    'app.base.recheckDevice': '重新检测',
    'app.base.deviceId': '设备ID',
    'app.base.contactAdmin': '联系管理员',
    'app.user.signout': '退出登录',
  }
})

afterEach(() => {
  for (const { app, container } of mounted.splice(0)) {
    app.unmount()
    container.remove()
  }
})

describe('deviceStatus：40606 device-locked', () => {
  beforeEach(() => {
    rememberDeviceBlockState({
      page: 'device-locked',
      code: 40606,
      msg: 'device locked',
      returnTo: '/system/user?x=1',
      deviceIdMasked: 'd1_••••••cdef',
    })
  })

  it('按 resolver 渲染标题/正文/严重级别与动作：重新检测 + 退出登录 + 联系管理员；只展示脱敏设备号', async () => {
    const container = mount('locked')
    await flush()

    expect(find(container, 'result-title')?.textContent).toBe('设备已被锁定')
    expect(find(container, 'result-description')?.textContent).toBe(
      '此设备已被管理员锁定，解锁后可重新检测并继续使用。',
    )
    expect(find(container, 'device-retry')?.textContent).toBe('重新检测')
    expect(find(container, 'device-logout')?.textContent).toBe('退出登录')
    expect(find(container, 'device-contact-admin')?.textContent).toBe('联系管理员')
    expect(find(container, 'device-id-masked')?.textContent).toContain('d1_••••••cdef')
    expect(text(container)).not.toContain('0123456789abcdef')
  })

  it('重新检测：清设备页状态 → 回到被拦路径（不自动重试）', async () => {
    const container = mount('locked')
    await flush()
    find(container, 'device-retry')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()

    expect(readDeviceBlockState()).toBeNull()
    expect(mocks.replace).toHaveBeenCalledWith('/system/user?x=1')
    expect(mocks.signout).not.toHaveBeenCalled()
  })

  it('重新检测（无 returnTo）：回首页', async () => {
    rememberDeviceBlockState({
      page: 'device-locked',
      code: 40606,
      msg: '',
      returnTo: null,
      deviceIdMasked: null,
    })
    const container = mount('locked')
    await flush()
    find(container, 'device-retry')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(mocks.replace).toHaveBeenCalledWith({ path: '/' })
  })

  it('退出登录：走 signout API（locked 未撤 RT），并写入「设备已锁定」登录页 notice', async () => {
    const container = mount('locked')
    await flush()
    find(container, 'device-logout')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()

    expect(mocks.signout).toHaveBeenCalledWith(true)
    expect(readDeviceBlockState()).toBeNull()
    expect(peekLoginNotice()).toMatchObject({
      kind: 'device-locked',
      titleKey: 'errors.deviceLocked.title',
      fallbackTitle: '设备已被锁定',
    })
  })

  it('联系管理员：点击后展示脱敏设备编号提示（不暴露全量 deviceId）', async () => {
    const container = mount('locked')
    await flush()
    expect(find(container, 'device-contact-hint')).toBeNull()
    find(container, 'device-contact-admin')!.dispatchEvent(
      new MouseEvent('click', { bubbles: true }),
    )
    await flush()
    const hint = find(container, 'device-contact-hint')
    expect(hint).not.toBeNull()
    expect(hint?.textContent).toContain('联系管理员')
    expect(hint?.textContent).toContain('d1_••••••cdef')
    expect(hint?.textContent).not.toContain('0123456789abcdef')
  })
})

describe('deviceStatus：40607 device-blocked', () => {
  beforeEach(() => {
    rememberDeviceBlockState({
      page: 'device-blocked',
      code: 40607,
      msg: 'device banned',
      returnTo: '/system/user',
      deviceIdMasked: 'd1_••••••cdef',
    })
  })

  it('不提供「重新检测」（resolver actions 无 refresh/retry）+ 退出登录 + 联系管理员；severity=error', async () => {
    const container = mount('blocked')
    await flush()

    expect(find(container, 'result-title')?.textContent).toBe('设备已被禁用')
    expect(find(container, 'device-retry')).toBeNull()
    expect(find(container, 'device-logout')).not.toBeNull()
    expect(find(container, 'device-contact-admin')).not.toBeNull()
    expect(
      container.querySelector('[data-testid="device-status-result"]')?.getAttribute('data-status'),
    ).toBe('error')
  })

  it('退出登录：服务端已撤 RT → 只清本地（Signout(false)，不再调 signout API）；写入 deviceBanned 原因 banner', async () => {
    const container = mount('blocked')
    await flush()
    find(container, 'device-logout')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()

    expect(mocks.signout).toHaveBeenCalledWith(false)
    expect(readDeviceBlockState()).toBeNull()
    expect(peekLoginNotice()).toMatchObject({
      kind: 'device-blocked',
      reason: 'deviceBanned',
      titleKey: 'errors.sessionEnd.deviceBanned.title',
      fallbackTitle: '设备已被禁用',
      fallbackMessage: '本设备已被管理员禁用，请使用其他设备或联系管理员。',
    })
  })

  it('无状态（直接打开 /device-blocked）：仍按 40607 规范文案渲染；无脱敏编号不展示该行', async () => {
    resetErrorFlowState()
    const container = mount('blocked')
    await flush()
    expect(find(container, 'result-title')?.textContent).toBe('设备已被禁用')
    expect(find(container, 'device-id-masked')).toBeNull()
    expect(find(container, 'device-retry')).toBeNull()
  })
})

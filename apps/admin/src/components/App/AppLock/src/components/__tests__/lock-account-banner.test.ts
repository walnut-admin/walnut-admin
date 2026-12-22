import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import {
  clearAccountLockState,
  rememberAccountLockState,
  resetErrorFlowState,
} from '@/utils/http/business/error-flow-state'
import LockPage from '../../../lock.vue'

/**
 * 40118 复用 `/lock` 的账号锁定 banner 必须响应式。
 *
 * `onAccountLocked` 在已处于 `/lock` 时会提前返回（不再 replace），所以若 bannner 只在 setup
 * 读一次 `readAccountLockState()`，已挂载页面永远看不到后续 40118（如解锁链请求返回 40118）。
 * 这里挂载真实 `lock.vue`，验证「挂载后才收到 40118 → banner 立即出现；清态 → 收起」。
 */

const mocks = vi.hoisted(() => ({
  unlockFromSocket: vi.fn(),
  signout: vi.fn(async () => undefined),
}))

vi.mock('@/locales/index', () => ({
  useAppI18n: () => ({ t: (key: string) => key }),
}))
vi.mock('@/store/modules/app/app-adapter', () => ({
  useAppStoreAdapter: () => ({ isMobile: false }),
}))
vi.mock('@/store/modules/app/app-lock', () => ({
  useAppStoreLock: () => ({ unlockFromSocket: mocks.unlockFromSocket }),
}))
vi.mock('@/store/modules/user/user-auth', () => ({
  useAppStoreUserAuth: () => ({ Signout: mocks.signout }),
}))
vi.mock('@/components/App/AppLock/src/desktop.vue', () => ({
  default: defineComponent({
    name: 'LockDesktopStub',
    setup: () => () => h('div', { 'data-testid': 'lock-desktop-stub' }),
  }),
}))
vi.mock('@/components/App/AppLock/src/mobile.vue', () => ({
  default: defineComponent({
    name: 'LockMobileStub',
    setup: () => () => h('div', { 'data-testid': 'lock-mobile-stub' }),
  }),
}))
vi.mock('@/components/App/AppLock/src/components/AccountLockBanner.vue', () => ({
  default: defineComponent({
    name: 'AccountLockBannerStub',
    props: { title: String, message: String },
    emits: ['logout'],
    setup(props) {
      return () =>
        h('div', { 'data-testid': 'account-lock-banner' }, [
          h('strong', { 'data-testid': 'account-lock-title' }, props.title),
          h('p', { 'data-testid': 'account-lock-message' }, props.message),
        ])
    },
  }),
}))

const mounted: Array<{ app: App; container: HTMLElement }> = []

function mountLock(): HTMLElement {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp({ render: () => h(LockPage) })
  app.config.warnHandler = () => undefined
  app.mount(container)
  mounted.push({ app, container })
  return container
}

async function flush(): Promise<void> {
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

beforeEach(() => {
  resetErrorFlowState()
  mocks.unlockFromSocket.mockClear()
  mocks.signout.mockClear()
})

afterEach(() => {
  for (const { app, container } of mounted.splice(0)) {
    app.unmount()
    container.remove()
  }
  resetErrorFlowState()
})

describe('lock.vue · 40118 账号锁定 banner（响应式）', () => {
  it('挂载前已有 40118 状态 → 首次渲染即显示 banner 与 resolver 文案', async () => {
    rememberAccountLockState({ code: 40118 })
    const container = mountLock()
    await flush()

    expect(container.querySelector('[data-testid="account-lock-banner"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="account-lock-title"]')?.textContent).toBe(
      '账号已锁定',
    )
    expect(container.querySelector('[data-testid="account-lock-message"]')?.textContent).toBe(
      '账号已被锁定。请输入解锁口令后继续操作。',
    )
  })

  it('已挂载在 /lock 时收到 40118 → banner 立即出现；清态（解锁成功）→ 立即收起', async () => {
    const container = mountLock()
    await flush()
    expect(container.querySelector('[data-testid="account-lock-banner"]')).toBeNull()

    // 模拟 onAccountLocked 在 /lock 上提前返回、只写状态（真实路径：解锁链请求返回 40118）。
    rememberAccountLockState({ code: 40118 })
    await flush()
    expect(container.querySelector('[data-testid="account-lock-banner"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="account-lock-title"]')?.textContent).toBe(
      '账号已锁定',
    )

    // 解锁成功 logicAfterUnlock / 退出登录 → clearAccountLockState → banner 收起。
    clearAccountLockState()
    await flush()
    expect(container.querySelector('[data-testid="account-lock-banner"]')).toBeNull()
  })

  it('重复写入 40118 幂等；resetErrorFlowState 也收起已挂载 banner', async () => {
    const container = mountLock()
    await flush()

    rememberAccountLockState({ code: 40118 })
    rememberAccountLockState({ code: 40118 })
    await flush()
    expect(container.querySelectorAll('[data-testid="account-lock-banner"]')).toHaveLength(1)

    resetErrorFlowState()
    await flush()
    expect(container.querySelector('[data-testid="account-lock-banner"]')).toBeNull()
  })
})

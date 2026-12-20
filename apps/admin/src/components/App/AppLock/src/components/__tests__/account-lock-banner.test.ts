import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import AccountLockBanner from '../AccountLockBanner.vue'

/** 40118 复用 /lock 的账号锁定提示条：展示 resolver 文案 + 退出登录 emit。 */

const mocks = vi.hoisted(() => ({
  messages: {} as Record<string, string>,
}))

vi.mock('@/locales/index', () => ({
  useAppI18n: () => ({ t: (key: string) => mocks.messages[key] ?? key }),
}))

const NAlertStub = defineComponent({
  props: { type: String, title: String, showIcon: Boolean },
  setup(props, { slots, attrs }) {
    return () =>
      h('div', { ...attrs, 'data-alert-type': props.type }, [
        h('strong', { 'data-testid': 'alert-title' }, props.title),
        slots.default?.(),
      ])
  },
})

const NButtonStub = defineComponent({
  setup(_props, { slots, attrs }) {
    return () => h('button', { type: 'button', ...attrs }, slots.default?.())
  },
})

const mounted: Array<{ app: App; container: HTMLElement }> = []

function mount(onLogout: () => void) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp({
    render: () =>
      h(AccountLockBanner, {
        title: '账号已锁定',
        message: '账号已被锁定。请输入解锁口令后继续操作。',
        onLogout,
      }),
  })
  app.component('NAlert', NAlertStub)
  app.component('NButton', NButtonStub)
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
  mocks.messages = { 'app.user.signout': '退出登录' }
})

afterEach(() => {
  for (const { app, container } of mounted.splice(0)) {
    app.unmount()
    container.remove()
  }
})

describe('accountLockBanner（40118 账号已锁定）', () => {
  it('展示 title / message（resolver errors.accountLocked.web.*）；退出登录按钮 emit logout', async () => {
    const onLogout = vi.fn()
    const container = mount(onLogout)
    await flush()

    const banner = container.querySelector<HTMLElement>('[data-testid="account-lock-banner"]')
    expect(banner).not.toBeNull()
    expect(banner?.getAttribute('data-alert-type')).toBe('warning')
    expect(container.querySelector('[data-testid="alert-title"]')?.textContent).toBe('账号已锁定')
    expect(container.querySelector('[data-testid="account-lock-message"]')?.textContent).toBe(
      '账号已被锁定。请输入解锁口令后继续操作。',
    )
    const logout = container.querySelector<HTMLElement>('[data-testid="account-lock-logout"]')
    expect(logout?.textContent).toContain('退出登录')
    logout!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(onLogout).toHaveBeenCalledTimes(1)
  })
})

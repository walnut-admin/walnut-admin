import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'
import { AppI18n, installI18n } from '@/locales/index'
import MfaVerified from '../index.vue'

/**
 * MFA 二次验证页：信任设备选项在 TOTP / WebAuthn 两条通道上的提交语义。
 *
 * 挂载真实 SFC，只替换外部 I/O（API、store 动作、浏览器 WebAuthn、路由记录）；
 * Naive UI / WIcon 用最小 DOM 替身（测试环境不引入完整 Naive 插件）。
 */

const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  totpVerify: vi.fn(),
  webauthnOptions: vi.fn(),
  webauthnVerify: vi.fn(),
  startAuthentication: vi.fn(),
  afterAuth: vi.fn(),
  removeRoute: vi.fn(),
}))

vi.mock('@/api/auth/mfa', () => ({
  authMfaStatusAPI: () => mocks.status(),
  authMfaTotpVerifyAPI: (data: unknown) => mocks.totpVerify(data),
  authMfaWebauthnAuthenticateOptionsAPI: () => mocks.webauthnOptions(),
  authMfaWebauthnAuthenticateVerifyAPI: (data: unknown) => mocks.webauthnVerify(data),
}))

vi.mock('@simplewebauthn/browser', () => ({
  startAuthentication: (input: unknown) => mocks.startAuthentication(input),
}))

vi.mock('@/store/modules/user/user-auth', () => ({
  useAppStoreUserAuth: () => ({
    ExecuteCoreFnAfterAuth: (token: string) => mocks.afterAuth(token),
  }),
}))

vi.mock('@/store/modules/app/app-route', () => ({
  useAppStoreRoute: () => ({
    removeDynamicAuthRoute: (route: unknown) => mocks.removeRoute(route),
  }),
}))

vi.mock('@/router/routes/mainout', () => ({
  mainoutMfaVerifiedRoute: { name: 'MfaVerified', path: '/mfa-verified' },
}))

const NCheckboxStub = defineComponent({
  props: { checked: Boolean, disabled: Boolean },
  emits: ['update:checked'],
  setup(props, { emit, attrs }) {
    return () =>
      h('input', {
        ...attrs,
        type: 'checkbox',
        checked: props.checked,
        disabled: props.disabled,
        onChange: (event: Event) => {
          emit('update:checked', (event.target as HTMLInputElement).checked)
        },
      })
  },
})

const NInputStub = defineComponent({
  props: {
    value: { type: String, default: '' },
    inputProps: { type: Object, default: () => ({}) },
  },
  emits: ['update:value'],
  setup(props, { emit, expose, attrs }) {
    const inputRef = ref<HTMLInputElement | null>(null)
    expose({ focus: () => inputRef.value?.focus() })
    return () =>
      h('input', {
        ...attrs,
        ...(props.inputProps as Record<string, unknown>),
        ref: inputRef,
        value: props.value,
        onInput: (event: Event) => {
          emit('update:value', (event.target as HTMLInputElement).value)
        },
      })
  },
})

const NButtonStub = defineComponent({
  props: { disabled: Boolean, loading: Boolean },
  setup(props, { slots, attrs }) {
    return () =>
      h(
        'button',
        {
          ...attrs,
          type: 'button',
          disabled: props.disabled,
        },
        slots.default?.(),
      )
  },
})

const NCardStub = defineComponent({
  setup(_props, { slots, attrs }) {
    return () => h('div', attrs, slots.default?.())
  },
})

const NAlertStub = defineComponent({
  setup(_props, { slots, attrs }) {
    return () => h('div', attrs, slots.default?.())
  },
})

const NSpaceStub = defineComponent({
  setup(_props, { slots, attrs }) {
    return () => h('div', attrs, slots.default?.())
  },
})

const NStepsStub = defineComponent({
  setup(_props, { slots, attrs }) {
    return () => h('div', attrs, slots.default?.())
  },
})

const NStepStub = defineComponent({
  setup(_props, { slots, attrs }) {
    return () => h('div', attrs, slots.default?.())
  },
})

const NSpinStub = defineComponent({
  setup(_props, { attrs }) {
    return () => h('span', attrs)
  },
})

const WIconStub = defineComponent({
  setup(_props, { attrs }) {
    return () => h('span', attrs)
  },
})

interface Harness {
  app: App
  container: HTMLElement
}

function mount(): Harness {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp({ render: () => h(MfaVerified) })
  installI18n(app)
  for (const [name, component] of Object.entries({
    NCheckbox: NCheckboxStub,
    NInput: NInputStub,
    NButton: NButtonStub,
    NCard: NCardStub,
    NAlert: NAlertStub,
    NSpace: NSpaceStub,
    NSteps: NStepsStub,
    NStep: NStepStub,
    NSpin: NSpinStub,
    WIcon: WIconStub,
  })) {
    app.component(name, component)
  }
  app.mount(container)
  return { app, container }
}

async function flush(): Promise<void> {
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

function methodCard(container: HTMLElement, index = 0): HTMLElement {
  const cards = container.querySelectorAll<HTMLElement>('[data-testid="mfa-method-card"]')
  const card = cards[index]
  expect(card, `method card #${index} exists`).toBeDefined()
  return card!
}

async function click(element: Element | null): Promise<void> {
  expect(element, 'clickable element exists').not.toBeNull()
  element!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flush()
}

async function typeCode(container: HTMLElement, value: string): Promise<void> {
  const input = container.querySelector<HTMLInputElement>('[data-testid="mfa-code-input"]')
  expect(input, 'mfa code input exists').not.toBeNull()
  input!.value = value
  input!.dispatchEvent(new Event('input', { bubbles: true }))
  await flush()
}

async function toggleCheckbox(
  container: HTMLElement,
  testId: string,
  checked: boolean,
): Promise<void> {
  const checkbox = container.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)
  expect(checkbox, `${testId} exists`).not.toBeNull()
  expect(checkbox!.disabled).toBe(false)
  checkbox!.checked = checked
  checkbox!.dispatchEvent(new Event('change', { bubbles: true }))
  await flush()
}

let harness: Harness | null = null

describe('mfaVerified 信任设备提交', () => {
  const i18n = AppI18n()
  const originalLocale = i18n.global.locale.value
  const originalMessages = JSON.parse(JSON.stringify(i18n.global.messages.value)) as Record<
    string,
    unknown
  >

  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset()
    mocks.status.mockResolvedValue([
      { type: 'totp', enabled: true },
      { type: 'webauthn', enabled: true },
    ])
    mocks.totpVerify.mockResolvedValue({ accessToken: 'at-totp' })
    mocks.afterAuth.mockResolvedValue(undefined)
    mocks.webauthnOptions.mockResolvedValue({ options: { challenge: 'challenge-1' } })
    mocks.startAuthentication.mockResolvedValue({ id: 'cred-1', response: {} })
    mocks.webauthnVerify.mockResolvedValue({ accessToken: 'at-webauthn' })

    i18n.global.locale.value = 'zh_CN'
    i18n.global.setLocaleMessage('zh_CN', {})
    i18n.global.setLocaleMessage('en_US', {})
  })

  afterEach(() => {
    harness?.app.unmount()
    harness?.container.remove()
    harness = null
    for (const locale of Object.keys(i18n.global.messages.value)) {
      if (!(locale in originalMessages)) i18n.global.setLocaleMessage(locale, {})
    }
    for (const [locale, messages] of Object.entries(originalMessages)) {
      i18n.global.setLocaleMessage(locale, messages as Record<string, never>)
    }
    i18n.global.locale.value = originalLocale
    vi.restoreAllMocks()
  })

  it('提交 TOTP 信任设备：勾选 true / false 分别提交对应 trusted', async () => {
    harness = mount()
    await flush()
    await click(methodCard(harness.container, 0))

    await typeCode(harness.container, '123456')
    await toggleCheckbox(harness.container, 'mfa-trusted-checkbox', true)
    await click(harness.container.querySelector('[data-testid="mfa-verify-submit"]'))
    expect(mocks.totpVerify).toHaveBeenCalledExactlyOnceWith({
      trusted: true,
      code: '123456',
    })

    harness.app.unmount()
    harness.container.remove()
    harness = mount()
    await flush()
    await click(methodCard(harness.container, 0))
    await typeCode(harness.container, '654321')
    await click(harness.container.querySelector('[data-testid="mfa-verify-submit"]'))
    expect(mocks.totpVerify).toHaveBeenLastCalledWith({
      trusted: false,
      code: '654321',
    })
  })

  it('提交 TOTP 备用码：清空并禁用信任设备，提交 trusted=false；改回 TOTP 后恢复可用', async () => {
    harness = mount()
    await flush()
    await click(methodCard(harness.container, 0))

    await typeCode(harness.container, '123456')
    await toggleCheckbox(harness.container, 'mfa-trusted-checkbox', true)

    await typeCode(harness.container, 'ABCD-EFGH-IJKL')
    const checkbox = harness.container.querySelector<HTMLInputElement>(
      '[data-testid="mfa-trusted-checkbox"]',
    )
    expect(checkbox, 'trusted checkbox appears in TOTP step').not.toBeNull()
    expect(checkbox!.disabled).toBe(true)
    expect(checkbox!.checked).toBe(false)
    expect(harness.container.textContent ?? '').toContain('备用码')

    await click(harness.container.querySelector('[data-testid="mfa-verify-submit"]'))
    expect(mocks.totpVerify).toHaveBeenCalledExactlyOnceWith({
      trusted: false,
      code: 'ABCD-EFGH-IJKL',
    })

    await typeCode(harness.container, '777888')
    expect(checkbox!.disabled).toBe(false)
    expect(checkbox!.checked).toBe(false)
  })

  it('提交 WebAuthn：步骤一勾选状态驱动 verify payload 的 trusted true / false', async () => {
    harness = mount()
    await flush()
    const step1Checkbox = harness.container.querySelector<HTMLInputElement>(
      '[data-testid="mfa-trusted-checkbox"]',
    )
    expect(step1Checkbox, 'step 1 WebAuthn trusted checkbox exists').not.toBeNull()

    await toggleCheckbox(harness.container, 'mfa-trusted-checkbox', true)
    await click(methodCard(harness.container, 1))
    expect(mocks.webauthnOptions).toHaveBeenCalledOnce()
    expect(mocks.startAuthentication).toHaveBeenCalledOnce()
    expect(mocks.webauthnVerify).toHaveBeenCalledExactlyOnceWith({
      response: { id: 'cred-1', response: {} },
      trusted: true,
    })

    harness.app.unmount()
    harness.container.remove()
    harness = mount()
    await flush()
    await click(methodCard(harness.container, 1))
    expect(mocks.webauthnVerify).toHaveBeenLastCalledWith({
      response: { id: 'cred-1', response: {} },
      trusted: false,
    })
  })

  it('仅 TOTP 启用时步骤一不渲染 WebAuthn 信任设备开关', async () => {
    mocks.status.mockResolvedValue([{ type: 'totp', enabled: true }])
    harness = mount()
    await flush()
    expect(harness.container.querySelector('[data-testid="mfa-trusted-checkbox"]')).toBeNull()
  })
})

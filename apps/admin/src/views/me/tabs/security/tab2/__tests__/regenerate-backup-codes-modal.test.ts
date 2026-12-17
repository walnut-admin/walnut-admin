import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'
import { AppI18n, installI18n } from '@/locales/index'
import RegenerateBackupCodesModal from '../RegenerateBackupCodesModal.vue'

/**
 * 重新生成备用码弹窗（一次性展示 + 再认证过期 / 失败路径）。
 *
 * 挂载真实 SFC，只替换外部 I/O：ReauthModal（返回 ticket）、regenerate API 与消息 hook；
 * Naive UI 组件用最小 DOM 替身（测试环境不引入完整 Naive 插件）。
 */

const mocks = vi.hoisted(() => ({
  reauthOpen: vi.fn(),
  regenerate: vi.fn(),
}))

vi.mock('@/api/auth/mfa', () => ({
  authMfaTotpRegenerateBackupCodesAPI: (data: unknown) => mocks.regenerate(data),
}))

vi.mock('@/hooks/component/useMessage', () => ({
  useAppMsgSuccess: vi.fn(),
}))

vi.mock('@/views/error/MfaRequired/reauthModal.vue', async () => {
  const { defineComponent: defineStub } = await import('vue')
  return {
    default: defineStub({
      name: 'ReauthModalStub',
      setup(_props, { expose }) {
        expose({ onOpen: () => mocks.reauthOpen() })
        return () => null
      },
    }),
  }
})

const NModalStub = defineComponent({
  props: { show: Boolean, title: String },
  setup(props, { slots }) {
    return () =>
      props.show
        ? h('div', { 'data-testid': 'n-modal' }, [
            h('div', { class: 'modal-title' }, props.title),
            slots.default?.(),
            slots.footer?.(),
          ])
        : null
  },
})

const NAlertStub = defineComponent({
  setup(_props, { slots, attrs }) {
    return () => h('div', { ...attrs, 'data-testid': 'n-alert' }, slots.default?.())
  },
})

const NButtonStub = defineComponent({
  setup(_props, { slots, attrs }) {
    return () =>
      h(
        'button',
        {
          ...attrs,
          type: 'button',
        },
        slots.default?.(),
      )
  },
})

const NInputStub = defineComponent({
  props: { value: { type: String, default: '' } },
  emits: ['update:value'],
  setup(props, { emit, expose }) {
    const inputRef = ref<HTMLInputElement | null>(null)
    expose({ focus: () => inputRef.value?.focus() })
    return () =>
      h('input', {
        ref: inputRef,
        'data-testid': 'proof-input',
        value: props.value,
        onInput: (event: Event) => {
          emit('update:value', (event.target as HTMLInputElement).value)
        },
      })
  },
})

const NSpaceStub = defineComponent({
  setup(_props, { slots, attrs }) {
    return () => h('div', { ...attrs }, slots.default?.())
  },
})

interface ModalHarness {
  app: App
  container: HTMLElement
  modal: { onOpen: () => Promise<void> }
  onSuccess: ReturnType<typeof vi.fn>
}

function mountModal(props: { visitorOnly?: boolean } = {}): ModalHarness {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const onSuccess = vi.fn()
  let modalRef: { onOpen: () => Promise<void> } | null = null

  const app = createApp({
    render: () =>
      h(RegenerateBackupCodesModal, {
        ...props,
        ref: (instance: unknown) => {
          modalRef = instance as { onOpen: () => Promise<void> }
        },
        onSuccess,
      }),
  })
  installI18n(app)
  app.component('NModal', NModalStub)
  app.component('NAlert', NAlertStub)
  app.component('NButton', NButtonStub)
  app.component('NInput', NInputStub)
  app.component('NSpace', NSpaceStub)
  app.mount(container)

  return {
    app,
    container,
    get modal() {
      if (modalRef === null) throw new Error('modal ref not mounted')
      return modalRef
    },
    onSuccess,
  }
}

async function flush(): Promise<void> {
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

async function openModal(harness: ModalHarness, ticket = 'reauth-ticket-1'): Promise<void> {
  mocks.reauthOpen.mockResolvedValueOnce(ticket)
  await harness.modal.onOpen()
  await flush()
}

async function submitProof(harness: ModalHarness, code = '123456'): Promise<void> {
  const input = harness.container.querySelector<HTMLInputElement>('[data-testid="proof-input"]')
  expect(input, '因子证明输入框存在').not.toBeNull()
  input!.value = code
  input!.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()

  const submit = harness.container.querySelector<HTMLButtonElement>(
    '[data-testid="mfa-backup-codes-submit"]',
  )
  expect(submit, '提交按钮存在').not.toBeNull()
  expect(submit!.disabled).toBe(false)
  submit!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flush()
}

function consoleText(...spies: Array<{ mock: { calls: unknown[][] } }>): string {
  return spies
    .flatMap((spy) => spy.mock.calls.flat())
    .map(String)
    .join(' ')
}

let harness: ModalHarness | null = null

describe('regenerateBackupCodesModal：再认证过期 / 失败 / 一次性清空', () => {
  const i18n = AppI18n()
  const originalLocale = i18n.global.locale.value
  const originalMessages = JSON.parse(JSON.stringify(i18n.global.messages.value)) as Record<
    string,
    unknown
  >

  beforeEach(() => {
    mocks.reauthOpen.mockReset()
    mocks.regenerate.mockReset()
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

  it('visitor-only：不发起再认证、不打开弹窗', async () => {
    harness = mountModal({ visitorOnly: true })

    await harness.modal.onOpen()

    expect(mocks.reauthOpen).not.toHaveBeenCalled()
    expect(harness.container.querySelector('[data-testid="n-modal"]')).toBeNull()
  })

  it.each([40103, 40119])(
    '再认证票据过期（%i）：展示重新验证提示并保留 proof 步骤，不展示备用码',
    async (code) => {
      harness = mountModal()
      await openModal(harness)
      mocks.regenerate.mockRejectedValueOnce({ response: { data: { code } } })

      await submitProof(harness)

      const text = harness.container.textContent ?? ''
      expect(text).toContain('需要重新验证当前身份。')
      expect(harness.container.querySelector('[data-testid="proof-input"]')).not.toBeNull()
      expect(harness.container.querySelector('[data-testid="mfa-backup-codes-view"]')).toBeNull()
      expect(harness.onSuccess).not.toHaveBeenCalled()
      expect(mocks.regenerate).toHaveBeenCalledExactlyOnceWith({
        reauthToken: 'reauth-ticket-1',
        code: '123456',
      })
    },
  )

  it('失败路径：展示错误消息、不进入 done、不触发 success（错误信息不带票据 / 备用码）', async () => {
    harness = mountModal()
    await openModal(harness)
    mocks.regenerate.mockRejectedValueOnce(new Error('regenerate failed'))

    await submitProof(harness)

    const text = harness.container.textContent ?? ''
    expect(text).toContain('regenerate failed')
    expect(text).not.toContain('需要重新验证当前身份。')
    expect(harness.container.querySelector('[data-testid="proof-input"]')).not.toBeNull()
    expect(harness.container.querySelector('[data-testid="mfa-backup-codes-view"]')).toBeNull()
    expect(harness.onSuccess).not.toHaveBeenCalled()
  })

  it('失败路径（非 Error 异常）：回退为通用失败文案', async () => {
    harness = mountModal()
    await openModal(harness)
    mocks.regenerate.mockRejectedValueOnce({})

    await submitProof(harness)

    expect(harness.container.textContent ?? '').toContain('操作失败，请稍后重试')
    expect(harness.onSuccess).not.toHaveBeenCalled()
  })

  it('成功：只展示一次新备用码，关闭后清空，重新打开看到 proof 步骤且不含旧码', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    harness = mountModal()
    await openModal(harness)
    mocks.regenerate.mockResolvedValueOnce({
      backupCodes: ['AAAA-BBBB-CCCC', 'DDDD-EEEE-FFFF'],
    })

    await submitProof(harness)

    expect(harness.container.textContent ?? '').toContain('AAAA-BBBB-CCCC')
    expect(harness.container.textContent ?? '').toContain('DDDD-EEEE-FFFF')
    expect(harness.container.querySelector('[data-testid="proof-input"]')).toBeNull()
    expect(harness.onSuccess).toHaveBeenCalledOnce()
    // 备用码 / 再认证票据 / 因子证明都不进日志
    const logged = consoleText(errorSpy, logSpy, infoSpy, warnSpy)
    expect(logged).not.toContain('AAAA-BBBB-CCCC')
    expect(logged).not.toContain('DDDD-EEEE-FFFF')
    expect(logged).not.toContain('reauth-ticket-1')

    // 完成按钮 → 关闭弹窗并清空码
    const done = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="mfa-backup-codes-done"]',
    )
    expect(done, '完成按钮存在').not.toBeNull()
    done!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()

    expect(harness.container.querySelector('[data-testid="n-modal"]')).toBeNull()
    expect(harness.container.textContent ?? '').not.toContain('AAAA-BBBB-CCCC')

    // 再次打开：仍是 proof 步骤，旧票据 / 旧码都不复用
    await openModal(harness, 'reauth-ticket-2')
    expect(harness.container.querySelector('[data-testid="proof-input"]')).not.toBeNull()
    expect(harness.container.textContent ?? '').not.toContain('AAAA-BBBB-CCCC')

    mocks.regenerate.mockResolvedValueOnce({ backupCodes: ['NEW1-NEW2-NEW3'] })
    await submitProof(harness, '654321')

    expect(mocks.regenerate).toHaveBeenLastCalledWith({
      reauthToken: 'reauth-ticket-2',
      code: '654321',
    })
    expect(harness.container.textContent ?? '').toContain('NEW1-NEW2-NEW3')
  })
})

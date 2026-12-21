import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'
import NotAllowed from '../index.vue'

/**
 * `/not-allowed?type=…` 页：`type` 由 resolver `notAllowedType` 写入，本页反向查集中表。
 * 断言：4 个旧缺失 type（userAgent / riskTooHigh / tooManyRequests / capjsTokenInvalid）不再回显
 * 原始 key；resolver copy key 已翻译时优先；旧设备 type 链接重定向到专用设备页；按钮动作。
 */

const mocks = vi.hoisted(() => ({
  typeRef: { current: null as unknown },
  signout: vi.fn(async () => undefined),
  msgWarning: vi.fn(),
  showDevicePage: vi.fn(async () => undefined),
  messages: {} as Record<string, string>,
}))

vi.mock('@/hooks/web/useRouterQuery', () => ({ useRouterQuery: () => mocks.typeRef.current }))
vi.mock('@/hooks/component/useMessage', () => ({
  useAppMessage: () => ({ warning: mocks.msgWarning }),
}))
vi.mock('@/store/modules/user/user-auth', () => ({
  useAppStoreUserAuth: () => ({ Signout: mocks.signout }),
}))
vi.mock('@/utils/http/business/device-page', () => ({ showDevicePage: mocks.showDevicePage }))
vi.mock('@/locales/index', () => ({
  useAppI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      let value = mocks.messages[key] ?? key
      for (const [name, replacement] of Object.entries(params ?? {})) {
        value = value.replace(`{${name}}`, String(replacement))
      }
      return value
    },
  }),
}))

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

function mount(typeValue: string) {
  mocks.typeRef.current = ref(typeValue)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp({ render: () => h(NotAllowed) })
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

beforeEach(() => {
  vi.clearAllMocks()
  mocks.messages = {
    'app.base.notAllowed': '禁止访问系统',
    'app.base.notAllowedDetail': '禁止访问原因：{type}',
    'app.base.userAgent': '客户端标识不受支持',
    'app.base.riskTooHigh': '风险等级过高',
    'app.base.tooManyRequests': '请求过于频繁',
    'app.base.capjsTokenInvalid': '人机验证失败',
    'app.base.os': '操作系统',
    'app.base.browser': '浏览器',
    'app.base.ip': 'IP地址',
    'app.base.device': '设备',
    'app.base.back': '返回',
    'app.base.contactAdmin': '联系管理员',
    'app.base.wip': '正在开发中...',
  }
})

afterEach(() => {
  for (const { app, container } of mounted.splice(0)) {
    app.unmount()
    container.remove()
  }
})

describe('notAllowed 页：4 个旧缺失文案 key 的 type', () => {
  it.each([
    ['userAgent', '客户端标识不受支持'],
    ['capjsTokenInvalid', '人机验证失败'],
    ['tooManyRequests', '请求过于频繁'],
    ['riskTooHigh', '风险等级过高'],
  ])('type=%s → 展示中文原因（不再回显 app.base.* 原始 key）', async (type, label) => {
    const container = mount(type)
    await flush()

    expect(find(container, 'result-title')?.textContent).toBe('禁止访问系统')
    expect(find(container, 'result-description')?.textContent).toBe(`禁止访问原因：${label}`)
    expect(container.textContent ?? '').not.toContain(`app.base.${type}`)
    expect(mocks.showDevicePage).not.toHaveBeenCalled()
  })

  it('既有 type（os/browser/ip/device）继续用 app.base 双语词条', async () => {
    for (const [type, label] of [
      ['os', '操作系统'],
      ['browser', '浏览器'],
      ['ip', 'IP地址'],
      ['device', '设备'],
    ] as const) {
      const container = mount(type)
      await flush()
      expect(find(container, 'result-description')?.textContent, type).toBe(
        `禁止访问原因：${label}`,
      )
    }
  })

  it('resolver copy key 有翻译时优先使用（errors.notAllowed.* 一旦入 seed 即自动升级）', async () => {
    mocks.messages['errors.notAllowed.userAgent.title'] = '客户端不受支持'
    mocks.messages['errors.notAllowed.userAgent.message'] = '请使用受支持的客户端后重试。'
    const container = mount('userAgent')
    await flush()

    expect(find(container, 'result-title')?.textContent).toBe('客户端不受支持')
    expect(find(container, 'result-description')?.textContent).toBe('请使用受支持的客户端后重试。')
  })

  it('未知 type → 退回通用标题 + resolver 通用原因（不再回显 app.base.* 原始 key），不抛错', async () => {
    const container = mount('some-new-type')
    await flush()
    expect(find(container, 'result-title')?.textContent).toBe('禁止访问系统')
    expect(find(container, 'result-description')?.textContent).toBe('禁止访问原因：访问受限')
    expect(container.textContent ?? '').not.toContain('app.base.some-new-type')
  })
})

describe('notAllowed 页：旧设备 type 链接兼容 + 按钮动作', () => {
  it('?type=deviceBanned → showDevicePage(device-blocked, 40607)', async () => {
    mount('deviceBanned')
    await flush()
    expect(mocks.showDevicePage).toHaveBeenCalledWith({ page: 'device-blocked', code: 40607 })
  })

  it('?type=deviceLocked → showDevicePage(device-locked, 40606)', async () => {
    mount('deviceLocked')
    await flush()
    expect(mocks.showDevicePage).toHaveBeenCalledWith({ page: 'device-locked', code: 40606 })
  })

  it('「返回」调用 Signout；「联系管理员」保持旧行为（warning: wip）', async () => {
    const container = mount('os')
    await flush()
    find(container, 'not-allowed-back')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(mocks.signout).toHaveBeenCalledTimes(1)

    find(container, 'not-allowed-contact')!.dispatchEvent(
      new MouseEvent('click', { bubbles: true }),
    )
    await flush()
    expect(mocks.msgWarning).toHaveBeenCalledWith('正在开发中...')
  })
})

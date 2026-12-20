import type { App } from 'vue'
import { describeSessionEndNotice } from '@walnut/error-presentation'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import {
  clearLoginNotice,
  consumeLoginNotice,
  peekLoginNotice,
  rememberLoginNotice,
  resetErrorFlowState,
} from '@/utils/http/business/error-flow-state'
import { loginNoticeFromSessionEnd } from '@/utils/http/business/error-presentation'
import LoginNoticeBanner from '../LoginNoticeBanner.vue'

/**
 * 登录页一次性原因 banner（真实 SFC）：
 * 40102 + revokeReason / 40109 / 40121 / 40123 / 40124 / 40127 的 `describeSessionEndNotice`
 * 文案展示、severity → n-alert type、以及内存态的一次性消费语义。
 */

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
        h('div', { 'data-testid': 'alert-body' }, slots.default?.()),
      ])
  },
})

const mounted: Array<{ app: App; container: HTMLElement }> = []

function mount(notice: ReturnType<typeof loginNoticeFromSessionEnd>) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp({ render: () => h(LoginNoticeBanner, { notice }) })
  app.component('NAlert', NAlertStub)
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
  mocks.messages = {}
})

afterEach(() => {
  for (const { app, container } of mounted.splice(0)) {
    app.unmount()
    container.remove()
  }
})

describe('loginNoticeBanner（session-end notice 展示）', () => {
  it('未入 seed 的词条走 resolver 中文 fallback（40102 forceQuitOnline）', async () => {
    const notice = loginNoticeFromSessionEnd(
      describeSessionEndNotice({ revokeReason: 'forceQuitOnline' }, 40102),
    )
    const container = mount(notice)
    await flush()

    const banner = container.querySelector<HTMLElement>('[data-testid="login-notice"]')
    expect(banner).not.toBeNull()
    expect(banner?.getAttribute('data-alert-type')).toBe('warning')
    expect(container.querySelector('[data-testid="alert-title"]')?.textContent).toBe('已被强制下线')
    expect(container.querySelector('[data-testid="alert-body"]')?.textContent).toContain(
      '您已被管理员强制下线，请重新登录。',
    )
  })

  it('seed 有词条时优先 t(key)（zh）；error severity → alert type=error（40124）', async () => {
    mocks.messages['errors.sessionEnd.rtReuse.title'] = '会话已结束'
    mocks.messages['errors.sessionEnd.rtReuse.message'] =
      '检测到旧令牌重放，本会话已失效，请重新登录。'
    const notice = loginNoticeFromSessionEnd(describeSessionEndNotice(undefined, 40124))
    const container = mount(notice)
    await flush()

    expect(notice.severity).toBe('error')
    expect(
      container.querySelector('[data-testid="login-notice"]')?.getAttribute('data-alert-type'),
    ).toBe('error')
    expect(container.querySelector('[data-testid="alert-title"]')?.textContent).toBe('会话已结束')
    expect(container.querySelector('[data-testid="alert-body"]')?.textContent).toContain(
      '检测到旧令牌重放',
    )
    expect(container.textContent ?? '').not.toContain('errors.sessionEnd.')
  })

  it.each([
    [40109, 'duplicateAuth', '已结束本设备旧会话，请重新登录。'],
    [40121, 'clientMismatch', '登录端与会话不匹配，请使用正确的客户端重新登录。'],
    [40123, 'absoluteExpired', '会话已达到最长有效期，请重新登录。'],
    [40127, 'signKeyRevoked', '会话签名密钥已失效，请重新登录。'],
  ])('%i → 专属原因 banner（%s）', async (code, _reason, expectedMessage) => {
    const container = mount(loginNoticeFromSessionEnd(describeSessionEndNotice(undefined, code)))
    await flush()
    expect(container.querySelector('[data-testid="alert-body"]')?.textContent).toContain(
      expectedMessage,
    )
  })

  it('40102 + revokeReason=credentialChanged（updatePass）→ 账号安全信息已变更', async () => {
    const notice = loginNoticeFromSessionEnd(
      describeSessionEndNotice({ revokeReason: 'updatePass' }, 40102),
    )
    const container = mount(notice)
    await flush()
    expect(container.querySelector('[data-testid="alert-title"]')?.textContent).toBe(
      '账号安全信息已变更',
    )
    expect(container.querySelector('[data-testid="alert-body"]')?.textContent).toContain(
      '账号安全信息已变更，请重新登录。',
    )
  })
})

describe('登录页 notice 内存态：一次性（不写 URL / 不落盘）', () => {
  it('remember → peek 不清 → consume 返回并清空 → 再次 consume 为 null', () => {
    const notice = loginNoticeFromSessionEnd(
      describeSessionEndNotice({ revokeReason: 'versionUpgrade' }, 40102),
    )
    rememberLoginNotice(notice)
    expect(peekLoginNotice()).toBe(notice)
    expect(peekLoginNotice()).toBe(notice)
    expect(consumeLoginNotice()).toBe(notice)
    expect(peekLoginNotice()).toBeNull()
    expect(consumeLoginNotice()).toBeNull()
  })

  it('clearLoginNotice 清空；resetErrorFlowState 复位全部状态', () => {
    rememberLoginNotice(
      loginNoticeFromSessionEnd(describeSessionEndNotice({ revokeReason: 'userKickOther' }, 40102)),
    )
    clearLoginNotice()
    expect(peekLoginNotice()).toBeNull()

    rememberLoginNotice(
      loginNoticeFromSessionEnd(describeSessionEndNotice({ revokeReason: 'userKickOther' }, 40102)),
    )
    resetErrorFlowState()
    expect(peekLoginNotice()).toBeNull()
  })
})

import type { App } from 'vue'
import { describeSessionEndNotice } from '@walnut/error-presentation'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import {
  peekLoginNotice,
  rememberLoginNotice,
  resetErrorFlowState,
} from '@/utils/http/business/error-flow-state'
import { loginNoticeFromSessionEnd } from '@/utils/http/business/error-presentation'
import AuthPage from '../index.vue'

/**
 * 登录页迟到原因升级：refresh 响应晚于 FORCE_QUIT 时，登录页可能已挂载并消费了通用
 * forceQuitOnline；更具体的 40102.revokeReason 随后到达时应升级已展示 banner（仍消费一次），
 * 而迟到的通用 forceQuit 不得把已展示的具体原因降级。真实 `views/auth/index.vue` + 真实
 * error-flow-state / LoginNoticeBanner / error-presentation（只 mock 页面周边依赖）。
 */

vi.mock('untyper', () => ({
  UnTyper: class {
    type() {
      return { go: () => undefined }
    }
  },
}))
vi.mock('@/hooks/app/useAppEnv', () => ({ useAppEnvTitle: () => ({ title: 'Walnut' }) }))
vi.mock('@/locales/index', async () => {
  const { ref } = await import('vue')
  return { useAppI18n: () => ({ t: (key: string) => key, locale: ref('zh') }) }
})
vi.mock('@/utils/window/open', () => ({ openExternalLink: vi.fn() }))
vi.mock('@/views/auth/useDemonstrate', async () => {
  const { ref } = await import('vue')
  return { useDemonstrate: () => ({ signInRef: ref(null) }) }
})
vi.mock('@/views/auth/src/21st/hover-glare-card.vue', async () => {
  const { defineComponent, h: render } = await import('vue')
  return {
    default: defineComponent({
      name: 'HoverGlareCardStub',
      setup:
        (_props, { slots }) =>
        () =>
          render('div', slots.default?.()),
    }),
  }
})
vi.mock('@/views/auth/src/21st/letter-glitch.vue', async () => {
  const { defineComponent, h: render } = await import('vue')
  return {
    default: defineComponent({
      name: 'LetterGlitchStub',
      setup: () => () => render('div'),
    }),
  }
})
vi.mock('@/views/auth/src/index.vue', async () => {
  const { defineComponent, h: render } = await import('vue')
  return {
    default: defineComponent({
      name: 'AuthFormTabStub',
      setup: () => () => render('div', { 'data-testid': 'auth-form-stub' }),
    }),
  }
})

const mounted: Array<{ app: App; container: HTMLElement }> = []

function mountAuth(): HTMLElement {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp({ render: () => h(AuthPage) })
  app.config.warnHandler = () => undefined
  app.mount(container)
  mounted.push({ app, container })
  return container
}

async function flush(): Promise<void> {
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

function forceQuitNotice() {
  return loginNoticeFromSessionEnd(describeSessionEndNotice({ revokeReason: 'forceQuitOnline' }))
}

function userKickOtherNotice() {
  return loginNoticeFromSessionEnd(
    describeSessionEndNotice({ revokeReason: 'userKickOther' }, 40102),
  )
}

function bannerText(container: HTMLElement): string {
  return container.querySelector('[data-testid="login-notice"]')?.textContent ?? ''
}

beforeEach(() => {
  resetErrorFlowState()
})

afterEach(() => {
  for (const { app, container } of mounted.splice(0)) {
    app.unmount()
    container.remove()
  }
  resetErrorFlowState()
})

describe('登录页迟到原因升级（refresh 响应晚于 FORCE_QUIT）', () => {
  it('挂载时已展示 forceQuitOnline → 迟到 40102 userKickOther 升级 banner，且全局 notice 被消费', async () => {
    rememberLoginNotice(forceQuitNotice())
    const container = mountAuth()
    await flush()

    expect(bannerText(container)).toContain('您已被管理员强制下线，请重新登录。')

    // 旧行为：此时登录页已 consume，后到的具体原因只写全局态、banner 仍是通用提示 / 或残留到下次。
    rememberLoginNotice(userKickOtherNotice())
    await flush()

    expect(bannerText(container)).toContain('已在其他设备登录')
    expect(bannerText(container)).toContain('您已在其他设备登录，本会话已结束。')
    expect(peekLoginNotice()).toBeNull()
  })

  it('挂载时无 notice → 迟到具体原因直接出现；随后迟到 forceQuitOnline 不降级当前 banner', async () => {
    const container = mountAuth()
    await flush()
    expect(container.querySelector('[data-testid="login-notice"]')).toBeNull()

    rememberLoginNotice(userKickOtherNotice())
    await flush()
    expect(bannerText(container)).toContain('已在其他设备登录')

    rememberLoginNotice(forceQuitNotice())
    await flush()
    // 具体原因保持展示（全局态里等待消费的 forceQuit 不覆盖当前 banner）。
    expect(bannerText(container)).toContain('已在其他设备登录')
    expect(bannerText(container)).not.toContain('您已被管理员强制下线')
  })
})

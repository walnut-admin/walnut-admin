import type { MiniProgramTestProject } from 'weapp-vite/test'
import type { RuntimeSessionSeed, SeedableRuntimeSession } from './runtime-session-seed'
import path from 'node:path'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestArtifact, createTestProject } from 'weapp-vite/test'
import { createRuntimeSessionSeed, seedRuntimeSession } from './runtime-session-seed'

/**
 * 首页 headless 渲染（/ S9）：真实编译产物 + `@mpcore/test` 模拟器，网络走 `host.request` mock。
 * 用 `renderComponent` 避开 `app.vue` 的登录守卫；页面自身 `onShow` 守卫在无 token 时
 * 会 `reLaunchToLogin()` → `clearKeepAlive()` 推进 keep-alive 会话代数，按 W-04 口径丢弃
 * 在途响应。因此 render 前模拟已登录会话（写入 AT）验证页面数据加载，不依赖过期会话写入。
 */
const APP_ROOT = path.resolve(import.meta.dirname, '..', '..')

const LOCALE_MESSAGES = {
  'menu.title': '首页',
  'menu.profile': '我的',
}

const LOCALE_RESPONSE = {
  code: WalnutAdminConstAppResponseCode.SUCCESS,
  msg: 'ok',
  data: LOCALE_MESSAGES,
}

const TEST_SESSION = {
  accessToken: 'test-access-token',
  // Round6 浏览器式双因子签名需要 sessionKey（随 ACCESS 加密持久化）；空值会触发重新登录守卫。
  sessionKey: 'test-session-key',
  userName: 'tester',
}

let project: MiniProgramTestProject | undefined
let restoreSessionSeed: (() => void) | undefined
let runtimeSeed: RuntimeSessionSeed | undefined

interface SessionLike extends SeedableRuntimeSession {
  reLaunch: (route: string) => unknown
  callWxMethod: (name: string, ...args: unknown[]) => unknown
}

beforeAll(async () => {
  const artifact = await buildTestArtifact({
    cwd: APP_ROOT,
    configFile: 'weapp-vite.config.ts',
  })

  project = createTestProject({
    artifact,
    // 未匹配的请求会被模拟器判错（strictHostMocks）—— 这里只放首页真正会发的契约路由。
    host: {
      request: [
        {
          url: /\/system\/locale\/message\/zh_CN$/,
          method: 'GET',
          statusCode: 200,
          // 模拟器对 mock 响应体做一次 JSON 深拷贝（ArrayBuffer 会退化成 `{}`），所以这里
          // 返回 JSON 文本；wevu 的 fetch shim 会把它包成 Response，再按 text 读取。
          response: () => JSON.stringify(LOCALE_RESPONSE),
        },
        {
          // 已登录会话的业务请求需先签发 per-session signKey（HMAC 签名通道）。
          url: /\/security\/sign\/miniapp\/key$/,
          method: 'POST',
          statusCode: 200,
          response: () =>
            JSON.stringify({
              code: WalnutAdminConstAppResponseCode.SUCCESS,
              msg: 'ok',
              data: {
                signKey: 'test-sign-key',
                signKeyId: 'test-sign-key-id',
                expiresAt: Date.now() + 60 * 60 * 1000,
              },
            }),
        },
      ],
    },
  })

  // 会话种子 = storage-sdk v2 密文 + 固定 test-only keyring 文件（旧明文不再被读取路径长期返回）。
  runtimeSeed = await createRuntimeSessionSeed(JSON.stringify(TEST_SESSION))

  // 模拟器每个 render 新建独立 session（含 storage），没有「渲染前写 storage」的公开选项。
  // 通过 session 原型的 reLaunch（render 的入口）在首次导航前种下 AT，让页面守卫看到
  // 已登录会话；用例结束/afterAll 恢复原型，避免影响同进程其他套件。
  const probe = await project.renderComponent('/pages/about/index')
  const probeSession = (probe.page as unknown as { session: SessionLike }).session
  const prototype = Object.getPrototypeOf(probeSession) as {
    reLaunch: (route: string) => unknown
  }
  const originalReLaunch = prototype.reLaunch
  prototype.reLaunch = function (this: SessionLike, route: string) {
    seedRuntimeSession(this, runtimeSeed!)
    return originalReLaunch.call(this, route)
  }
  restoreSessionSeed = () => {
    prototype.reLaunch = originalReLaunch
  }
  await probe.close()
})

afterAll(async () => {
  restoreSessionSeed?.()
  await project?.close()
})

describe('首页 headless 渲染（weapp-vite/test）', () => {
  it('渲染页面壳、共享层探针与 mock 语言包结果', async () => {
    const result = await project!.renderComponent('/pages/home/index')

    try {
      // PageShell 的标题 / 副标题来自本地组件 slot 投影（组件样式与 slot 元数据）。
      expect(result.screen.getByText('首页').textContent.trim()).toBe('首页')
      expect(result.screen.getByText('weapp-vite + wevu + Wot UI').textContent.trim()).toBe(
        'weapp-vite + wevu + Wot UI',
      )

      // 共享层探针：`@walnut/utils` 的 stripApiPrefix 与 `@walnut/types` 的 Fn 都在页面里执行。
      expect(result.screen.getByText('stripApiPrefix')).toBeDefined()
      expect(result.screen.getByText('/system/locale/message/zh_CN')).toBeDefined()
      expect(result.screen.getByText('WALNUT')).toBeDefined()

      // mock 的语言包经 axios → wx.request → 信封解包后进入页面状态。
      const summary = await result.screen.findByText(/^共 2 条消息$/)
      expect(summary.textContent.trim()).toBe('共 2 条消息')
      expect(result.screen.getByText(/^示例 key：menu\.title、menu\.profile$/)).toBeDefined()

      // 未登录没有权限投影数据：回落 registry 默认 tab（无动态二级入口），页面不崩。
      // 真实 /auth/permissions → 入口投影的路径由纯逻辑单测覆盖。
      expect(() => result.screen.getByText('动态入口（菜单投影）')).toThrow()
    } finally {
      await result.close()
    }
  })

  it('wd-button 等 Wot UI 组件进入编译产物并可渲染', async () => {
    const result = await project!.renderComponent('/pages/home/index')

    try {
      // wd-button 由 weapp-vite 的 resolver 登记进页面 JSON；模拟器挂载后应能查到
      // 它的原生 button 节点，且 mock 请求成功后按钮文案切回「刷新」。
      const button = await result.screen.findByRole('button', { name: '刷新' })
      expect(button.textContent.trim()).toBe('刷新')
    } finally {
      await result.close()
    }
  })
})

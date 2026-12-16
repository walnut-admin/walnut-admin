import type { MiniProgram, Page } from '@weapp-vite/miniprogram-automator'
import { Buffer } from 'node:buffer'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { WalnutAdminConstAppTokenKey } from '@walnut/contract'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

/**
 * 微信开发者工具冒烟（automator 挂点）。
 *
 * 前置（缺一项就整组 skip，并在控制台写明缺什么）：
 *   1. `pnpm --filter @walnut/miniapp build:weapp` 出过 dist（`dist/app.json` 存在）；
 *   2. 本机装了微信开发者工具；
 *   3. 开发者工具「设置 → 安全设置」打开了 **CLI / HTTP 调用**（服务端口）。
 *
 * 打开的是**应用根目录**（`apps/miniapp`），不是 `dist`：weapp-vite 不往产物复制
 */
const PROJECT_PATH = path.resolve(import.meta.dirname, '..')
const DIST_APP_JSON = path.join(PROJECT_PATH, 'dist', 'app.json')

// automator 默认 30s 就放弃；DevTools 冷启动（首次拉起 IDE + 打开项目 + 编译）会超过
// 这个值，超时后窗口才就绪、留下占端口的自动化会话。给足 3 分钟，hookTimeout 同步放宽。
const LAUNCH_TIMEOUT = 180_000
const devtoolsPort = process.env.MINIAPP_DEVTOOLS_PORT
  ? Number(process.env.MINIAPP_DEVTOOLS_PORT)
  : undefined

/** Windows 默认安装路径（x86）优先；也列出 x64 与 macOS 的常见位置。 */
const CLI_CANDIDATES = [
  process.env.MINIAPP_DEVTOOLS_CLI,
  'C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat',
  'C:/Program Files/Tencent/微信web开发者工具/cli.bat',
  '/Applications/wechatwebdevtools.app/Contents/MacOS/cli',
].filter((candidate): candidate is string => Boolean(candidate))

const cliPath = CLI_CANDIDATES.find((candidate) => existsSync(candidate))
const distReady = existsSync(DIST_APP_JSON)

function skipReason(): string | null {
  if (!distReady) {
    return `找不到 ${DIST_APP_JSON} —— 先跑 \`pnpm --filter @walnut/miniapp build:weapp\``
  }
  if (!cliPath) {
    return `未找到微信开发者工具 CLI（尝试过：\n    ${CLI_CANDIDATES.join('\n    ')}）\n  装好工具后在「设置 → 安全设置」打开「服务端口 / CLI」，或用 MINIAPP_DEVTOOLS_CLI 指向 cli.bat`
  }
  return null
}

const reason = skipReason()
if (reason) {
  console.warn(`\n[miniapp:test:weapp] 跳过：${reason}\n`)
}

const suite = reason ? describe.skip : describe
let miniProgram: MiniProgram | undefined

/** automator 的 Page.path 可能带前导 `/`，统一成 app.json 里的路由写法。 */
function normalizeRoute(route: string): string {
  return route.replace(/^\/+|\/+$/g, '')
}

/**
 * AppService 回调里用到的小程序全局。tsconfig.node.json 只声明 Node 类型
 * （test 目录不引 miniprogram-api-typings），这里按实际用面做最小声明；
 * `declare` 只在类型层，函数序列化到 DevTools 后仍读真实全局。
 */
declare const getCurrentPages: () => Array<
  { route?: string; performSignout?: () => void } | undefined
>

/** 读当前页面栈顶路由（与守卫里的 `getCurrentRoute` 同口径）。 */
async function readCurrentRoute(): Promise<string> {
  const route = (await miniProgram!.evaluate(() => {
    const pages = getCurrentPages()
    return pages.length > 0 ? (pages[pages.length - 1]?.route ?? '') : ''
  })) as string
  return normalizeRoute(route)
}

/**
 * 轮询等待路由变成目标页。守卫的 reLaunch 发生在页面 onShow 之后（与渲染 / 请求
 * 同帧竞争），DevTools 下实测有约 1s 的延迟，不能一次断言。
 */
async function waitForRoute(expected: string, timeout = 10_000): Promise<string> {
  const deadline = Date.now() + timeout
  let last = ''
  while (Date.now() < deadline) {
    last = await readCurrentRoute()
    if (last === expected) return last
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return last
}

/** 轮询页面 data 到满足谓词（页面 setup 就绪 / 异步状态迁移）。 */
async function waitForPageData(
  page: Page,
  predicate: (data: Record<string, unknown>) => boolean,
  timeout = 15_000,
): Promise<Record<string, unknown> | undefined> {
  const deadline = Date.now() + timeout
  let data: Record<string, unknown> | undefined
  while (Date.now() < deadline) {
    data = (await page.data()) as Record<string, unknown> | undefined
    if (data && predicate(data)) return data
    await page.waitFor(200)
  }
  return data
}

/**
 * DevTools 冷启动 / 编译尚未完成时首次 reLaunch 可能丢命令（停在原页面）；失败后重试一次。
 */
async function reLaunchWithRetry(url: string, attempts = 2): Promise<Page> {
  let lastError: unknown
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const page = await miniProgram!.reLaunch(url)
      if (normalizeRoute(page.path) === normalizeRoute(url)) return page
    } catch (error) {
      lastError = error
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw lastError instanceof Error ? lastError : new Error(`reLaunch ${url} failed`)
}

/** wx.scanCode / wx.request 的 mock 入参与返回形状（只声明测试用到的字段）。 */
interface ScanCodeMockResult {
  result: string
  scanType: string
  charSet: string
  errMsg: string
}

interface ScanCodeMockOptions {
  success?: (result: ScanCodeMockResult) => void
  complete?: (result: ScanCodeMockResult) => void
}

interface RequestMockResult {
  data: string
  statusCode: number
  header: Record<string, string>
  errMsg: string
}

interface RequestMockOptions {
  url?: string
  method?: string
  data?: unknown
  success?: (result: RequestMockResult) => void
  complete?: (result: RequestMockResult) => void
}

interface CapturedRequest {
  url?: string
  method?: string
  data?: unknown
}

/** automator 里读到的 custom-tab-bar 实例 data 探针形状。 */
interface TabBarProbeData {
  tabs?: { pageKey: string }[]
  selected?: number
}

/** 组件注册是构建期 JSON 行为（AGENTS「组件注册」段）：读产物确认 usingComponents。 */
function readUsingComponents(route: string): Record<string, string> {
  const jsonPath = path.join(PROJECT_PATH, 'dist', `${route}.json`)
  const parsed = JSON.parse(readFileSync(jsonPath, 'utf8')) as {
    usingComponents?: Record<string, string>
  }
  return parsed.usingComponents ?? {}
}

/**
 * 轮询读取当前页 custom-tab-bar 实例的 data（glass-easel 下 getTabBar 可能晚于 onShow；
 * e2e 只做 data 探针，不做跨组件文本断言）。
 */
async function readTabBarData(timeout = 5_000): Promise<TabBarProbeData | null> {
  const deadline = Date.now() + timeout
  let data: TabBarProbeData | null = null
  while (Date.now() < deadline) {
    data = (await miniProgram!.evaluate(() => {
      const pages = getCurrentPages()
      const current = pages[pages.length - 1] as unknown as {
        getTabBar?: () => { data?: { tabs?: { pageKey: string }[]; selected?: number } } | null
      }
      const tabBar = current?.getTabBar?.()
      return tabBar?.data ?? null
    })) as TabBarProbeData | null
    if (data?.tabs?.length) return data
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return data
}

/**
 * 构建产物层的 registry / custom-tab-bar 守卫：不依赖 DevTools，只要 `dist` 存在就跑
 * （`test:weapp` 会先 `build:weapp`；单独跑 e2e 且无 dist 时整组 skip）。
 */
describe.skipIf(!distReady)('构建产物：registry 生成的 app.json 与 custom-tab-bar', () => {
  it('pages / tabBar.list 与 registry 一致，about 在 login 之前', () => {
    const appJson = JSON.parse(readFileSync(DIST_APP_JSON, 'utf8')) as {
      pages: string[]
      tabBar: { custom?: boolean; list: { pagePath: string }[] }
    }

    expect(appJson.pages).toEqual([
      'pages/home/index',
      'pages/components/index',
      'pages/profile/index',
      'pages/about/index',
      'pages/login/index',
      'pages/password/index',
      'pages/scan/index',
      'pages/mfa/index',
      'pages/legal/index',
    ])
    expect(appJson.tabBar.custom).toBe(true)
    expect(appJson.tabBar.list.map((item) => item.pagePath)).toEqual([
      'pages/home/index',
      'pages/components/index',
      'pages/profile/index',
    ])
  })

  it('custom-tab-bar 自动产出 4 件套，json 标记 component', () => {
    const dir = path.join(PROJECT_PATH, 'dist', 'custom-tab-bar')
    for (const ext of ['js', 'json', 'wxml', 'wxss']) {
      expect(existsSync(path.join(dir, `index.${ext}`))).toBe(true)
    }
    const json = JSON.parse(readFileSync(path.join(dir, 'index.json'), 'utf8')) as {
      component?: boolean
    }
    expect(json.component).toBe(true)
  })
})

/**
 * 首页的请求是异步的：等页面数据就绪且 status 离开 loading，避免固定 500ms 在慢机器上
 * 截到中间态（或页面尚未挂载时读到 undefined）。
 */
async function waitForHomeSettled(page: Page, timeout = 15_000) {
  const deadline = Date.now() + timeout
  let data: Record<string, unknown> | undefined
  while (Date.now() < deadline) {
    data = (await page.data()) as Record<string, unknown> | undefined
    if (data && data.status !== 'loading') {
      return data
    }
    await page.waitFor(200)
  }
  return data
}

/**
 * 扫码 / 签名相关的存储键（与 `src/api/auth-token.ts`、contract 的 token-key 同值）。
 * e2e 配置不经过 `@` 别名，这里不直接 import 页面侧模块。
 */
const SIGN_KEY_STORAGE_KEY = 'WALNUT_MINI_SIGN_KEY'
const REFRESH_TOKEN_STORAGE_KEY = WalnutAdminConstAppTokenKey.REFRESH

/** 构造可被 `decodeAccessTokenPayload` 解出的 admin realm JWT stub（只解码不验签）。 */
function createAdminStubJwt(): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(
    JSON.stringify({
      userId: 'e2e-user',
      userName: 'e2e',
      roleIds: [],
      roleNames: [],
      currentRole: null,
      roleMode: 'single',
      realm: 'admin',
      mfaSetup: true,
      mfaVerified: true,
    }),
  ).toString('base64url')
  return `${header}.${payload}.e2e-signature`
}

const STUB_ACCESS_TOKEN = createAdminStubJwt()

/** 清掉所有会话级存储（AT / RT / signKey），避免用例之间相互污染。 */
async function clearE2EStubSession() {
  await miniProgram!.callWxMethod('removeStorageSync', WalnutAdminConstAppTokenKey.ACCESS)
  await miniProgram!.callWxMethod('removeStorageSync', REFRESH_TOKEN_STORAGE_KEY)
  await miniProgram!.callWxMethod('removeStorageSync', SIGN_KEY_STORAGE_KEY)
}

/**
 * 种 admin realm JWT stub + 未过期 signKey：真 OPAQUE 登录在 DevTools 不可完成。
 * 必须带 signKey，否则已登录请求先签 signKey，占位域名不可达触发
 * `endAuthSession()` 清 token 并回登录页（此前用例级联失败的根因）。
 */
async function seedE2EStubToken() {
  await miniProgram!.callWxMethod(
    'setStorageSync',
    WalnutAdminConstAppTokenKey.ACCESS,
    JSON.stringify({ accessToken: STUB_ACCESS_TOKEN, sessionKey: '', userName: 'e2e' }),
  )
  await miniProgram!.callWxMethod(
    'setStorageSync',
    SIGN_KEY_STORAGE_KEY,
    JSON.stringify({
      signKey: 'e2e-sign-key',
      signKeyId: 'e2e-sign-key-id',
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    }),
  )
}

suite('weapp 冒烟（微信开发者工具 automator）', () => {
  beforeAll(async () => {
    const { Automator } = await import('@weapp-vite/miniprogram-automator')
    miniProgram = await new Automator().launch({
      cliPath: cliPath!,
      projectPath: PROJECT_PATH,
      timeout: LAUNCH_TIMEOUT,
      ...(devtoolsPort === undefined ? {} : { port: devtoolsPort }),
    })
  })

  beforeEach(async () => {
    // DevTools 会复用项目 storage：每个用例从「无会话」开始，登录态由用例自己种。
    await clearE2EStubSession()
  })

  afterAll(async () => {
    await miniProgram?.close()
  })

  it('未登录时登录页可直接 reLaunch（守卫的放行终点）', async () => {
    // 放在第一个用例：无 token 进登录页不会被再重定向。
    const page = await miniProgram!.reLaunch('/pages/login/index')
    await page.waitFor(500)
    expect(normalizeRoute(page.path)).toBe('pages/login/index')

    const loginComponents = readUsingComponents('pages/login/index')
    expect(loginComponents['page-shell']).toBe('/components/PageShell/index')
    expect(loginComponents['wd-input']).toBeTruthy()
    expect(loginComponents['wd-button']).toBeTruthy()
    // 登录页已改为手机 / 邮箱 OTP + 密码双模式，不再有 wd-switch（读 dist/json 为准）。
    expect(loginComponents['wd-switch']).toBeUndefined()
  })

  it('首页渲染 PageShell、共享层探针与 Wot UI 组件', async () => {
    await seedE2EStubToken()
    const page = await miniProgram!.reLaunch('/pages/home/index')
    await page.waitFor(500)
    expect(normalizeRoute(page.path)).toBe('pages/home/index')

    // 共享层（@walnut/utils 的 stripApiPrefix / @walnut/types 的 Fn）在运行期真的执行了：
    // 页面 data 由 setup 暴露，值直接断言。
    const data = await waitForHomeSettled(page)
    expect(data).toBeDefined()
    expect(data?.apiPathProbe).toBe('/system/locale/message/zh_CN')
    expect(data?.fnProbe).toBe('WALNUT')

    // L1 判据：真实请求要么成功（拿到语言包），要么失败态可读 —— 不允许白屏 / 卡在 loading。
    expect(['success', 'error']).toContain(data?.status)
    if (data?.status === 'success') {
      expect(data.messageCount).toBeGreaterThan(0)
      expect((data.sampleKeys as unknown[] | undefined)?.length).toBeGreaterThan(0)
    } else {
      expect((data?.errorMessage as string | undefined)?.length).toBeGreaterThan(0)
    }

    // 组件挂载的运行期查询（page.$ / renderedNodes）在 DevTools 2.02.2611301 上恒为空：
    // page-frame 定向协议返回 null，AppService 的 selector query 不回调（同一构建的
    // 截图能正常渲染三 tab / PageShell / Wot UI）。因此组件断言读构建产物的
    const homeComponents = readUsingComponents('pages/home/index')
    expect(homeComponents['page-shell']).toBe('/components/PageShell/index')
    expect(homeComponents['wd-button']).toBeTruthy()
    expect(homeComponents['wd-cell']).toBeTruthy()
  })

  it('菜单投影的二级页 about 可通过 navigateTo 到达', async () => {
    await seedE2EStubToken()
    const home = await miniProgram!.reLaunch('/pages/home/index')
    await home.waitFor(500)
    expect(normalizeRoute(home.path)).toBe('pages/home/index')

    const page = await miniProgram!.navigateTo('/pages/about/index')
    await page.waitFor(500)
    expect(normalizeRoute(page.path)).toBe('pages/about/index')

    const components = readUsingComponents('pages/about/index')
    expect(components['page-shell']).toBe('/components/PageShell/index')
  })

  it('custom-tab-bar 实例按投影渲染 3 个 tab，切换后选中态跟随', async () => {
    await seedE2EStubToken()
    const home = await miniProgram!.reLaunch('/pages/home/index')
    await home.waitFor(800)

    const homeData = await readTabBarData()
    expect(homeData?.tabs?.map((tab) => tab.pageKey)).toEqual([
      'miniapp/home',
      'miniapp/components',
      'miniapp/profile',
    ])
    expect(homeData?.selected).toBe(0)

    const components = await miniProgram!.switchTab('/pages/components/index')
    await components.waitFor(500)
    expect((await readTabBarData())?.selected).toBe(1)

    const profile = await miniProgram!.switchTab('/pages/profile/index')
    await profile.waitFor(500)
    expect((await readTabBarData())?.selected).toBe(2)
  })

  it('三个 tab 均可 switchTab / reLaunch 到新页面', async () => {
    await seedE2EStubToken()
    // tabBar 页之间用 switchTab；首页用 reLaunch 验证冷启动路径。
    const home = await miniProgram!.reLaunch('/pages/home/index')
    await home.waitFor(500)
    expect(normalizeRoute(home.path)).toBe('pages/home/index')

    const components = await miniProgram!.switchTab('/pages/components/index')
    await components.waitFor(500)
    expect(normalizeRoute(components.path)).toBe('pages/components/index')
    const componentPageComponents = readUsingComponents('pages/components/index')
    expect(componentPageComponents['wd-button']).toBeTruthy()
    expect(componentPageComponents['wd-input']).toBeTruthy()

    const profile = await miniProgram!.switchTab('/pages/profile/index')
    await profile.waitFor(500)
    expect(normalizeRoute(profile.path)).toBe('pages/profile/index')

    // 构建信息 / 共享契约页展示的是编译期注入值。
    const profileData = await profile.data()
    expect(profileData.localeMessageRoute).toBe('/system/locale/message')
    expect(profileData.locales).toContain('zh_CN')
  })

  it('外部清 token 后切 tab 会被页面级守卫弹回登录页', async () => {
    // 种 token 进首页，并等首页请求落定 —— 请求拦截器会调用 getAccessToken()，
    // 旧实现会在这里把会话固化进模块级 memo（用户报的 bug 的根因之一）。
    await seedE2EStubToken()
    const home = await miniProgram!.reLaunch('/pages/home/index')
    await home.waitFor(500)
    expect(normalizeRoute(home.path)).toBe('pages/home/index')
    await waitForHomeSettled(home)

    // 模拟「退出登录只有 storage 被清掉」：绕过 store.clear()，直接删 storage 键。
    // 没有模块级 memo 时，下一次 getAccessToken() 必须立即看到空值。
    await miniProgram!.callWxMethod('removeStorageSync', WalnutAdminConstAppTokenKey.ACCESS)
    expect(
      await miniProgram!.callWxMethod('getStorageSync', WalnutAdminConstAppTokenKey.ACCESS),
    ).toBe('')

    // 页面 onShow 守卫在切 tab 时触发（App.onShow 不会触发），应 reLaunch 到登录页。
    // switchTab 本身可能因守卫的 reLaunch 而等待目标路由超时，断言以最终路由为准。
    const components = await miniProgram!
      .switchTab('/pages/components/index')
      .catch(() => undefined)
    if (components) await components.waitFor(300).catch(() => undefined)
    expect(await waitForRoute('pages/login/index')).toBe('pages/login/index')
  })

  it('「我的」页退出登录后立即回登录页，再回主包页面仍被拦截', async () => {
    await seedE2EStubToken()
    const home = await miniProgram!.reLaunch('/pages/home/index')
    await home.waitFor(500)
    expect(normalizeRoute(home.path)).toBe('pages/home/index')
    await waitForHomeSettled(home)

    const profile = await miniProgram!.switchTab('/pages/profile/index')
    await profile.waitFor(500)
    expect(normalizeRoute(await readCurrentRoute())).toBe('pages/profile/index')

    // wevu setup 方法不挂在 Page.prototype 上，callMethod 不可用；走 AppService evaluate。
    const invoked = (await miniProgram!.evaluate(() => {
      const pages = getCurrentPages()
      const current = pages[pages.length - 1]
      if (typeof current?.performSignout !== 'function') return false
      current.performSignout()
      return true
    })) as boolean
    expect(invoked).toBe(true)

    // 退出登录必须同步清 token + reLaunch 登录页，不允许停留在「已退出但首页可进」。
    expect(await waitForRoute('pages/login/index')).toBe('pages/login/index')
    expect(
      await miniProgram!.callWxMethod('getStorageSync', WalnutAdminConstAppTokenKey.ACCESS),
    ).toBe('')

    // 退出后任何主包入口都不可见：switchTab 触发页面 onShow 守卫，直接弹回登录页。
    // （首页实例被复用也不会放行 —— 这正是 App.onShow 覆盖不到的场景。）
    const homeAgain = await miniProgram!.switchTab('/pages/home/index').catch(() => undefined)
    if (homeAgain) await homeAgain.waitFor(300).catch(() => undefined)
    expect(await waitForRoute('pages/login/index')).toBe('pages/login/index')
  })

  it('扫码页：mock wx.scanCode 返回深链后解析 ticket 并进入确认页（不依赖后端）', async () => {
    await seedE2EStubToken()

    const ticket = 'qr-e2e-ticket-0123456789abcdefghijklmnopqrstuvwxyz'

    try {
      // mockWxMethod 的函数会被序列化进 DevTools（无法闭包外部变量）且入参里的回调函数
      // 不会跨边界保留：函数返回值会作为 API 结果分发给 success —— 所以响应字面量直接
      // 内联在函数体内，同时兼容「有 success 回调」的宿主版本。
      await miniProgram!.mockWxMethod(
        'scanCode',
        (options: ScanCodeMockOptions): ScanCodeMockResult => {
          const result: ScanCodeMockResult = {
            result: 'walnut-admin://auth/qr#t=qr-e2e-ticket-0123456789abcdefghijklmnopqrstuvwxyz',
            scanType: 'QR_CODE',
            charSet: 'utf-8',
            errMsg: 'scanCode:ok',
          }
          Promise.resolve().then(() => {
            options.success?.(result)
            options.complete?.(result)
          })
          return result
        },
      )

      await miniProgram!.mockWxMethod(
        'request',
        (options: RequestMockOptions): RequestMockResult => {
          const url = String(options.url ?? '')

          if (!url.includes('/auth/qr/scan')) {
            return {
              data: '',
              statusCode: 502,
              header: {},
              errMsg: 'request:fail e2e-mock-unhandled',
            }
          }

          const scope = globalThis as { __e2eQrScanRequest?: unknown }
          scope.__e2eQrScanRequest = {
            url,
            method: options.method,
            data: options.data,
          }

          const now = Date.now()
          const response: RequestMockResult = {
            data: JSON.stringify({
              code: 20000,
              msg: 'ok',
              data: {
                state: 'ATTACHED',
                version: 3,
                matchCode: '123456',
                origin: 'https://admin.example.com',
                uaLabel: 'Chrome 142 / Windows',
                region: 'Shanghai',
                createdAt: now,
                expiresAt: now + 120_000,
                account: { userNameMasked: 'a***n' },
              },
            }),
            statusCode: 200,
            header: { 'content-type': 'application/json' },
            errMsg: 'request:ok',
          }
          Promise.resolve().then(() => {
            options.success?.(response)
            options.complete?.(response)
          })
          return response
        },
      )

      const page = await reLaunchWithRetry('/pages/scan/index')
      expect(normalizeRoute(page.path)).toBe('pages/scan/index')

      // 进入确认页即证明：scanCode → parseQrLoginPayload 成功 → ticket 已发给 /auth/qr/scan。
      const data = await waitForPageData(page, (current) => current.phase === 'confirm')
      expect(data?.phase).toBe('confirm')
      expect(data?.errorCode ?? null).toBeNull()
      const scan = data?.scan as
        | { matchCode?: string; origin?: string; account?: { userNameMasked?: string } }
        | undefined
      expect(scan?.matchCode).toBe('123456')
      expect(scan?.origin).toBe('https://admin.example.com')
      expect(scan?.account?.userNameMasked).toBe('a***n')

      // 断言解析出的 ticket 原样进入 /auth/qr/scan 请求体。
      const captured = (await miniProgram!.evaluate(
        () => (globalThis as { __e2eQrScanRequest?: CapturedRequest }).__e2eQrScanRequest ?? null,
      )) as CapturedRequest | null
      expect(captured?.url).toContain('/auth/qr/scan')
      const body =
        typeof captured?.data === 'string'
          ? (JSON.parse(captured.data) as { ticket?: string })
          : (captured?.data as { ticket?: string } | undefined)
      expect(body?.ticket).toBe(ticket)
    } finally {
      await miniProgram!.restoreWxMethod('scanCode').catch(() => undefined)
      await miniProgram!.restoreWxMethod('request').catch(() => undefined)
      await miniProgram!
        .evaluate(() => {
          delete (globalThis as { __e2eQrScanRequest?: unknown }).__e2eQrScanRequest
        })
        .catch(() => undefined)
    }
  })
})

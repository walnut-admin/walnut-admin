import type { MiniProgram, Page } from '@weapp-vite/miniprogram-automator'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * 微信开发者工具冒烟（automator 挂点）。
 *
 * 前置（缺一项就整组 skip，并在控制台写明缺什么）：
 *   1. `pnpm --filter @walnut/miniapp build:weapp` 出过 dist（`dist/app.json` 存在）；
 *   2. 本机装了微信开发者工具；
 *   3. 开发者工具「设置 → 安全设置」打开了 **CLI / HTTP 调用**（服务端口）。
 *
 * 打开的是**应用根目录**（`apps/miniapp`），不是 `dist`：weapp-vite 不往产物复制
 * `project.config.json`（S10 / D17），DevTools 依据根目录那份的 `miniprogramRoot: "dist/"`
 * 找编译产物。若改成打开 `dist`，DevTools 找不到项目配置。
 *
 * cliPath 可被 `MINIAPP_DEVTOOLS_CLI` 覆盖；端口可用 `MINIAPP_DEVTOOLS_PORT` 覆盖。
 * 未指定端口时交给 automator 自选空闲端口（9420 起），避免残留的自动化窗口占住端口。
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

/** 组件注册是构建期 JSON 行为（AGENTS「组件注册」段）：读产物确认 usingComponents。 */
function readUsingComponents(route: string): Record<string, string> {
  const jsonPath = path.join(PROJECT_PATH, 'dist', `${route}.json`)
  const parsed = JSON.parse(readFileSync(jsonPath, 'utf8')) as {
    usingComponents?: Record<string, string>
  }
  return parsed.usingComponents ?? {}
}

/** 首页的请求是异步的：等 status 离开 loading，避免固定 500ms 在慢机器上截到中间态。 */
async function waitForHomeSettled(page: Page) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const data = await page.data()
    if (data.status !== 'loading') {
      return data
    }
    await page.waitFor(200)
  }
  return await page.data()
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

  afterAll(async () => {
    await miniProgram?.close()
  })

  it('首页渲染 PageShell、共享层探针与 Wot UI 组件', async () => {
    const page = await miniProgram!.reLaunch('/pages/home/index')
    await page.waitFor(500)
    expect(normalizeRoute(page.path)).toBe('pages/home/index')

    // 共享层（@walnut/utils 的 stripApiPrefix / @walnut/types 的 Fn）在运行期真的执行了：
    // 页面 data 由 setup 暴露，值直接断言。
    const data = await waitForHomeSettled(page)
    expect(data.apiPathProbe).toBe('/system/locale/message/zh_CN')
    expect(data.fnProbe).toBe('WALNUT')

    // L1 判据：真实请求要么成功（拿到语言包），要么失败态可读 —— 不允许白屏 / 卡在 loading。
    expect(['success', 'error']).toContain(data.status)
    if (data.status === 'success') {
      expect(data.messageCount).toBeGreaterThan(0)
      expect(data.sampleKeys.length).toBeGreaterThan(0)
    } else {
      expect(data.errorMessage.length).toBeGreaterThan(0)
    }

    // 组件挂载的运行期查询（page.$ / renderedNodes）在 DevTools 2.02.2611301 上恒为空：
    // page-frame 定向协议返回 null，AppService 的 selector query 不回调（同一构建的
    // 截图能正常渲染三 tab / PageShell / Wot UI）。因此组件断言读构建产物的
    // usingComponents —— 组件注册本来就是构建期 JSON 行为（AGENTS 的 D18 约束）。
    const homeComponents = readUsingComponents('pages/home/index')
    expect(homeComponents['page-shell']).toBe('/components/PageShell/index')
    expect(homeComponents['wd-button']).toBeTruthy()
    expect(homeComponents['wd-cell']).toBeTruthy()
  })

  it('三个 tab 均可 switchTab / reLaunch 到新页面', async () => {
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
})

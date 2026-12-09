import type { MiniProgram } from '@weapp-vite/miniprogram-automator'
import { existsSync } from 'node:fs'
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
 */
const PROJECT_PATH = path.resolve(import.meta.dirname, '..')
const DIST_APP_JSON = path.join(PROJECT_PATH, 'dist', 'app.json')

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

suite('weapp 冒烟（微信开发者工具 automator）', () => {
  beforeAll(async () => {
    const { Automator } = await import('@weapp-vite/miniprogram-automator')
    miniProgram = await new Automator().launch({
      cliPath: cliPath!,
      projectPath: PROJECT_PATH,
      port: Number(process.env.MINIAPP_DEVTOOLS_PORT ?? 9420),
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
    const data = await page.data()
    expect(data.apiPathProbe).toBe('/system/locale/message/zh_CN')
    expect(data.fnProbe).toBe('WALNUT')

    // PageShell 与 Wot UI 组件由 weapp-vite 编译进渲染树。`renderedNodes()` 会跨自定义组件
    // 遍历（slot 内容在 scoped-slot 组件里，page.$ 的 page 作用域看不到）。
    expect((await page.renderedNodes('page-shell')).length).toBeGreaterThan(0)
    expect((await page.renderedNodes('wd-button')).length).toBeGreaterThan(0)
    expect((await page.renderedNodes('wd-cell')).length).toBeGreaterThan(0)
  })

  it('三个 tab 均可 switchTab / reLaunch 到新页面', async () => {
    // tabBar 页之间用 switchTab；首页用 reLaunch 验证冷启动路径。
    const home = await miniProgram!.reLaunch('/pages/home/index')
    await home.waitFor(500)
    expect(normalizeRoute(home.path)).toBe('pages/home/index')

    const components = await miniProgram!.switchTab('/pages/components/index')
    await components.waitFor(500)
    expect(normalizeRoute(components.path)).toBe('pages/components/index')
    expect((await components.renderedNodes('wd-button')).length).toBeGreaterThan(0)
    expect((await components.renderedNodes('wd-input')).length).toBeGreaterThan(0)

    const profile = await miniProgram!.switchTab('/pages/profile/index')
    await profile.waitFor(500)
    expect(normalizeRoute(profile.path)).toBe('pages/profile/index')

    // 构建信息 / 共享契约页展示的是编译期注入值。
    const profileData = await profile.data()
    expect(profileData.localeMessageRoute).toBe('/system/locale/message')
    expect(profileData.locales).toContain('zh_CN')
  })
})

import type { Element, MiniProgram } from '@weapp-vite/miniprogram-automator'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * 微信开发者工具冒烟（automator 挂点，2026-12-04 M2）。
 *
 * 前置（缺一项就整组 skip，并在控制台写明缺什么）：
 *   1. `pnpm --filter @walnut/miniapp build:weapp` 出过 dist；
 *   2. 本机装了微信开发者工具；
 *   3. 开发者工具「设置 → 安全设置」打开了 **CLI / HTTP 调用**（服务端口）。
 *
 * cliPath 可被 `MINIAPP_DEVTOOLS_CLI` 覆盖；`projectPath` 指向**编译产物工程**（dist）——
 * Taro 会在 dist 生成一份 miniprogramRoot=./ 的 project.config.json（taro issue #4439）。
 */
const PROJECT_PATH = path.resolve(import.meta.dirname, '..', 'dist')

/** Windows 默认安装路径（x86）优先；也列出 x64 与 macOS 的常见位置。 */
const CLI_CANDIDATES = [
  process.env.MINIAPP_DEVTOOLS_CLI,
  'C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat',
  'C:/Program Files/Tencent/微信web开发者工具/cli.bat',
  '/Applications/wechatwebdevtools.app/Contents/MacOS/cli',
].filter((candidate): candidate is string => Boolean(candidate))

const cliPath = CLI_CANDIDATES.find((candidate) => existsSync(candidate))
const distReady = existsSync(path.join(PROJECT_PATH, 'app.json'))

function skipReason(): string | null {
  if (!distReady) {
    return `找不到 ${PROJECT_PATH}/app.json —— 先跑 \`pnpm --filter @walnut/miniapp build:weapp\``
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

  it('首页渲染 app 名与共享层（contract / utils）的真实值', async () => {
    const page = await miniProgram!.reLaunch('/pages/index/index')
    await page.waitFor(500)

    const title = await (await page.$('.title'))?.text()
    expect(title).toBe('Walnut Mini')

    // 本包的 `$$` 在 d.ts 里返回 `any`（运行时是 Element[]），显式标注入参类型。
    const values = (await page.$$('.value')).map((element: Element) => element.text())
    const text = (await Promise.all(values)).join('\n')
    // 这两条是 P0 实验一的运行期证据：共享包代码真的进了小程序包并执行了。
    expect(text).toContain('Locale.zh_CN')
    expect(text).toContain('/system/locale/message/zh_CN')
  })
})

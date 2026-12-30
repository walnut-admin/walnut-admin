/**
 * Browser Mode 门禁清单的守卫。
 *
 * 核心断言：**仓库里所有静态启用 browser project 的配置，都必须被 `BROWSER_TEST_TASK_IDS`
 * 覆盖**。未来某个包新接 Browser Mode 又忘了更新 CI 门禁时，这条测试先红，而不是等到 CI
 * 不装浏览器、测试失败 / 被跳过才发现。
 */
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BROWSER_TEST_TASK_IDS,
  configEnablesBrowser,
  findBrowserTestProjects,
  workspacePackageDirs,
} from '../browser-test-projects.ts'

function findRoot(start: string): string {
  let dir = path.resolve(start)
  for (;;) {
    if (existsSync(path.join(dir, 'pnpm-workspace.yaml')) && existsSync(path.join(dir, '.git')))
      return dir
    const up = path.dirname(dir)
    if (up === dir) throw new Error(`从 ${start} 向上找不到仓库根`)
    dir = up
  }
}

const ROOT = findRoot(process.cwd())

describe('configEnablesBrowser —— 静态识别 test.browser.enabled', () => {
  it('admin 现有形态（projects 数组里的 test.browser）能识别', () => {
    const source = `
      export default defineWalnutVitestConfig({
        test: {
          projects: [
            { test: { name: 'unit', environment: 'jsdom' } },
            {
              test: {
                name: 'browser',
                browser: {
                  enabled: true,
                  headless: true,
                  provider: playwright(),
                  instances: [{ browser: 'chromium' }],
                },
              },
            },
          ],
        },
      })
    `
    expect(configEnablesBrowser(source)).toBe(true)
  })

  it('顶层 test.browser.enabled: true 能识别', () => {
    expect(configEnablesBrowser(`export default { test: { browser: { enabled: true } } }`)).toBe(
      true,
    )
  })

  it('enabled: false 不算；没有 enabled 字段也不算（Vitest 默认关闭）', () => {
    expect(configEnablesBrowser(`export default { test: { browser: { enabled: false } } }`)).toBe(
      false,
    )
    expect(
      configEnablesBrowser(
        `export default { test: { browser: { provider: playwright(), instances: [{ browser: 'chromium' }] } } }`,
      ),
    ).toBe(false)
  })

  it('enabled 不是字面量 false（条件表达式 / 变量）按启用保守处理', () => {
    expect(
      configEnablesBrowser(
        `export default { test: { browser: { enabled: process.env.CI === 'true' } } }`,
      ),
    ).toBe(true)
    expect(
      configEnablesBrowser(`export default { test: { browser: { enabled: enableBrowser } } }`),
    ).toBe(true)
  })

  it('注释里的 browser: { enabled: true } 不会被误判（AST 不是正则）', () => {
    const source = `
      // 本地曾用：test: { browser: { enabled: true } }
      /* test: { browser: { enabled: true } } */
      export default { test: { environment: 'jsdom' } }
    `
    expect(configEnablesBrowser(source)).toBe(false)
  })

  it('不在 test 属性下的 browser 对象不算 Browser Mode', () => {
    expect(configEnablesBrowser(`export default { browser: { enabled: true } }`)).toBe(false)
  })
})

describe('真实仓库：门禁清单必须覆盖所有启用 browser project 的包', () => {
  const detected = findBrowserTestProjects(ROOT)
  const detectedTasks = detected.map((project) => project.taskId)

  it('扫描面非空，且识别到 @walnut/admin#test（防扫描器整体失效后假绿）', () => {
    const admin = detected.find((project) => project.taskId === '@walnut/admin#test')
    expect(admin, '应当识别到 @walnut/admin 的 browser project').toBeDefined()
    expect(admin?.configFiles).toContain('apps/admin/vitest.config.ts')
    expect(detectedTasks.length).toBeGreaterThanOrEqual(1)
  })

  it('每个启用 browser project 的包都在 CI 门禁清单里（新包接入 Browser Mode 却忘改门禁 → 这里红）', () => {
    const uncovered = detected.filter(
      (project) => !(BROWSER_TEST_TASK_IDS as readonly string[]).includes(project.taskId),
    )
    expect(
      uncovered.map((project) => `${project.taskId}（${project.configFiles.join(', ')}）`),
      '这些包启用了 browser project，但没有登记进 tooling/scripts/src/ci/browser-test-projects.ts 的 BROWSER_TEST_TASK_IDS —— CI 不会为它们安装 Chromium',
    ).toEqual([])
  })

  it('门禁清单里没有已不再启用 browser project 的陈旧条目（避免每次白装浏览器）', () => {
    const stale = (BROWSER_TEST_TASK_IDS as readonly string[]).filter(
      (taskId) => !detectedTasks.includes(taskId),
    )
    expect(
      stale,
      '门禁清单里的任务已没有静态可见的 browser project；删除前先确认配置是否换了写法（共享预设 / 动态 enabled）',
    ).toEqual([])
  })
})

function write(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content, 'utf8')
}

function fixture(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) write(path.join(root, rel), content)
}

describe('findBrowserTestProjects —— 临时夹具（条件分支 + 路径范围）', () => {
  it('只报启用 browser 的包；node_modules 里的配置不算；根配置映射到 //#test', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'walnut-browser-projects-'))
    fixture(root, {
      'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n",
      'vitest.config.ts': `export default { test: { browser: { enabled: true } } }`,
      'packages/a/package.json': JSON.stringify({ name: 'pkg-a' }),
      'packages/a/vitest.config.ts': `export default { test: { browser: { enabled: true } } }`,
      'packages/b/package.json': JSON.stringify({ name: 'pkg-b' }),
      'packages/b/vitest.config.ts': `export default { test: { browser: { enabled: false } } }`,
      'packages/c/package.json': JSON.stringify({ name: 'pkg-c' }),
      'packages/c/vitest.config.ts': `// test: { browser: { enabled: true } }\nexport default {}`,
      'packages/d/package.json': JSON.stringify({ name: 'pkg-d' }),
      'packages/d/vitest.e2e.config.ts': `export default { test: { projects: [{ test: { browser: { enabled: true } } }] } }`,
      'packages/e/package.json': JSON.stringify({ name: 'pkg-e' }),
      'packages/e/vite.config.ts': `export default { test: { browser: { enabled: process.env.CI } } }`,
      'packages/f/package.json': JSON.stringify({ name: 'pkg-f' }),
      'packages/f/node_modules/dep/vitest.config.ts': `export default { test: { browser: { enabled: true } } }`,
      'packages/g/package.json': JSON.stringify({ name: 'pkg-g' }),
      'packages/g/vitest.config.ts': `export default { test: { environment: 'jsdom' } }`,
    })

    expect(
      workspacePackageDirs(root).map((dir) => path.relative(root, dir).replace(/\\/g, '/')),
    ).toEqual([
      'packages/a',
      'packages/b',
      'packages/c',
      'packages/d',
      'packages/e',
      'packages/f',
      'packages/g',
    ])

    const projects = findBrowserTestProjects(root)
    expect(projects.map((project) => project.taskId)).toEqual([
      '//#test',
      'pkg-a#test',
      'pkg-d#test',
      'pkg-e#test',
    ])
    const a = projects.find((project) => project.taskId === 'pkg-a#test')
    expect(a?.configFiles).toEqual(['packages/a/vitest.config.ts'])
    expect(projects.find((project) => project.taskId === 'pkg-d#test')?.configFiles).toEqual([
      'packages/d/vitest.e2e.config.ts',
    ])
  })

  it('共享 Vitest 预设若整体启用 Browser Mode，会以 @walnut/vitest-config#test 信号报出来', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'walnut-browser-shared-'))
    fixture(root, {
      'pnpm-workspace.yaml': "packages:\n  - 'tooling/*'\n",
      'tooling/vitest-config/package.json': JSON.stringify({
        name: '@walnut/vitest-config',
      }),
      'tooling/vitest-config/index.ts': `export function defineWalnutVitestConfig(user) { return { ...user, test: { browser: { enabled: true } } } }`,
    })
    expect(findBrowserTestProjects(root).map((project) => project.taskId)).toContain(
      '@walnut/vitest-config#test',
    )
  })

  it('没有 pnpm-workspace.yaml 时返回空（守卫的「非空」断言会拦住空扫描面）', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'walnut-browser-empty-'))
    expect(findBrowserTestProjects(root)).toEqual([])
  })
})

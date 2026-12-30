import type { WorkflowDocLike } from '../browser-test-projects.ts'
/**
 * Browser Mode 门禁清单的守卫。
 *
 * 核心断言：**仓库里所有静态启用 browser project 的配置，都必须被 `BROWSER_TEST_TASK_IDS`
 * 覆盖**。未来某个包新接 Browser Mode 又忘了更新 CI 门禁时，这条测试先红，而不是等到 CI
 * 不装浏览器、测试失败 / 被跳过才发现。
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import {
  BROWSER_TEST_TASK_IDS,
  commandRunsBrowserTests,
  configEnablesBrowser,
  findBrowserTestProjects,
  findBrowserTestRuns,
  missingPlaywrightInstallViolations,
  PLAYWRIGHT_HEADLESS_ACTION,
  PLAYWRIGHT_INSTALL_COMMAND,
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

describe('commandRunsBrowserTests —— 哪些 workflow 命令会跑 admin / Browser Mode 测试', () => {
  it('命中整仓测试 / 检查与 admin 测试命令', () => {
    for (const command of [
      'pnpm test',
      'pnpm run test -- --reporter=dot',
      'pnpm check',
      'pnpm run prepush',
      'pnpm walnut check',
      'pnpm exec turbo run test --affected',
      'pnpm exec turbo run lint types:check test',
      'pnpm --filter @walnut/admin test',
      'pnpm --filter=@walnut/admin exec vitest run --project browser',
      'pnpm -F @walnut/admin test',
      'pnpm -C apps/admin test',
      'pnpm --dir apps/admin exec vitest run',
      'cd apps/admin && pnpm test',
      'pnpm --filter @walnut/admin exec playwright test',
    ])
      expect(commandRunsBrowserTests(command), command).toBe(true)
  })

  it('不命中定向的 scripts / miniapp / e2e 测试、非测试命令与 dry-run', () => {
    for (const command of [
      'pnpm --filter @walnut/scripts test',
      'pnpm --filter @walnut/e2e exec vitest run lib/server-consts.test.ts',
      'pnpm --filter @walnut/miniapp test:runtime',
      'pnpm test:runtime',
      'pnpm exec turbo run build --filter=@walnut/admin',
      'pnpm exec turbo run test:runtime',
      'pnpm exec turbo run test --affected --dry=json',
      'pnpm --filter @walnut/admin exec playwright install --with-deps --only-shell chromium',
      'pnpm --filter @walnut/admin build',
      'pnpm --filter @walnut/scripts test && pnpm --filter @walnut/admin build',
      'pnpm lint',
      '# pnpm test',
    ])
      expect(commandRunsBrowserTests(command), command).toBe(false)
  })

  it('多行脚本逐行判断，注释里的测试命令不算', () => {
    expect(commandRunsBrowserTests('# pnpm test\npnpm lint')).toBe(false)
    expect(commandRunsBrowserTests('pnpm install\npnpm test\npnpm lint')).toBe(true)
    expect(commandRunsBrowserTests('pnpm --filter @walnut/scripts test\npnpm test')).toBe(true)
  })
})

function workflowWith(jobs: NonNullable<WorkflowDocLike['jobs']>): WorkflowDocLike {
  return { jobs }
}

describe('missingPlaywrightInstallViolations —— 防漏组合逻辑', () => {
  it('共享安装 action 在第一个测试步骤之前 ⇒ 通过', () => {
    expect(
      missingPlaywrightInstallViolations(
        workflowWith({
          verify: {
            name: 'Quality gates',
            steps: [
              { name: 'Install dependencies', run: 'pnpm install --frozen-lockfile' },
              { name: 'Install Playwright headless shell', uses: PLAYWRIGHT_HEADLESS_ACTION },
              { name: 'Tests', run: 'pnpm test' },
            ],
          },
        }),
      ),
    ).toEqual([])
  })

  it('缺少安装（v0.4.3 事故形态）⇒ 报出 job、步骤与缺失的 action', () => {
    const violations = missingPlaywrightInstallViolations(
      workflowWith({
        verify: {
          name: 'Quality gates',
          steps: [
            { name: 'Install dependencies', run: 'pnpm install --frozen-lockfile' },
            { name: 'Tests', run: 'pnpm test' },
          ],
        },
      }),
    )
    expect(violations).toHaveLength(1)
    expect(violations[0]).toContain('jobs.verify')
    expect(violations[0]).toContain('Quality gates')
    expect(violations[0]).toContain('Tests')
    expect(violations[0]).toContain(PLAYWRIGHT_HEADLESS_ACTION)
  })

  it('安装排在测试之后 / 装在别的 job 里 ⇒ 都不算覆盖', () => {
    const afterTests = missingPlaywrightInstallViolations(
      workflowWith({
        verify: {
          steps: [
            { name: 'Tests', run: 'pnpm test' },
            { name: 'Install too late', uses: PLAYWRIGHT_HEADLESS_ACTION },
          ],
        },
      }),
    )
    expect(afterTests).toHaveLength(1)
    const otherJob = missingPlaywrightInstallViolations(
      workflowWith({
        prepare: {
          steps: [{ name: 'Install elsewhere', uses: PLAYWRIGHT_HEADLESS_ACTION }],
        },
        verify: { steps: [{ name: 'Tests', run: 'pnpm test' }] },
      }),
    )
    expect(otherJob).toHaveLength(1)
    expect(otherJob[0]).toContain('jobs.verify')
  })

  it('只跑非浏览器定向测试的 job 不要求安装', () => {
    expect(
      missingPlaywrightInstallViolations(
        workflowWith({
          docs: {
            steps: [
              { name: 'Scripts tests', run: 'pnpm --filter @walnut/scripts test' },
              { name: 'E2E unit', run: 'pnpm --filter @walnut/e2e exec vitest run lib/x.test.ts' },
              { name: 'Miniapp runtime', run: 'pnpm --filter @walnut/miniapp test:runtime' },
            ],
          },
        }),
      ),
    ).toEqual([])
  })

  it('条件安装（如 ci.yml 的 fail-open 条件）在组合逻辑里也算已覆盖', () => {
    expect(
      missingPlaywrightInstallViolations(
        workflowWith({
          quality: {
            steps: [
              {
                name: 'Install Playwright headless shell',
                if: "steps.test_plan.outputs.browser_install != 'false'",
                uses: PLAYWRIGHT_HEADLESS_ACTION,
              },
              { name: 'Tests', run: 'pnpm exec turbo run test --affected' },
            ],
          },
        }),
      ),
    ).toEqual([])
  })

  it('findBrowserTestRuns 定位到具体 job / 步骤，并跳过注释行', () => {
    const runs = findBrowserTestRuns(
      workflowWith({
        quality: {
          name: 'Quality',
          steps: [
            { name: 'Install', run: 'pnpm install' },
            { name: 'Tests', run: '# pnpm test\npnpm exec turbo run test --affected' },
          ],
        },
        docs: { steps: [{ name: 'Docs', run: 'pnpm lint' }] },
      }),
    )
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({
      jobId: 'quality',
      jobName: 'Quality',
      stepIndex: 1,
      stepName: 'Tests',
      command: 'pnpm exec turbo run test --affected',
    })
  })
})

interface ActionDoc {
  runs?: {
    using?: string
    steps?: Array<{
      name?: string
      id?: string
      uses?: string
      shell?: string
      run?: string
      if?: string
      with?: Record<string, unknown>
    }>
  }
}

const ACTION_DIR = PLAYWRIGHT_HEADLESS_ACTION.replace(/^\.\//, '')
const ACTION_FILE = path.join(ROOT, ACTION_DIR, 'action.yml')
const actionDocs = existsSync(ACTION_FILE)
  ? [
      {
        file: `${ACTION_DIR}/action.yml`,
        doc: parseYaml(readFileSync(ACTION_FILE, 'utf8')) as ActionDoc,
      },
    ]
  : []

const WORKFLOW_DIR = path.join(ROOT, '.github/workflows')
const workflowFiles = readdirSync(WORKFLOW_DIR)
  .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
  .sort()
const workflowDocs = workflowFiles.map((file) => ({
  file,
  doc: parseYaml(readFileSync(path.join(WORKFLOW_DIR, file), 'utf8')) as WorkflowDocLike,
}))
const workflowBrowserRuns = workflowDocs.flatMap(({ file, doc }) =>
  findBrowserTestRuns(doc).map((run) => ({ file, ...run })),
)

describe('真实仓库：所有运行浏览器相关测试的 workflow 都在测试前安装 headless shell', () => {
  it('扫描面命中 ci.yml quality 与 release.yml verify，且不误伤非浏览器测试 job（防扫描器退化）', () => {
    const ids = workflowBrowserRuns.map((run) => `${run.file}#${run.jobId}`)
    expect(ids).toContain('ci.yml#quality')
    expect(ids).toContain('release.yml#verify')
    expect(ids).not.toContain('ci.yml#miniapp-runtime')
    expect(ids).not.toContain('ci.yml#openapi')
    expect(workflowBrowserRuns.length).toBeGreaterThanOrEqual(2)
  })

  it('没有任何 job 在未安装共享 headless-shell action 时运行浏览器相关测试', () => {
    const violations = workflowDocs.flatMap(({ file, doc }) =>
      missingPlaywrightInstallViolations(doc).map((violation) => `${file}: ${violation}`),
    )
    expect(violations).toEqual([])
  })

  it('release.yml 的 verify 无条件安装（全量 pnpm test 必跑 admin Browser Mode），且在 Tests 之前', () => {
    const release = workflowDocs.find(({ file }) => file === 'release.yml')
    expect(release, '应当读到 release.yml').toBeDefined()
    const steps = release?.doc.jobs?.verify?.steps ?? []
    const installIndex = steps.findIndex((step) => step.uses === PLAYWRIGHT_HEADLESS_ACTION)
    const testsIndex = steps.findIndex((step) => step.run?.trim() === 'pnpm test')
    expect(installIndex, 'verify 应当调用共享安装 action').toBeGreaterThanOrEqual(0)
    expect(testsIndex, 'verify 应当有 pnpm test 步骤').toBeGreaterThan(installIndex)
    expect(steps[installIndex]?.if, 'release verify 是全量测试，安装不能跳过').toBeUndefined()
  })

  it('所有 workflow 与本地 action 的 if 都不引用 secrets', () => {
    const offenders: string[] = []
    const record = (file: string, label: string, condition: unknown): void => {
      if (typeof condition === 'string' && condition.includes('secrets'))
        offenders.push(`${file}: ${label}`)
    }
    for (const { file, doc } of workflowDocs) {
      for (const [jobId, job] of Object.entries(doc.jobs ?? {})) {
        record(file, `jobs.${jobId}.if`, (job as { if?: unknown }).if)
        for (const [index, step] of (job.steps ?? []).entries())
          record(file, `jobs.${jobId}.steps[${index}].if`, step.if)
      }
    }
    for (const { file, doc } of actionDocs)
      for (const [index, step] of (doc.runs?.steps ?? []).entries())
        record(file, `runs.steps[${index}].if`, step.if)
    expect(offenders).toEqual([])
  })
})

describe('共享 Playwright headless-shell 安装 composite action', () => {
  const action = actionDocs[0]?.doc
  const steps = action?.runs?.steps ?? []

  it('存在、使用 composite，且每个 run 步骤都显式声明 shell', () => {
    expect(
      action,
      '应当有 .github/actions/install-playwright-headless-shell/action.yml',
    ).toBeDefined()
    expect(action?.runs?.using).toBe('composite')
    for (const step of steps.filter((item) => typeof item.run === 'string'))
      expect(
        step.shell,
        `${step.name ?? '未命名步骤'} 是 run 步骤，composite action 必须声明 shell`,
      ).toBeTruthy()
  })

  it('解析 apps/admin 的 Playwright 版本并写到 GITHUB_OUTPUT', () => {
    const resolve = steps.find((step) => step.id === 'playwright_version')
    expect(resolve?.run).toContain("require('./apps/admin/node_modules/playwright/package.json')")
    expect(resolve?.run).toContain('GITHUB_OUTPUT')
  })

  it('缓存 key / restore-keys 保留 headless-shell 段，不会命中旧完整 Chromium 缓存', () => {
    const restore = steps.find(
      (step) => typeof step.uses === 'string' && step.uses.startsWith('actions/cache@'),
    )
    expect(restore, 'action 内应当有 actions/cache 步骤').toBeDefined()
    expect(String(restore?.with?.path)).toBe('~/.cache/ms-playwright')
    const key = String(restore?.with?.key ?? '')
    expect(key).toContain('steps.playwright_version.outputs.version')
    expect(key).toMatch(/-playwright-.*-headless-shell-v\d+$/)
    expect(key).not.toMatch(/-playwright-.*-chromium-v\d+$/)
    const restoreKeys = String(restore?.with?.['restore-keys'] ?? '')
    for (const line of restoreKeys
      .split('\n')
      .map((item) => item.trim())
      .filter(Boolean)) {
      expect(line).toMatch(/-playwright-.*-headless-shell-$/)
      expect(line).not.toMatch(/-playwright-.*-chromium-$/)
    }
  })

  it('只安装 Chromium headless shell（--only-shell），并保留 --with-deps', () => {
    expect(PLAYWRIGHT_INSTALL_COMMAND).toBe(
      'pnpm --filter @walnut/admin exec playwright install --with-deps --only-shell chromium',
    )
    expect(
      steps.some((step) => step.run?.trim() === PLAYWRIGHT_INSTALL_COMMAND),
      'action 的安装步骤必须与守卫测试同一口径',
    ).toBe(true)
  })
})

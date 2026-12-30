/**
 * Browser Mode 的安装门禁清单、静态发现与 workflow 守卫（`ci.yml` / `release.yml`）。
 *
 * 清单真源是 `BROWSER_TEST_TASK_IDS`：新增 / 删除启用 browser project 的包必须同步。
 * 守卫测试扫 `pnpm-workspace.yaml` 包内的 `vitest*.config.*` / `vite*.config.*`，用 TS 解析器
 * 找 `test.browser.enabled`（projects 数组同样认，注释不算）。约定：browser project 随包的
 * `test` 脚本运行；`enabled` 非字面量 `false` 按启用保守处理。静态扫描不执行 Vite 配置，
 * 所以离线可跑；新包接入 Browser Mode 却忘改门禁时，守卫测试先红而不是等 CI 漏装浏览器。
 * LINK: apps/docs/src/zh-CN/content/testing/how-to-add.md
 */

import type { Node, ObjectLiteralExpression, PropertyName } from 'typescript'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import {
  createSourceFile,
  forEachChild,
  isIdentifier,
  isObjectLiteralExpression,
  isPropertyAssignment,
  isStringLiteral,
  ScriptKind,
  ScriptTarget,
  SyntaxKind,
} from 'typescript'
import { parse as parseYaml } from 'yaml'

/**
 * CI 必须为哪些 turbo task 预装浏览器。
 *
 * 真源就是这份清单：`ci-test-plan.ts` 的受影响判定与 `ci.yml` 的安装步骤都以它为准。
 * 新增 / 删除启用 browser project 的包时改这里，守卫测试会强制同步。
 */
export const BROWSER_TEST_TASK_IDS = ['@walnut/admin#test'] as const

/** 共享 composite action：解析 Playwright 版本 → 恢复 headless-shell 缓存 → 安装 headless shell */
export const PLAYWRIGHT_HEADLESS_ACTION = './.github/actions/install-playwright-headless-shell'

/** 安装命令（action.yml 与守卫测试同一口径） */
export const PLAYWRIGHT_INSTALL_COMMAND =
  'pnpm --filter @walnut/admin exec playwright install --with-deps --only-shell chromium'

export interface WorkflowStepLike {
  name?: string
  uses?: string
  run?: string
  if?: string
  with?: Record<string, unknown>
}

export interface WorkflowJobLike {
  name?: string
  steps?: WorkflowStepLike[]
}

export interface WorkflowDocLike {
  jobs?: Record<string, WorkflowJobLike>
}

export interface BrowserTestRun {
  jobId: string
  jobName: string
  stepIndex: number
  stepName: string
  /** 命中的第一行命令，便于报错定位 */
  command: string
}

const ROOT_TEST_COMMAND = /\bpnpm(?:\s+run)?\s+(?:test|check|prepush)(?=\s|$|[;&|)])/
const WALNUT_TEST_COMMAND = /\bpnpm\s+walnut\s+(?:test|check|prepush)(?=\s|$|[;&|)])/
const ADMIN_TEST_COMMAND =
  /\bpnpm\b[^\n]*?(?:(?:--filter(?:=|\s+)|-F\s+)["']?@walnut\/admin\b|(?:-C|--dir|--prefix)(?:=|\s+)["']?apps\/admin\b)[^\n]+?\b(?:test(?::[\w-]+)?|vitest)\b/
const DRY_RUN_FLAG = /\s--dry(?:=json|-run)?\b/

function segmentRunsBrowserTests(segment: string): boolean {
  // `--dry=json` / `--dry-run` 只打印计划，不执行测试，不需要浏览器
  if (DRY_RUN_FLAG.test(` ${segment}`)) return false
  if (ROOT_TEST_COMMAND.test(segment) || WALNUT_TEST_COMMAND.test(segment)) return true
  if (ADMIN_TEST_COMMAND.test(segment)) return true
  const tokens = segment.split(/\s+/).map((token) => token.replace(/^[()]+|[()]+$/g, ''))
  return tokens.includes('turbo') && tokens.includes('test')
}

/**
 * 一段 workflow `run:` 脚本是否会运行 admin / Browser Mode 测试（或会带上测试的整仓检查）。
 * 只跳过注释与 `--dry=*` 计划步骤；`pnpm --filter @walnut/scripts test`、miniapp `test:runtime`
 * 与 e2e harness 单测不触发——它们不需要 Playwright 的 headless shell。
 */
export function commandRunsBrowserTests(script: string): boolean {
  for (const rawLine of script.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    if (
      line
        .split(/\s*(?:&&|\|\||;|\|)\s*/)
        .some((segment) => segment !== '' && segmentRunsBrowserTests(segment))
    )
      return true
  }
  return false
}

/** 列出一个 workflow 里会运行浏览器相关测试的步骤 */
export function findBrowserTestRuns(doc: WorkflowDocLike): BrowserTestRun[] {
  const runs: BrowserTestRun[] = []
  for (const [jobId, job] of Object.entries(doc.jobs ?? {})) {
    for (const [stepIndex, step] of (job.steps ?? []).entries()) {
      if (typeof step.run !== 'string' || !commandRunsBrowserTests(step.run)) continue
      const command =
        step.run
          .split(/\r?\n/)
          .find((line) => {
            const trimmed = line.trim()
            return trimmed !== '' && !trimmed.startsWith('#') && commandRunsBrowserTests(trimmed)
          })
          ?.trim() ?? ''
      runs.push({
        jobId,
        jobName: job.name ?? jobId,
        stepIndex,
        stepName: step.name ?? `#${stepIndex + 1}`,
        command,
      })
    }
  }
  return runs
}

/**
 * 防漏守卫：任何运行浏览器相关测试的 job，必须在**第一个**测试步骤之前调用共享安装 action。
 * 返回空数组 = 通过；否则每条是可直接定位到 job / 步骤的说明。
 */
export function missingPlaywrightInstallViolations(doc: WorkflowDocLike): string[] {
  const violations: string[] = []
  for (const [jobId, job] of Object.entries(doc.jobs ?? {})) {
    const steps = job.steps ?? []
    const firstTest = steps.findIndex(
      (step) => typeof step.run === 'string' && commandRunsBrowserTests(step.run),
    )
    if (firstTest < 0) continue
    const covered = steps
      .slice(0, firstTest)
      .some((step) => step.uses === PLAYWRIGHT_HEADLESS_ACTION)
    if (!covered) {
      const step = steps[firstTest]
      violations.push(
        `jobs.${jobId}（${job.name ?? jobId}）的「${step?.name ?? `#${firstTest + 1}`}」运行了浏览器相关测试，但之前没有调用 ${PLAYWRIGHT_HEADLESS_ACTION}`,
      )
    }
  }
  return violations
}

/** 扫包内配置时跳过的目录（构建产物 / 缓存 / 安装物，永远不含源码配置）。 */
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.turbo',
  'dist',
  'dist-staging',
  'dist-stage',
  'coverage',
  '.vitepress',
  'verification-artifacts',
  'test-results',
  'playwright-report',
  'env-local',
  'env-encrypted',
])

/** `vitest.config.ts` / `vitest.e2e.config.ts` / `vitest.config.e2e.ts` / `vite.config.ts` 等 */
const CONFIG_FILE_RE = /^(?:vitest|vite)(?:\.[\w-]+)*\.config(?:\.[\w-]+)*\.[cm]?[jt]s$/i

export interface BrowserTestProject {
  /** 随包的 `test` 脚本运行的 turbo task id，例如 `@walnut/admin#test` */
  taskId: string
  /** 拥有该配置的包名；仓库根配置记为 `//` */
  packageName: string
  /** 命中 browser 配置的配置文件（相对仓库根，正斜杠） */
  configFiles: string[]
}

function entriesOf(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

function propertyName(name: PropertyName): string | undefined {
  if (isIdentifier(name) || isStringLiteral(name)) return name.text
  return undefined
}

/** `browser` 对象字面量是否把 `enabled` 打开了（非字面量 false 一律按启用保守处理） */
function browserConfigEnabled(browser: ObjectLiteralExpression): boolean {
  let enabled = false
  for (const prop of browser.properties) {
    if (!isPropertyAssignment(prop)) continue
    if (propertyName(prop.name) !== 'enabled') continue
    // 重复键时后写的生效；这里按源码顺序覆盖即可
    enabled = prop.initializer.kind !== SyntaxKind.FalseKeyword
  }
  return enabled
}

/**
 * 一段 Vitest/Vite 配置源码是否把 `test.browser.enabled` 打开了。
 *
 * 只认 `test` 属性下的 `browser` 对象（含 projects 数组里每个 project 的 `test`），
 * 避免把无关的 `browser` 配置项当成 Browser Mode。
 */
export function configEnablesBrowser(source: string, fileName = 'config.ts'): boolean {
  const sourceFile = createSourceFile(fileName, source, ScriptTarget.Latest, true, ScriptKind.TS)
  let enabled = false

  const visit = (node: Node, insideTest: boolean): void => {
    if (enabled) return
    if (isPropertyAssignment(node)) {
      const name = propertyName(node.name)
      if (name === 'test') {
        visit(node.initializer, true)
        return
      }
      if (
        name === 'browser' &&
        insideTest &&
        isObjectLiteralExpression(node.initializer) &&
        browserConfigEnabled(node.initializer)
      ) {
        enabled = true
        return
      }
    }
    forEachChild(node, (child) => visit(child, insideTest))
  }

  visit(sourceFile, false)
  return enabled
}

/** 把 `pnpm-workspace.yaml` 的 packages 列表展开成真实目录（支持字面量 / `*` / `**` 段） */
export function workspacePackageDirs(root: string): string[] {
  const workspaceFile = path.join(root, 'pnpm-workspace.yaml')
  if (!existsSync(workspaceFile)) return []
  let patterns: string[] = []
  try {
    const doc = parseYaml(readFileSync(workspaceFile, 'utf8')) as { packages?: unknown }
    if (Array.isArray(doc.packages))
      patterns = doc.packages.filter((item): item is string => typeof item === 'string')
  } catch {
    // 坏 YAML 由别的门禁负责；这里退化为空扫描面（守卫测试的「非空」断言会红）
    return []
  }

  const dirs = new Set<string>()
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) continue
    for (const dir of expandPattern(root, pattern)) {
      if (existsSync(path.join(dir, 'package.json'))) dirs.add(dir)
    }
  }
  return [...dirs].sort()
}

function expandPattern(root: string, pattern: string): string[] {
  const segments = pattern
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '')
    .split('/')
    .filter((segment) => segment !== '')
  let frontier = [root]
  for (const segment of segments) {
    const next: string[] = []
    for (const dir of frontier) {
      if (segment === '**') {
        const stack = [dir]
        while (stack.length > 0) {
          const current = stack.pop()!
          next.push(current)
          for (const entry of entriesOf(current)) {
            if (entry.isDirectory() && !SKIP_DIRS.has(entry.name))
              stack.push(path.join(current, entry.name))
          }
        }
        continue
      }
      if (segment.includes('*')) {
        const re = new RegExp(
          `^${segment.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`,
        )
        for (const entry of entriesOf(dir)) {
          if (entry.isDirectory() && !SKIP_DIRS.has(entry.name) && re.test(entry.name))
            next.push(path.join(dir, entry.name))
        }
        continue
      }
      const candidate = path.join(dir, segment)
      if (existsSync(candidate)) next.push(candidate)
    }
    frontier = next
    if (frontier.length === 0) break
  }
  return frontier
}

function collectConfigFiles(dir: string, into: string[] = []): string[] {
  for (const entry of entriesOf(dir)) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      collectConfigFiles(path.join(dir, entry.name), into)
    } else if (entry.isFile() && CONFIG_FILE_RE.test(entry.name)) {
      into.push(path.join(dir, entry.name))
    }
  }
  return into
}

function readPackageName(dir: string): string | null {
  const file = path.join(dir, 'package.json')
  if (!existsSync(file)) return null
  try {
    const pkg = JSON.parse(readFileSync(file, 'utf8')) as { name?: unknown }
    return typeof pkg.name === 'string' && pkg.name !== '' ? pkg.name : null
  } catch {
    return null
  }
}

function relativeFile(root: string, file: string): string {
  return path.relative(root, file).replace(/\\/g, '/')
}

/**
 * 扫描仓库里启用 Browser Mode 的配置，映射到跑它的 turbo task。
 * 只扫 workspace 包目录 + 根目录配置 + 共享 Vitest 预设；根配置记 `//#test`（宁可多报）。
 */
export function findBrowserTestProjects(root: string): BrowserTestProject[] {
  const byTask = new Map<string, BrowserTestProject>()
  const record = (packageName: string, taskId: string, file: string): void => {
    const rel = relativeFile(root, file)
    const existing = byTask.get(taskId)
    if (existing) {
      if (!existing.configFiles.includes(rel)) existing.configFiles.push(rel)
      return
    }
    byTask.set(taskId, { taskId, packageName, configFiles: [rel] })
  }

  for (const dir of workspacePackageDirs(root)) {
    const packageName = readPackageName(dir)
    if (packageName === null) continue
    for (const file of collectConfigFiles(dir)) {
      let source: string
      try {
        source = readFileSync(file, 'utf8')
      } catch {
        continue
      }
      if (configEnablesBrowser(source, file)) record(packageName, `${packageName}#test`, file)
    }
  }

  // 共享 Vitest 预设（`tooling/vitest-config/index.ts`）不叫 `*.config.*`，但若它整体开了
  // Browser Mode，所有引用它的包都会受影响。这里把它也扫进来：命中就记成
  // `@walnut/vitest-config#test`，让守卫测试报红（提醒把受影响的包逐一声明进门禁）。
  const sharedPresetDir = path.join(root, 'tooling/vitest-config')
  if (existsSync(sharedPresetDir)) {
    for (const file of collectTypeScriptFiles(sharedPresetDir)) {
      try {
        if (configEnablesBrowser(readFileSync(file, 'utf8'), file))
          record('@walnut/vitest-config', '@walnut/vitest-config#test', file)
      } catch {
        // 读不了就不算命中；真实包配置里的扫描仍会给出信号
      }
    }
  }

  // 仓库根自身的配置不在任何 workspace 包里；若有 browser 模式，同样要进安装门禁。
  for (const entry of entriesOf(root)) {
    if (!entry.isFile() || !CONFIG_FILE_RE.test(entry.name)) continue
    const file = path.join(root, entry.name)
    try {
      if (configEnablesBrowser(readFileSync(file, 'utf8'), file)) record('//', '//#test', file)
    } catch {
      // 读不了的配置不算命中；守卫测试的「识别到 admin」下界会拦住扫描面整体失效
    }
  }

  return [...byTask.values()].sort((a, b) => a.taskId.localeCompare(b.taskId))
}

function collectTypeScriptFiles(dir: string, into: string[] = []): string[] {
  for (const entry of entriesOf(dir)) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || entry.name === '__tests__') continue
      collectTypeScriptFiles(path.join(dir, entry.name), into)
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.spec.ts')
    ) {
      into.push(path.join(dir, entry.name))
    }
  }
  return into
}

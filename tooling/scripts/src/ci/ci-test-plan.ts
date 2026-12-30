/**
 * CI `quality` job 的测试计划：浏览器安装开关 + 根文件扫描测试补跑开关（fail-open）。
 *
 * Browser Mode：Turbo 真实 test 计划包含 `BROWSER_TEST_TASK_IDS` 才安装 Chromium（不手写路径过滤）。
 * 根文件盲区：计划不含 `@walnut/scripts#test`，但 diff 命中 `.github/**` / `deploy/**` / 根级非
 * Markdown 文件时补跑 scripts 测试；已包含则不重复。base/head 缺失 / 全零、计划或 diff 不可解析
 * 一律保守执行；workflow 用 `!= 'false'` 判定（输出缺失也执行）。输出写 GITHUB_OUTPUT /
 * STEP_SUMMARY，不读 secret。直接执行：`node tooling/scripts/src/ci/ci-test-plan.ts`。
 * LINK: apps/docs/src/zh-CN/content/monorepo/ci-cd.md
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { getPnpmBin } from '../lib/pnpm-launcher.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'
import { BROWSER_TEST_TASK_IDS } from './browser-test-projects.ts'

/** 根文件扫描测试所属的任务 */
export const SCRIPTS_TEST_TASK_ID = '@walnut/scripts#test'

/** 这份脚本被哪些根文件「运行期读取」——与 `tooling/scripts/turbo.json` 的 test.inputs 同口径 */
export function isRootScannedPath(file: string): boolean {
  const normalized = file.replace(/\\/g, '/').replace(/^\.\//, '')
  if (normalized === '') return false
  // workflow / composite action 与部署脚本：大量 scripts 测试直接读它们
  if (normalized.startsWith('.github/')) return true
  if (normalized.startsWith('deploy/')) return true
  // 根级非 Markdown 文件（package.json / turbo.json / lefthook.yml / .oxfmtrc.json …）
  // 根 README / AGENTS 等 Markdown 不触发：内容门禁在 CI 里有独立的 lint 步骤。
  return !normalized.includes('/') && !/\.md$/i.test(normalized)
}

/** GitHub 上的 base / head 是否可用于可信的计划：缺失或全零（force push / 新分支）都不可信 */
export function isUsableRef(ref: string | undefined): ref is string {
  if (typeof ref !== 'string') return false
  const trimmed = ref.trim()
  return trimmed !== '' && !/^0+$/.test(trimmed)
}

export interface CiPlanFacts {
  base?: string
  head?: string
  /** `turbo run test --affected --dry=json` 的 taskId 列表；null = 计划不可确定 */
  affectedTasks?: readonly string[] | null
  /** `git diff --name-only base head` 的文件列表；null = 改动集不可确定 */
  changedFiles?: readonly string[] | null
  planError?: string
  diffError?: string
}

export interface CiPlanDecision {
  browserInstall: boolean
  scriptsSupplement: boolean
  affectedTasks: string[]
  changedFiles: string[] | null
  reasons: string[]
  base: string
  head: string
}

function mentionList(ids: readonly string[]): string {
  return ids.map((id) => `\`${id}\``).join(' / ')
}

/**
 * 纯决策：给定 base/head、受影响 task 列表与改动文件列表，算出两个开关。
 * 所有分支都在 `__tests__/ci-test-plan.test.ts` 里有对照用例。
 */
export function decideCiPlan(facts: CiPlanFacts): CiPlanDecision {
  const reasons: string[] = []
  const base = facts.base?.trim() ?? ''
  const head = facts.head?.trim() ?? ''
  const refsUsable = isUsableRef(base) && isUsableRef(head)

  // base/head 不可信时不采信 turbo 计划（它可能按默认分支或空集算）
  const affected = refsUsable ? (facts.affectedTasks ?? null) : null
  if (!refsUsable)
    reasons.push('base/head 缺失或为全零：不信任 turbo 计划，保守安装浏览器并补跑 scripts 扫描测试')
  else if (affected === null)
    reasons.push(
      `turbo 受影响计划不可解析${facts.planError ? `（${facts.planError}）` : ''}：保守安装浏览器并补跑 scripts 扫描测试`,
    )

  const browserInstall =
    affected === null
      ? true
      : affected.some((taskId) => (BROWSER_TEST_TASK_IDS as readonly string[]).includes(taskId))
  if (affected !== null) {
    const browserTasks = affected.filter((taskId) =>
      (BROWSER_TEST_TASK_IDS as readonly string[]).includes(taskId),
    )
    reasons.push(
      browserInstall
        ? `test 计划包含启用 Browser Mode 的任务 ${mentionList(browserTasks)}：安装 Chromium headless shell`
        : `test 计划不含启用 Browser Mode 的任务（门禁：${mentionList(BROWSER_TEST_TASK_IDS)}）：跳过浏览器安装与缓存`,
    )
  }

  let scriptsSupplement: boolean
  if (affected !== null && affected.includes(SCRIPTS_TEST_TASK_ID)) {
    scriptsSupplement = false
    reasons.push(`test 计划已包含 \`${SCRIPTS_TEST_TASK_ID}\`：不重复补跑`)
  } else if (affected === null) {
    scriptsSupplement = true
  } else if (facts.changedFiles === null || facts.changedFiles === undefined) {
    scriptsSupplement = true
    reasons.push(
      `test 计划不含 \`${SCRIPTS_TEST_TASK_ID}\`，且改动文件不可确定${facts.diffError ? `（${facts.diffError}）` : ''}：保守补跑`,
    )
  } else {
    const hits = facts.changedFiles.filter(isRootScannedPath)
    scriptsSupplement = hits.length > 0
    if (scriptsSupplement) {
      const sample = hits
        .slice(0, 4)
        .map((file) => `\`${file}\``)
        .join('、')
      reasons.push(
        `test 计划不含 \`${SCRIPTS_TEST_TASK_ID}\`，但 diff 命中根级扫描文件（${sample}${hits.length > 4 ? ' 等' : ''}）：补跑 scripts 测试`,
      )
    } else {
      reasons.push(
        `test 计划不含 \`${SCRIPTS_TEST_TASK_ID}\`，diff 未命中根级扫描文件：不补跑 scripts 测试`,
      )
    }
  }

  return {
    browserInstall,
    scriptsSupplement,
    affectedTasks: affected === null ? [] : [...affected],
    changedFiles:
      facts.changedFiles === null || facts.changedFiles === undefined
        ? null
        : [...facts.changedFiles],
    reasons,
    base,
    head,
  }
}

/** 从 turbo `--dry=json` 的输出里取 taskId 列表；形状不对就抛（上层按「计划不可解析」保守处理） */
export function affectedTaskIdsFromDry(raw: string): string[] {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('turbo --dry=json 没有输出 JSON 对象')
  const parsed = JSON.parse(raw.slice(start, end + 1)) as { tasks?: unknown }
  if (!Array.isArray(parsed.tasks)) throw new TypeError('turbo --dry=json 缺少 tasks 数组')
  const ids: string[] = []
  for (const task of parsed.tasks) {
    if (task !== null && typeof task === 'object') {
      const taskId = (task as { taskId?: unknown }).taskId
      if (typeof taskId === 'string') ids.push(taskId)
    }
  }
  if (parsed.tasks.length > 0 && ids.length === 0)
    throw new Error('turbo --dry=json 的 tasks 里没有可识别的 taskId')
  return [...new Set(ids)].sort()
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 写进 step summary 的失败摘要：压成一行并限长，避免把 getPnpmBin() 之类的大段排查信息灌进摘要 */
function briefError(error: unknown): string {
  const singleLine = errorMessage(error).replace(/\s+/g, ' ').trim()
  return singleLine.length > 300 ? `${singleLine.slice(0, 300)}…` : singleLine
}

export interface CiPlanExec {
  /** 返回 `git diff --name-only base head` 的 stdout；失败抛出 */
  readDiff?: (base: string, head: string, cwd: string) => string
  /** 返回 `turbo run test --affected --dry=json` 的 stdout；失败抛出 */
  readAffected?: (cwd: string) => string
}

function defaultReadDiff(base: string, head: string, cwd: string): string {
  return execFileSync('git', ['diff', '--name-only', base, head], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function defaultReadAffected(cwd: string): string {
  return execFileSync(getPnpmBin(), ['exec', 'turbo', 'run', 'test', '--affected', '--dry=json'], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 1 << 30,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

/**
 * 跑真实的 git / turbo 求解计划；单个失败都折算成 facts 里的 null（不抛出），交给纯决策保守处理。
 * 测试可注入 exec 覆盖各分支。
 */
export function runCiPlan(
  cwd: string = REPO_ROOT,
  env: NodeJS.ProcessEnv = process.env,
  exec: CiPlanExec = {},
): CiPlanDecision {
  const base = env.TURBO_SCM_BASE?.trim() ?? ''
  const head = env.TURBO_SCM_HEAD?.trim() ?? ''
  if (!isUsableRef(base) || !isUsableRef(head))
    return decideCiPlan({ base, head, affectedTasks: null, changedFiles: null })

  let changedFiles: string[] | null = null
  let diffError: string | undefined
  try {
    const raw = (exec.readDiff ?? defaultReadDiff)(base, head, cwd)
    changedFiles = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '')
  } catch (error) {
    diffError = briefError(error)
  }

  let affectedTasks: string[] | null = null
  let planError: string | undefined
  try {
    affectedTasks = affectedTaskIdsFromDry((exec.readAffected ?? defaultReadAffected)(cwd))
  } catch (error) {
    planError = briefError(error)
  }

  return decideCiPlan({ base, head, affectedTasks, changedFiles, planError, diffError })
}

function code(value: string): string {
  return value === '' ? '（空）' : `\`${value.replace(/`/g, '&#96;')}\``
}

/** 写进 `$GITHUB_STEP_SUMMARY` 的 markdown */
export function formatStepSummary(decision: CiPlanDecision): string {
  const lines = [
    '## CI 测试计划（浏览器安装 / 根级扫描补充测试）',
    '',
    '| 项 | 值 |',
    '| --- | --- |',
    `| base | ${code(decision.base)} |`,
    `| head | ${code(decision.head)} |`,
    `| 变更文件数 | ${decision.changedFiles === null ? '未知' : decision.changedFiles.length} |`,
    `| test 计划任务数 | ${decision.affectedTasks.length} |`,
    `| 安装 Chromium headless shell | ${decision.browserInstall ? '是' : '否'} |`,
    `| 补跑 @walnut/scripts 测试 | ${decision.scriptsSupplement ? '是' : '否'} |`,
    '',
    '判据：',
    ...decision.reasons.map((reason) => `- ${reason}`),
  ]
  return `${lines.join('\n')}\n`
}

/** 把决策写到 GitHub 输出、step summary 与普通日志 */
export function publishCiPlan(
  decision: CiPlanDecision,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const outputFile = env.GITHUB_OUTPUT
  if (outputFile !== undefined && outputFile !== '')
    appendFileSync(
      outputFile,
      `browser_install=${String(decision.browserInstall)}\nscripts_supplement=${String(decision.scriptsSupplement)}\n`,
      'utf8',
    )

  const summaryFile = env.GITHUB_STEP_SUMMARY
  if (summaryFile !== undefined && summaryFile !== '')
    appendFileSync(summaryFile, formatStepSummary(decision), 'utf8')

  console.log(
    `CI test plan: browser_install=${String(decision.browserInstall)} scripts_supplement=${String(decision.scriptsSupplement)} ` +
      `(affected tasks: ${decision.affectedTasks.length}, changed files: ${decision.changedFiles === null ? 'unknown' : decision.changedFiles.length})`,
  )
  for (const reason of decision.reasons) console.log(`  - ${reason}`)
}

/** 入口：任何意外都不抛，改为保守决策（输出缺失时 workflow 的 `!= 'false'` 也会执行） */
export function main(): void {
  const env = process.env
  let decision: CiPlanDecision
  try {
    decision = runCiPlan(REPO_ROOT, env)
  } catch (error) {
    decision = decideCiPlan({
      base: env.TURBO_SCM_BASE,
      head: env.TURBO_SCM_HEAD,
      affectedTasks: null,
      changedFiles: null,
      planError: briefError(error),
    })
  }
  publishCiPlan(decision, env)
}

const invoked = process.argv[1]
if (invoked !== undefined && path.resolve(invoked) === path.resolve(fileURLToPath(import.meta.url)))
  main()

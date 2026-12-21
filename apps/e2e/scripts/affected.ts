/**
 * `e2e:affected`：按 `git diff --name-only <base>...HEAD` 选择 E2E 子集。
 *
 * 分工：
 * - 映射规则在 `scripts/affected-plan.ts`（纯函数、有单测）；
 * - 这里只做 git 读取、打印计划、**经 `scripts/run.ts` 执行** —— 抢 run 级锁、preflight、
 *   基线决策与 `playwright test` 的硬顺序全部保持不变（不变量 6）；
 * - `--base` 参数化，默认 `origin/main`；引用不存在时按前置条件失败（退出码 2）并给出修复建议；
 * - `--json` 输出机器可读的计划（含 `targetProfiles`），**不执行** —— 给将来的动态 matrix 留口；
 */
import { execFileSync, spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  affectedTargetProfiles,
  classifyAffectedPaths,
  describeAffectedPlan,
} from './affected-plan.ts'
import { E2ePreconditionError, reportFailure } from './failure.ts'

/**
 * 这里**不**从 `./env.ts` 取根路径：`env.ts` 会 `require('@walnut/contract')` 的 CJS 产物，
 * 而 `--json` 计划只需要 git + 纯映射规则。PR 的 `e2e-affected` 非阻塞 job 因此可以**不 install、
 * 不 build** 直接跑（Node 24 原生剥离 TS）；`--base` 读取同样只依赖 git。
 */
const E2E_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = path.resolve(E2E_ROOT, '../..')

const DEFAULT_BASE = 'origin/main'

const USAGE = [
  '用法：node scripts/affected.ts [base] [--base <ref>] [--json]',
  '',
  `  base 默认 ${DEFAULT_BASE}；也可用 --base=<ref> 或位置参数。`,
  '  默认打印计划；有需要跑的用例时经 scripts/run.ts 执行（抢锁 / 基线 / webServer 不变）。',
  '  --json 只打印机器可读计划（含 targetProfiles）并退出 0，不执行用例。',
  '  未映射的改动一律回退全量（安全网）。',
].join('\n')

function gitOutput(args: readonly string[]): string {
  return execFileSync('git', args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
}

/** 解析 base（`--base <ref>` / `--base=<ref>` / 第一个位置参数；`--help` / `--json` 单独返回） */
function parseArgs(argv: readonly string[]): { base: string; help: boolean; json: boolean } {
  let base = DEFAULT_BASE
  let help = false
  let json = false

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    if (arg === '--help' || arg === '-h') {
      help = true
      continue
    }
    if (arg === '--json') {
      json = true
      continue
    }
    if (arg === '--base') {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('-')) {
        throw new E2ePreconditionError('--base 需要一个 git ref（如 origin/main、main 或提交 sha）')
      }
      base = value
      index++
      continue
    }
    if (arg.startsWith('--base=')) {
      const value = arg.slice('--base='.length)
      if (value === '') {
        throw new E2ePreconditionError('--base= 后面需要一个 git ref')
      }
      base = value
      continue
    }
    if (!arg.startsWith('-')) {
      base = arg
      continue
    }
    throw new E2ePreconditionError(`不认识的参数「${arg}」\n${USAGE}`)
  }

  return { base, help, json }
}

/** base 必须是可解析的 commit-ish；缺失时给出与默认值相关的明确处置。 */
function assertBaseExists(base: string): void {
  try {
    gitOutput(['rev-parse', '--verify', '--quiet', `${base}^{commit}`])
  } catch {
    throw new E2ePreconditionError(
      `找不到 base 引用「${base}」。默认 base 是 ${DEFAULT_BASE}：先 \`git fetch origin main\`，` +
        '或用 `--base <ref>` 指定一个存在的分支 / tag / 提交 sha（浅克隆还需 `git fetch --unshallow`）。',
    )
  }
}

function readChangedPaths(base: string): string[] {
  try {
    return gitOutput(['diff', '--name-only', `${base}...HEAD`])
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '')
  } catch (error) {
    throw new E2ePreconditionError(
      `读不到 ${base}...HEAD 的改动：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

function main(): void {
  const { base, help, json } = parseArgs(process.argv.slice(2))
  if (help) {
    console.log(USAGE)
    return
  }

  assertBaseExists(base)
  const changedPaths = readChangedPaths(base)
  const plan = classifyAffectedPaths(changedPaths)

  if (json) {
    // stdout 只有这一份 JSON（与 data-key.ts 的 --cache-key 同口径：机器消费者不解析日志）
    console.log(
      JSON.stringify(
        {
          base,
          mode: plan.mode,
          projects: plan.projects,
          targetProfiles: affectedTargetProfiles(plan),
          rebuild: plan.rebuild,
          reason: plan.reason,
          changedPaths: plan.changedPaths,
        },
        null,
        2,
      ),
    )
    return
  }

  console.log(`[e2e/affected] base=${base}，改动 ${changedPaths.length} 个文件`)
  for (const changedPath of changedPaths) {
    console.log(`  - ${changedPath}`)
  }
  console.log(`[e2e/affected] 判定：${describeAffectedPlan(plan)}`)

  if (plan.mode === 'skip') {
    return
  }

  const args =
    plan.mode === 'projects' ? plan.projects.map((project) => `--project=${project}`) : []
  if (plan.rebuild) {
    args.push('--rebuild-baseline')
  }

  console.log(`[e2e/affected] 执行：node scripts/run.ts ${args.join(' ')}`.trimEnd())
  const result = spawnSync(process.execPath, [path.join(E2E_ROOT, 'scripts/run.ts'), ...args], {
    cwd: E2E_ROOT,
    stdio: 'inherit',
    windowsHide: true,
  })
  if (result.error !== undefined && result.error !== null) {
    throw result.error
  }
  process.exitCode = result.status ?? 1
}

try {
  main()
} catch (error) {
  process.exitCode = reportFailure('e2e/affected', error)
}

/**
 * Release PR 的确定性逻辑：命名 / 正文 / 必需检查判定 / 轮询等待 —— 纯逻辑或有测试缝。
 *
 * 为什么单独成模块：`steps.ts` 负责 git 与 GitHub 的副作用，这里只回答「PR 长什么样」与
 * 「现在能不能合并、还要等什么」。等待循环注入 `sleep` / `now` / 取数函数，单测可以在
 * 零网络、零真实等待的前提下覆盖 pending → passed、失败即停、超时、已合并等路径。
 */

import type { GithubCheckRun, GithubCheckRuns, GithubPullRequest } from './github.ts'
import process from 'node:process'

/**
 * branch protection 在 main 上要求的 6 个 status check（名字 = workflow job 的 name）。
 * 改 workflow job name 或这份清单时，__tests__/required-check-names.test.ts 会解析真实
 * `.github/workflows/*.yml` 校验两边一致——不要只改一边，也不要只改测试期望。
 */
export const RELEASE_PR_REQUIRED_CHECKS: readonly string[] = [
  'Lint / Types / Test / Boundaries',
  'Build (server + shared packages, admin if secrets available)',
  'OpenAPI drift (export + generate)',
  'Auth authorization matrix (DB-backed)',
  'Real server process e2e (dist + HTTP)',
  'Dependency review (advisory)',
]

/** PR 等待默认上限 30 分钟；可用环境变量 `RELEASE_PR_WAIT_TIMEOUT_MS` 覆盖 */
export const RELEASE_PR_WAIT_TIMEOUT_DEFAULT_MS = 30 * 60_000
/** 轮询间隔（15s）：每次轮询都打心跳日志，避免长时间无声等待 */
export const RELEASE_PR_POLL_INTERVAL_DEFAULT_MS = 15_000

/** 已定义的失败结论（非 required 的检查失败也会让发版停手：不合并红灯 PR） */
const FAILED_CONCLUSIONS = new Set([
  'failure',
  'cancelled',
  'timed_out',
  'action_required',
  'startup_failure',
  'stale',
])

function normalizedVersion(version: string): string {
  return version.replace(/^v/, '')
}

export function releaseBranchForVersion(version: string): string {
  return `release/v${normalizedVersion(version)}`
}

export function buildReleasePrTitle(version: string): string {
  return `chore(release): v${normalizedVersion(version)}`
}

export interface MergeCommitTitleInput {
  prNumber: number
  owner: string
  headBranch: string
}

export function buildMergeCommitTitle(input: MergeCommitTitleInput): string {
  return `Merge pull request #${input.prNumber} from ${input.owner}/${input.headBranch}`
}

export interface ReleasePrBodyInput {
  version: string
  fromVersion?: string | null
  baseTag?: string | null
  releaseCommitSha?: string | null
  baseBranch?: string
}

export function buildReleasePrBody(input: ReleasePrBodyInput): string {
  const version = normalizedVersion(input.version)
  const fromVersion = input.fromVersion
    ? normalizedVersion(input.fromVersion)
    : input.baseTag
      ? normalizedVersion(input.baseTag)
      : null
  const transition = fromVersion ? `v${fromVersion} → v${version}` : `首次发版 → v${version}`
  const baseTag = input.baseTag ? `v${normalizedVersion(input.baseTag)}` : '（无，首次发版）'
  const releaseCommit =
    input.releaseCommitSha !== null && input.releaseCommitSha !== undefined
      ? `（\`${input.releaseCommitSha.slice(0, 12)}\`）`
      : ''

  return [
    `Automated release PR for v${version}.`,
    '',
    `- Version transition: ${transition}`,
    `- Base tag: ${baseTag}`,
    `- Release commit: \`chore(release): v${version}\`${releaseCommit}`,
    `- PR: \`${releaseBranchForVersion(version)}\` → \`${input.baseBranch ?? 'main'}\``,
    '',
    '`pnpm release` opened this PR after the local release gates passed. ' +
      'Required CI checks run on this PR before merge; `pnpm release` merges it via the GitHub API ' +
      `with a merge commit, fast-forwards local \`main\`, tags the merge commit \`v${version}\`, ` +
      'and pushes only the tag to trigger `release.yml`.',
  ].join('\n')
}

export interface FailedCheck {
  name: string
  status: string
  conclusion: string | null
}

export interface CheckEvaluation {
  phase: 'pending' | 'passed' | 'failed'
  passed: string[]
  pending: string[]
  missing: string[]
  failed: FailedCheck[]
}

/**
 * 判定 check runs 是否满足合并条件：required 必须出现且 completed/success（skipped/neutral
 * 也不算 success）；任何已完成检查落入失败结论都立即失败；缺少/进行中的 required 让 phase 停在 pending。
 */
export function evaluateCheckRuns(
  checks: readonly GithubCheckRun[],
  requiredChecks: readonly string[] = RELEASE_PR_REQUIRED_CHECKS,
): CheckEvaluation {
  const byName = new Map<string, GithubCheckRun>()
  for (const check of checks) byName.set(check.name, check)

  const failed: FailedCheck[] = []
  const failedNames = new Set<string>()
  for (const check of byName.values()) {
    if (
      check.status === 'completed' &&
      check.conclusion !== null &&
      FAILED_CONCLUSIONS.has(check.conclusion)
    ) {
      failed.push({ name: check.name, status: check.status, conclusion: check.conclusion })
      failedNames.add(check.name)
    }
  }

  const passed: string[] = []
  const pending: string[] = []
  const missing: string[] = []
  for (const name of requiredChecks) {
    const check = byName.get(name)
    if (!check) {
      missing.push(name)
      continue
    }
    if (check.status !== 'completed') {
      pending.push(name)
      continue
    }
    if (check.conclusion === 'success') {
      passed.push(name)
      continue
    }
    if (!failedNames.has(name)) {
      failed.push({ name, status: check.status, conclusion: check.conclusion })
      failedNames.add(name)
    }
  }

  if (failed.length > 0) return { phase: 'failed', passed, pending, missing, failed }
  if (pending.length > 0 || missing.length > 0)
    return { phase: 'pending', passed, pending, missing, failed }
  return { phase: 'passed', passed, pending, missing, failed }
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000))
  if (totalSeconds < 60) return `${totalSeconds}s`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`
}

function progressLine(
  evaluation: CheckEvaluation,
  checks: readonly GithubCheckRun[],
  requiredChecks: readonly string[],
  elapsedMs: number,
  mergeableState: string,
): string {
  const statusByName = new Map(checks.map((check) => [check.name, check.status]))
  const parts = [
    `等待 release PR 检查（已耗时 ${formatDuration(elapsedMs)}）：必需检查 ${evaluation.passed.length}/${requiredChecks.length} 通过`,
  ]
  if (evaluation.pending.length > 0) {
    parts.push(
      `进行中：${evaluation.pending
        .map((name) => `${name}（${statusByName.get(name) ?? 'pending'}）`)
        .join('；')}`,
    )
  }
  if (evaluation.missing.length > 0) parts.push(`尚未出现：${evaluation.missing.join('；')}`)
  parts.push(`mergeable_state=${mergeableState}`)
  return parts.join('；')
}

function timeoutError(
  pr: GithubPullRequest,
  evaluation: CheckEvaluation,
  timeoutMs: number,
  elapsedMs: number,
  requiredChecks: readonly string[],
): Error {
  const pendingText =
    evaluation.pending.length > 0 ? `；进行中：${evaluation.pending.join('；')}` : ''
  const missingText =
    evaluation.missing.length > 0 ? `；尚未出现：${evaluation.missing.join('；')}` : ''
  return new Error(
    `等待 release PR #${pr.number} 超时（${formatDuration(elapsedMs)}，上限 ${formatDuration(timeoutMs)}，` +
      `可通过环境变量 RELEASE_PR_WAIT_TIMEOUT_MS 调整）：必需检查 ${evaluation.passed.length}/${requiredChecks.length} 通过` +
      `${pendingText}${missingText}；mergeable_state=${pr.mergeableState}。PR: ${pr.htmlUrl}`,
  )
}

export interface WaitForReleasePrInput {
  prNumber: number
  requiredChecks?: readonly string[]
  timeoutMs: number
  pollIntervalMs?: number
  getPullRequest: (number: number) => Promise<GithubPullRequest>
  listCheckRunsForRef: (sha: string) => Promise<GithubCheckRuns>
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  log?: (message: string) => void
}

export type WaitForReleasePrResult =
  | { kind: 'ready'; pr: GithubPullRequest; checks: GithubCheckRun[] }
  | { kind: 'merged'; pr: GithubPullRequest }

/**
 * 轮询 release PR 直到：必需检查全部 success 且 mergeable_state=clean（ready）、
 * PR 已合并（merged，续跑路径）、检查失败 / 冲突 / 关闭 / 超时（抛错）。
 *
 * 用异步 sleep 而不是阻塞事件循环：release 的 SIGINT/SIGTERM 处理与心跳仍能按时运行。
 */
export async function waitForReleasePr(
  input: WaitForReleasePrInput,
): Promise<WaitForReleasePrResult> {
  const requiredChecks = input.requiredChecks ?? RELEASE_PR_REQUIRED_CHECKS
  const intervalMs = input.pollIntervalMs ?? RELEASE_PR_POLL_INTERVAL_DEFAULT_MS
  const sleep =
    input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = input.now ?? Date.now
  const log = input.log ?? (() => {})
  const startedAt = now()
  let last: {
    pr: GithubPullRequest
    checks: GithubCheckRun[]
    evaluation: CheckEvaluation
  } | null = null

  for (;;) {
    if (last !== null && now() >= startedAt + input.timeoutMs) {
      throw timeoutError(
        last.pr,
        last.evaluation,
        input.timeoutMs,
        now() - startedAt,
        requiredChecks,
      )
    }

    const pr = await input.getPullRequest(input.prNumber)
    if (pr.merged) return { kind: 'merged', pr }
    if (pr.state !== 'open') {
      throw new Error(
        `release PR #${pr.number} 已关闭但未合并（state=${pr.state}），无法继续发版。PR: ${pr.htmlUrl}`,
      )
    }
    if (!pr.headSha) {
      throw new Error(`release PR #${pr.number} 没有 head SHA，无法查询必需检查。PR: ${pr.htmlUrl}`)
    }

    const checkRuns = await input.listCheckRunsForRef(pr.headSha)
    const evaluation = evaluateCheckRuns(checkRuns.checks, requiredChecks)
    last = { pr, checks: checkRuns.checks, evaluation }
    const elapsed = Math.max(0, now() - startedAt)

    if (evaluation.phase === 'failed') {
      const failedText = evaluation.failed
        .map(
          (item) =>
            `${item.name}（${item.status}${item.conclusion === null ? '' : `/${item.conclusion}`}）`,
        )
        .join('；')
      throw new Error(
        `release PR #${pr.number} 的检查失败，已停止等待：${failedText}。PR: ${pr.htmlUrl}`,
      )
    }
    if (pr.mergeableState === 'dirty') {
      throw new Error(
        `release PR #${pr.number} 与 base 分支有冲突（mergeable_state=dirty），无法合并；请解决冲突后重跑。PR: ${pr.htmlUrl}`,
      )
    }
    if (pr.mergeableState === 'draft') {
      throw new Error(
        `release PR #${pr.number} 是 draft（mergeable_state=draft），无法合并。PR: ${pr.htmlUrl}`,
      )
    }
    if (pr.mergeableState === 'behind') {
      throw new Error(
        `release PR #${pr.number} 落后于 base 分支（mergeable_state=behind）；请更新分支后重跑。PR: ${pr.htmlUrl}`,
      )
    }
    if (evaluation.phase === 'passed' && pr.mergeableState === 'clean') {
      log(
        `release PR #${pr.number} 必需检查全部通过且 mergeable_state=clean（已等待 ${formatDuration(elapsed)}）`,
      )
      return { kind: 'ready', pr, checks: checkRuns.checks }
    }

    log(progressLine(evaluation, checkRuns.checks, requiredChecks, elapsed, pr.mergeableState))
    const remaining = startedAt + input.timeoutMs - now()
    if (remaining <= 0) {
      throw timeoutError(pr, evaluation, input.timeoutMs, now() - startedAt, requiredChecks)
    }
    await sleep(Math.min(intervalMs, remaining))
  }
}

/** 读 `RELEASE_PR_WAIT_TIMEOUT_MS`（正整数毫秒）；缺失 / 非法回退 30 分钟 */
export function releasePrWaitTimeoutMs(
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  const raw = env.RELEASE_PR_WAIT_TIMEOUT_MS?.trim()
  if (raw !== undefined && raw !== '') {
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed)
  }
  return RELEASE_PR_WAIT_TIMEOUT_DEFAULT_MS
}

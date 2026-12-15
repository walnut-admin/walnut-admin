/**
 * Release PR 流程需要的 git **查询**：远端 release 分支指向、origin/main 提交、祖先判断。
 *
 * 写动作（fetch / merge --ff-only / push）留在 steps.ts 里走 `runArgs`（实况输出 + 进程树
 * 收尾 + 剥过凭据的环境）；这里只放需要同步取结果、且秒级返回的只读查询。所有命令 argv
 * 直传、cwd 固定仓库根、受 `GIT_TERMINAL_PROMPT=0` 与超时约束。
 */

import { spawnSync } from 'node:child_process'
import { assertSafeRef } from '@walnut/scripts/lib/ref-guard'
import { REPO_ROOT } from '@walnut/scripts/lib/repo-root'
import { RELEASE_CHILD_ENV } from './env.ts'

const GIT_READ_TIMEOUT_MS = 60_000

interface GitSyncResult {
  code: number
  stdout: string
  stderr: string
}

function runGitSync(args: string[]): GitSyncResult {
  const result = spawnSync('git', args, {
    cwd: REPO_ROOT,
    env: RELEASE_CHILD_ENV,
    encoding: 'utf8',
    timeout: GIT_READ_TIMEOUT_MS,
    windowsHide: true,
  })
  return {
    code: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? result.error?.message ?? '',
  }
}

function failureDetail(result: GitSyncResult): string {
  const detail = [result.stderr.trim(), result.stdout.trim()].filter(Boolean).join('\n')
  return detail === '' ? `退出码 ${result.code}` : detail
}

/** 远端 `refs/heads/<branch>` 的 commit sha；分支不存在返回 null（git 跑不动则抛） */
export function remoteBranchCommit(branch: string): string | null {
  const safe = assertSafeRef(branch, '分支名')
  const ref = `refs/heads/${safe}`
  const result = runGitSync(['ls-remote', '--heads', 'origin', ref])
  if (result.code !== 0) {
    throw new Error(`查询远端分支 ${safe} 失败（git ls-remote）：${failureDetail(result)}`)
  }
  const line = result.stdout
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find(Boolean)
  if (line === undefined) return null
  const sha = line.split(/\s+/)[0] ?? ''
  if (!/^[0-9a-f]{40,64}$/.test(sha)) {
    throw new Error(`git ls-remote 对 ${safe} 返回了无法识别的 sha：${line.slice(0, 120)}`)
  }
  return sha
}

/** 某个 ref 的完整 commit sha（解析不到抛） */
export function revParseCommit(ref: string): string {
  const safe = assertSafeRef(ref, 'ref')
  const result = runGitSync(['rev-parse', '--verify', `${safe}^{commit}`])
  if (result.code !== 0) {
    throw new Error(`解析 ${ref} 的 commit 失败：${failureDetail(result)}`)
  }
  const sha = result.stdout.trim()
  if (sha === '') throw new Error(`git rev-parse ${ref} 没有输出 commit sha`)
  return sha
}

/**
 * `ancestor` 是否是 `descendant` 的祖先（含相等）。
 * git merge-base --is-ancestor：0 = 是、1 = 否、其它 = 查询本身失败（抛，不能当成否）。
 */
export function isAncestor(ancestor: string, descendant: string): boolean {
  const result = runGitSync([
    'merge-base',
    '--is-ancestor',
    assertSafeRef(ancestor, '祖先 ref'),
    assertSafeRef(descendant, '后代 ref'),
  ])
  if (result.code === 0) return true
  if (result.code === 1) return false
  throw new Error(`判断祖先关系失败（${ancestor} → ${descendant}）：${failureDetail(result)}`)
}

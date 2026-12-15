/**
 * GitHub 凭据解析 —— release PR 流程与 git-cliff 元数据共用。
 *
 * 发版写入面（推送 release 分支 / 创建与合并 PR / 轮询 checks）**必须**有 GitHub token；
 * 只读与演练入口（`--status` / `--plan` / `--dry-run` / `--intent-only`）仍可没有 token。
 * 来源顺序：`--token` > `GITHUB_TOKEN` > `GH_TOKEN` > `git credential fill`（按 origin
 * 的 host 读本地 credential helper，best-effort，GIT_TERMINAL_PROMPT=0 + 超时）。
 * 不落盘、不写任何本机凭证文件；日志里只出现掩码 + 来源名。
 */

import type { ReleaseArgs } from './args.ts'
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { gitRemoteUrl } from '@walnut/scripts/lib/git'
import { parseGithubRemote, tokenFromEnv } from '@walnut/scripts/lib/github'

const GIT_CREDENTIAL_TIMEOUT_MS = 5_000

export type TokenSource = '--token' | 'GITHUB_TOKEN' | 'GH_TOKEN' | 'git-credential'

export interface ResolvedToken {
  token: string | null
  /** 人话来源（日志里只出现掩码 + 这个来源名） */
  source: TokenSource | null
}

export interface ResolveTokenOptions {
  /** 环境变量口径（用例可注入；默认 process.env） */
  env?: Readonly<Record<string, string | undefined>>
  /** git remote 地址；`undefined` = 读 `git remote get-url origin`，显式 null = 不读远端 */
  remoteUrl?: string | null
  /**
   * git credential 回退的测试缝：`undefined` = 用默认 `git credential fill`；
   * `null` = 显式禁用回退；函数 = 注入（host → password）。
   */
  readGitCredential?: ((host: string) => string | null) | null
}

/** best-effort 读本地 git credential store 的 password（失败/超时/无字段都返回 null） */
function gitCredentialPassword(host: string): string | null {
  // host 拼进 git 的 stdin 协议，控制字符不该到那里
  if (/[\r\n\0]/.test(host)) return null
  const result = spawnSync('git', ['credential', 'fill'], {
    input: `protocol=https\nhost=${host}\n\n`,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    timeout: GIT_CREDENTIAL_TIMEOUT_MS,
    windowsHide: true,
  })
  if (result.error || result.status !== 0) return null
  const password = /^password=(.+)$/m.exec(result.stdout ?? '')?.[1]?.trim()
  return password !== undefined && password !== '' ? password : null
}

export function resolveToken(args: ReleaseArgs, options: ResolveTokenOptions = {}): ResolvedToken {
  if (args.token) return { token: args.token, source: '--token' }

  const fromEnv = tokenFromEnv(options.env ?? process.env)
  if (fromEnv.token) return fromEnv

  const reader =
    options.readGitCredential === undefined ? gitCredentialPassword : options.readGitCredential
  if (reader === null) return { token: null, source: null }

  const remote = options.remoteUrl === undefined ? gitRemoteUrl() : options.remoteUrl
  if (!remote) return { token: null, source: null }
  const repo = parseGithubRemote(remote)
  if (!repo) return { token: null, source: null }

  const token = reader(repo.host)
  if (!token) return { token: null, source: null }
  return { token, source: 'git-credential' }
}

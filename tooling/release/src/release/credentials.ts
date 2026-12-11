/**
 * GitHub 凭据解析 —— 只用于 git-cliff 调 GitHub API 补 PR 号与作者。
 *
 * 不落任何本机凭证文件：本地不创建 Release，没有「必须持久化写权限凭据」的场景，
 * 为 changelog 里多一个 PR 号不值得留长期令牌。来源顺序：`--token` > `GITHUB_TOKEN` >
 * `GH_TOKEN` > 无；未提供 token 不是错误（公开仓匿名配额够一次发版），条目会降级为
 * 纯 commit 链接。需要「缺 token 就硬失败」时用 `--require-github-meta`。
 */

import type { ReleaseArgs } from './args.ts'
import { tokenFromEnv } from '@walnut/scripts/lib/github'

export interface ResolvedToken {
  token: string | null
  /** 人话来源（日志里只出现掩码 + 这个来源名） */
  source: '--token' | 'GITHUB_TOKEN' | 'GH_TOKEN' | null
}

export function resolveToken(args: ReleaseArgs): ResolvedToken {
  if (args.token) return { token: args.token, source: '--token' }
  return tokenFromEnv()
}

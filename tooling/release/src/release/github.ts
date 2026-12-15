/**
 * GitHub REST 客户端：Release 查询 + release PR 生命周期（PR / checks / merge）。
 *
 * GET/POST/PUT/DELETE 共用重试与报错口径：5xx/超时/网络错误退避重试，4xx 立即失败并带回截断
 * 响应体；Release 404 仍翻译成 null（「没有」≠「查不到」）。本模块不建、不改 GitHub Release
 * （那是 `release.yml` 的职责）。凭据只走 Authorization 头，写操作缺 token 在发请求前拒绝。
 * remote 解析 / token 掩码 / API 地址已下沉到 `@walnut/scripts/lib/github`。
 */

import type { GithubRepo } from '@walnut/scripts/lib/github'
import { apiBase } from '@walnut/scripts/lib/github'

export type { GithubRepo } from '@walnut/scripts/lib/github'
export { maskToken, parseGithubRemote } from '@walnut/scripts/lib/github'

const TIMEOUT_MS = 15_000
/** GitHub 官方的 API 版本头；不变更它就永远走稳定的响应形状 */
const API_VERSION = '2022-11-28'
/** 5xx / 超时重试：GitHub 偶发 5xx 时不必让人重跑；4xx 是确定性问题，立刻抛 */
const RETRY_DELAYS_MS = [500, 2000]
const RETRYABLE_STATUS = (status: number) => status >= 500

export interface GithubClient {
  /** null = 未提供 token（公开仓只读查询可用匿名，限流 60 次/小时） */
  token: string | null
  repo: GithubRepo
}

export interface GithubRelease {
  id: number
  tagName: string
  name: string
  body: string
  url: string
  draft: boolean
  prerelease: boolean
}

export interface GithubPullRequest {
  number: number
  state: string
  merged: boolean
  mergeable: boolean | null
  mergeableState: string
  mergeCommitSha: string | null
  headSha: string | null
  htmlUrl: string
}

export interface GithubCheckRun {
  name: string
  status: string
  conclusion: string | null
}

export interface GithubCheckRuns {
  totalCount: number
  checks: GithubCheckRun[]
}

export interface CreatePullRequestInput {
  head: string
  base: string
  title: string
  body: string
}

export interface MergePullRequestInput {
  title: string
  message: string
}

export interface MergePullRequestResult {
  merged: boolean
  sha: string | null
}

function headers(client: GithubClient, hasBody: boolean): Record<string, string> {
  const base: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': API_VERSION,
    'User-Agent': 'walnut-admin-release',
  }
  if (hasBody) base['Content-Type'] = 'application/json'
  // 凭据一律走 Authorization 头，**不进 URL** —— 查询串会留在各层访问日志里
  if (client.token) base.Authorization = `Bearer ${client.token}`
  return base
}

/** 写操作（创建/合并 PR、删分支）必须带 token：在发请求之前拒绝，避免不可解释的 401/403 */
function requireToken(client: GithubClient, action: string): string {
  if (!client.token) {
    throw new Error(
      `GitHub 写操作（${action}）需要 token：release 流程应在开始前解析并校验 GITHUB_TOKEN / --token`,
    )
  }
  return client.token
}

type RequestOutcome = { ok: true; text: string } | { ok: false; status: number; text: string }

async function requestOnce(
  client: GithubClient,
  method: string,
  path: string,
  body: unknown,
): Promise<RequestOutcome> {
  const url = `${apiBase(client.repo)}/repos/${client.repo.owner}/${client.repo.repo}${path}`
  const response = await fetch(url, {
    method,
    headers: headers(client, body !== undefined),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const text = await response.text()
  return response.ok ? { ok: true, text } : { ok: false, status: response.status, text }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function parseJsonText<T>(method: string, path: string, text: string): T {
  if (text.trim() === '') return null as T
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error(`GitHub API ${method} ${path} 返回的不是 JSON：${text.slice(0, 120)}`)
  }
}

/**
 * 通用请求：GET / POST / PUT / DELETE。
 *
 * 404 默认按 4xx 立即失败；`allowNotFound` 为真时返回 null（只用于「查有没有」的只读面）。
 * 错误体截断到 300 字，避免把整页 HTML 打进日志；4xx 不重试。
 */
async function requestJson<T>(
  client: GithubClient,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  options: { body?: unknown; allowNotFound?: boolean } = {},
): Promise<T> {
  const { body, allowNotFound = false } = options
  for (let attempt = 0; ; attempt++) {
    let outcome: RequestOutcome
    try {
      outcome = await requestOnce(client, method, path, body)
    } catch (error: any) {
      // 超时 / 网络错误同样重试；用尽后原样抛出（调用方按「请求失败」处理）
      if (attempt >= RETRY_DELAYS_MS.length) throw error
      await sleep(RETRY_DELAYS_MS[attempt]!)
      continue
    }
    if (outcome.ok) return parseJsonText<T>(method, path, outcome.text)
    if (outcome.status === 404 && allowNotFound) return null as T
    if (RETRYABLE_STATUS(outcome.status) && attempt < RETRY_DELAYS_MS.length) {
      await sleep(RETRY_DELAYS_MS[attempt]!)
      continue
    }
    const snippet = outcome.text.trim().slice(0, 300)
    throw new Error(
      `GitHub API ${method} ${path} 失败：HTTP ${outcome.status}${snippet === '' ? '' : ` ${snippet}`}`,
    )
  }
}

/** 把 API 返回体收口成 Release；**null / 非对象 / 缺 id 一律返回 null */
function toReleaseOrNull(raw: unknown): GithubRelease | null {
  if (raw === null || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  if (record.id === null || record.id === undefined || record.id === '') return null
  return {
    id: Number(record.id),
    tagName: String(record.tag_name ?? ''),
    name: String(record.name ?? ''),
    body: String(record.body ?? ''),
    url: String(record.html_url ?? ''),
    draft: Boolean(record.draft),
    prerelease: Boolean(record.prerelease),
  }
}

/** 把 API 返回体收口成 PR；形状不可识别返回 null */
function toPullRequestOrNull(raw: unknown): GithubPullRequest | null {
  if (raw === null || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const number = Number(record.number)
  if (!Number.isInteger(number) || number <= 0) return null
  const head =
    record.head !== null && typeof record.head === 'object'
      ? (record.head as Record<string, unknown>)
      : {}
  return {
    number,
    state: String(record.state ?? ''),
    merged: Boolean(record.merged) || typeof record.merged_at === 'string',
    mergeable: typeof record.mergeable === 'boolean' ? record.mergeable : null,
    mergeableState:
      typeof record.mergeable_state === 'string' && record.mergeable_state !== ''
        ? record.mergeable_state
        : 'unknown',
    mergeCommitSha:
      typeof record.merge_commit_sha === 'string' && record.merge_commit_sha !== ''
        ? record.merge_commit_sha
        : null,
    headSha: typeof head.sha === 'string' && head.sha !== '' ? head.sha : null,
    htmlUrl: String(record.html_url ?? ''),
  }
}

function toCheckRunOrNull(raw: unknown): GithubCheckRun | null {
  if (raw === null || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const name = typeof record.name === 'string' ? record.name : ''
  if (name === '') return null
  return {
    name,
    status: typeof record.status === 'string' ? record.status : '',
    conclusion:
      typeof record.conclusion === 'string' && record.conclusion !== '' ? record.conclusion : null,
  }
}

/**
 * 查某个 tag 的 Release。返回 null 的三种情形都算「没有」而不是错误：404、200 + 空
 * 响应体、响应体没有 `id`。网络故障 / 5xx 用尽重试则抛，调用方据此把 `releaseChecked`
 * 置 false —— 查询失败绝不能被当成远端没有 Release。
 */
export async function findRelease(
  client: GithubClient,
  tag: string,
): Promise<GithubRelease | null> {
  const raw = await requestJson<unknown>(
    client,
    'GET',
    `/releases/tags/${encodeURIComponent(tag)}`,
    { allowNotFound: true },
  )
  return toReleaseOrNull(raw)
}

/** 按 head 分支查 PR（state='open' 复用；'all' 用来发现已合并的 PR） */
export async function findPullRequestsByHead(
  client: GithubClient,
  headBranch: string,
  state: 'open' | 'all' = 'open',
): Promise<GithubPullRequest[]> {
  const query = new URLSearchParams({
    head: `${client.repo.owner}:${headBranch}`,
    state,
    per_page: '100',
  })
  const raw = await requestJson<unknown>(client, 'GET', `/pulls?${query.toString()}`)
  if (!Array.isArray(raw)) throw new TypeError('GitHub API GET /pulls 返回的不是数组')
  return raw.map(toPullRequestOrNull).filter((pr): pr is GithubPullRequest => pr !== null)
}

export async function createPullRequest(
  client: GithubClient,
  input: CreatePullRequestInput,
): Promise<GithubPullRequest> {
  requireToken(client, '创建 release PR')
  const raw = await requestJson<unknown>(client, 'POST', '/pulls', {
    body: {
      head: input.head,
      base: input.base,
      title: input.title,
      body: input.body,
    },
  })
  const pr = toPullRequestOrNull(raw)
  if (!pr) throw new Error('GitHub API POST /pulls 返回的 PR 形状无法识别')
  return pr
}

export async function getPullRequest(
  client: GithubClient,
  number: number,
): Promise<GithubPullRequest> {
  if (!Number.isInteger(number) || number <= 0)
    throw new Error(`getPullRequest 需要正整数 PR 编号，收到 ${number}`)
  const raw = await requestJson<unknown>(client, 'GET', `/pulls/${number}`)
  const pr = toPullRequestOrNull(raw)
  if (!pr) throw new Error(`GitHub API GET /pulls/${number} 返回的 PR 形状无法识别`)
  return pr
}

/**
 * 列某个 commit 的 check runs（filter=latest，同名只取最新一次）。
 * total_count > 100 时按页拉齐，避免只看到前 100 条。
 */
export async function listCheckRunsForRef(
  client: GithubClient,
  sha: string,
): Promise<GithubCheckRuns> {
  const ref = sha.trim()
  if (ref === '') throw new Error('listCheckRunsForRef 需要 commit sha')
  const checks: GithubCheckRun[] = []
  let totalCount = 0
  for (let page = 1; page <= 20; page++) {
    const pageQuery = page === 1 ? '' : `&page=${page}`
    const raw = await requestJson<Record<string, unknown> | null>(
      client,
      'GET',
      `/commits/${encodeURIComponent(ref)}/check-runs?per_page=100${pageQuery}`,
    )
    if (!raw || typeof raw !== 'object') break
    if (page === 1) {
      const count = Number(raw.total_count)
      if (Number.isFinite(count) && count >= 0) totalCount = count
    }
    const runs = Array.isArray(raw.check_runs) ? raw.check_runs : []
    for (const item of runs) {
      const check = toCheckRunOrNull(item)
      if (check) checks.push(check)
    }
    if (runs.length === 0) break
    if (totalCount > 0 && checks.length >= totalCount) break
  }
  return { totalCount: totalCount || checks.length, checks }
}

/** 合并 PR（merge_method 固定 merge：保留 release 提交在历史里，不改写它） */
export async function mergePullRequest(
  client: GithubClient,
  number: number,
  input: MergePullRequestInput,
): Promise<MergePullRequestResult> {
  requireToken(client, '合并 release PR')
  if (!Number.isInteger(number) || number <= 0)
    throw new Error(`mergePullRequest 需要正整数 PR 编号，收到 ${number}`)
  const raw = await requestJson<Record<string, unknown> | null>(
    client,
    'PUT',
    `/pulls/${number}/merge`,
    {
      body: {
        merge_method: 'merge',
        commit_title: input.title,
        commit_message: input.message,
      },
    },
  )
  return {
    merged: Boolean(raw?.merged),
    sha: typeof raw?.sha === 'string' && raw.sha !== '' ? raw.sha : null,
  }
}

/** 删除远端分支（PR 合并后的 best-effort 清理；调用方负责忽略失败） */
export async function deleteBranchRef(client: GithubClient, branch: string): Promise<void> {
  requireToken(client, '删除 release 分支')
  const path = branch
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  await requestJson<unknown>(client, 'DELETE', `/git/refs/heads/${path}`)
}

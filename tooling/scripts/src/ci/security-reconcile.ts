/**
 * GitHub Dependabot 告警对账（G3，**只读**）：open alerts ↔ auditConfig.ignoreGhsas ↔ audit 快照。
 *
 * ## 它回答的问题
 *
 * pnpm 侧的「接受登记」与 GitHub 侧的告警看板是两本账：登记过的条目在 Dependabot 上仍然开着，
 * 真欠账被淹没。本工具把 open alerts 分三桶，供人工 dismiss / reopen：
 *
 * - **可 dismiss**：GHSA 命中 `auditConfig.ignoreGhsas`（已按判据①②③登记接受）；
 * - **应关注**：命中 audit 快照（真实可达但暂未修，快照里有 reason 指针）；
 * - **新增欠账**：两边都不在 —— 需要按治理页三档处置。
 *
 * ## 它**不**做什么
 *
 * 不执行 dismiss。PATCH `/dependabot/alerts/{number}` 是不可逆错觉的开始（dismiss ≠ 修复），
 * 处置动作要人看着清单做、理由写在告警上（`not_used` / `tolerable_risk` + auditConfig 指针）。
 *
 * ## API 要点（2026-12-04 实测）
 *
 * - `GET /repos/{owner}/{repo}/dependabot/alerts?state=open&per_page=100`；
 * - 该端点**不支持 `page` 参数**（400），必须读响应 `Link` 头的 `rel="next"` 游标翻页；
 * - 认证：本地 `git credential fill` 的 PAT（alerts 端点要求 `security_events` / repo admin）；
 *   环境里已有 `GITHUB_TOKEN` / `GH_TOKEN` 时优先用环境变量。
 *
 * 纯函数（Link 解析 / 响应解析 / 三桶划分 / 登记簿提取）与 IO 分开；IO 只做只读 GET。
 */

import type { AuditBaselineEntry } from './audit-gate.ts'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parse as parseYaml } from 'yaml'
import { PreconditionError } from '../lib/errors.ts'
import { gitRemoteUrl } from '../lib/git.ts'
import { apiBase, parseGithubRemote } from '../lib/github.ts'
import { out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'
import { AUDIT_BASELINE_FILE, parseBaseline } from './audit-gate.ts'

/** 一条 Dependabot alert 的对账所需字段（其余字段不读，避免把 API 形状带进判定面） */
export interface DependabotAlert {
  /** alert 编号（PATCH /dependabot/alerts/{number} 用的就是它） */
  number: number
  ghsa: string
  pkg: string
  severity: string
}

export interface ReconcileBuckets {
  /** 命中 auditConfig.ignoreGhsas：可 dismiss */
  dismissible: DependabotAlert[]
  /** 命中 audit 快照：真实可达但暂未修，保持 open */
  watch: DependabotAlert[]
  /** 两边都不在：新增欠账 */
  newDebt: DependabotAlert[]
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${what} 不是对象`)
  }
  return value as Record<string, unknown>
}

function requireString(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`${what} 必须是非空字符串（实际：${JSON.stringify(value)}）`)
  }
  return value
}

/** 解析 `Link` 头里的 `rel="next"`（没有就返回 null；GitHub 用逗号分隔多条链接） */
export function parseNextLink(linkHeader: string | null | undefined): string | null {
  if (linkHeader === null || linkHeader === undefined || linkHeader.trim() === '') return null
  for (const part of linkHeader.split(',')) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part.trim())
    if (match !== null) return match[1] ?? null
  }
  return null
}

/** 解析单页 Dependabot alerts 响应（数组）。字段缺失是 API 契约变化，抛而不是静默跳过 */
export function parseDependabotAlerts(raw: unknown): DependabotAlert[] {
  if (!Array.isArray(raw)) throw new TypeError('Dependabot alerts 响应不是数组')
  return raw
    .map((value) => {
      const alert = asRecord(value, 'dependabot alert')
      const number = alert.number
      if (typeof number !== 'number' || !Number.isInteger(number)) {
        throw new TypeError(`dependabot alert 的 number 不是整数：${JSON.stringify(number)}`)
      }
      const advisory = asRecord(alert.security_advisory, 'alert.security_advisory')
      const dependency = asRecord(alert.dependency, 'alert.dependency')
      const pkg = asRecord(dependency.package, 'alert.dependency.package')
      return {
        number,
        ghsa: requireString(advisory.ghsa_id, 'alert.security_advisory.ghsa_id'),
        pkg: requireString(pkg.name, 'alert.dependency.package.name'),
        severity:
          typeof advisory.severity === 'string' && advisory.severity !== ''
            ? advisory.severity
            : 'unknown',
      }
    })
    .sort(compareAlerts)
}

function compareAlerts(a: DependabotAlert, b: DependabotAlert): number {
  const byPkg = a.pkg.localeCompare(b.pkg)
  if (byPkg !== 0) return byPkg
  const byGhsa = a.ghsa.localeCompare(b.ghsa)
  return byGhsa !== 0 ? byGhsa : a.number - b.number
}

/**
 * 从 `pnpm-workspace.yaml` 提取接受登记。pnpm 12 的现行键名是 `audit.ignore`；
 * `auditConfig.ignoreGhsas` 是仍被读取的弃用别名 —— 两个都读，免得对账口径跟着键名漂移。
 */
export function extractIgnoreGhsas(text: string): string[] {
  const doc = parseYaml(text) as unknown
  if (typeof doc !== 'object' || doc === null) return []
  const root = doc as Record<string, unknown>
  const found: string[] = []
  const collect = (value: unknown): void => {
    if (!Array.isArray(value)) return
    for (const item of value) if (typeof item === 'string') found.push(item)
  }
  const auditConfig = root.auditConfig
  if (typeof auditConfig === 'object' && auditConfig !== null) {
    collect((auditConfig as Record<string, unknown>).ignoreGhsas)
  }
  const audit = root.audit
  if (typeof audit === 'object' && audit !== null) {
    collect((audit as Record<string, unknown>).ignore)
  }
  return [...new Set(found)]
}

/** 三桶划分。判定按 (GHSA, pkg) 单元；同一告警跨 importer 出现时仍逐条列出（alert 数是另一口径） */
export function reconcileBuckets(
  alerts: readonly DependabotAlert[],
  ignoreGhsas: readonly string[],
  baseline: readonly AuditBaselineEntry[],
): ReconcileBuckets {
  const ignored = new Set(ignoreGhsas)
  const tracked = new Set(baseline.map((entry) => `${entry.ghsa}\u0000${entry.pkg}`))
  const buckets: ReconcileBuckets = { dismissible: [], watch: [], newDebt: [] }
  for (const alert of alerts) {
    if (ignored.has(alert.ghsa)) buckets.dismissible.push(alert)
    else if (tracked.has(`${alert.ghsa}\u0000${alert.pkg}`)) buckets.watch.push(alert)
    else buckets.newDebt.push(alert)
  }
  buckets.dismissible.sort(compareAlerts)
  buckets.watch.sort(compareAlerts)
  buckets.newDebt.sort(compareAlerts)
  return buckets
}

/** 读 GitHub token：环境变量优先（CI 友好），否则 `git credential fill`（本地 PAT） */
export function readGithubToken(host: string): string {
  const fromEnv = process.env.GITHUB_TOKEN?.trim() ?? process.env.GH_TOKEN?.trim()
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  const result = spawnSync('git', ['credential', 'fill'], {
    input: `protocol=https\nhost=${host}\n\n`,
    encoding: 'utf8',
    windowsHide: true,
  })
  if (result.status !== 0) {
    throw new PreconditionError(
      `git credential fill 没取到 ${host} 的凭据（退出码 ${String(result.status)}）：` +
        '先把 PAT 存进 git credential store（`git credential approve`），或设置 GITHUB_TOKEN。',
    )
  }
  const password = /^password=(.+)$/m.exec(result.stdout)?.[1]?.trim()
  if (password === undefined || password === '') {
    throw new PreconditionError(`git credential fill 对 ${host} 没有返回 password（PAT）`)
  }
  return password
}

interface GithubRepoRef {
  owner: string
  repo: string
  host: string
}

function resolveRepo(): GithubRepoRef {
  const remote = gitRemoteUrl()
  if (remote === null) {
    throw new PreconditionError('读不到 git remote（`git remote get-url origin`）')
  }
  const repo = parseGithubRemote(remote)
  if (repo === null) {
    throw new PreconditionError(`git remote 不是 GitHub 形态：${remote}`)
  }
  return repo
}

/** 拉全部 open alerts（按 Link 头的 rel="next" 翻页；不支持的 `page` 参数一个都不写） */
async function fetchOpenAlerts(repo: GithubRepoRef, token: string): Promise<DependabotAlert[]> {
  const base = apiBase({ ...repo, host: repo.host })
  let url: string | null =
    `${base}/repos/${repo.owner}/${repo.repo}/dependabot/alerts?state=open&per_page=100`
  const alerts: DependabotAlert[] = []
  // 上限只防「Link 头写错导致无限翻页」：本仓当前量级个位数页，50 页足够宽
  for (let page = 0; url !== null; page++) {
    if (page >= 50)
      throw new PreconditionError('Dependabot alerts 翻页超过 50 页，疑似 Link 游标异常')
    const response = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'walnut-security-reconcile',
      },
    })
    if (!response.ok) {
      const body = (await response.text()).slice(0, 500)
      throw new PreconditionError(
        `GET ${url} 返回 ${response.status} ${response.statusText}：${body}`,
      )
    }
    alerts.push(...parseDependabotAlerts(await response.json()))
    url = parseNextLink(response.headers.get('link'))
  }
  return alerts.sort(compareAlerts)
}

function readBaseline(): { entries: AuditBaselineEntry[]; present: boolean } {
  const file = path.join(REPO_ROOT, AUDIT_BASELINE_FILE)
  if (!fs.existsSync(file)) return { entries: [], present: false }
  return { entries: parseBaseline(fs.readFileSync(file, 'utf8')), present: true }
}

function printBucket(title: string, bucket: readonly DependabotAlert[]): void {
  out(`${title}：${bucket.length} 条`)
  for (const alert of bucket) {
    out(`   - #${alert.number}  ${alert.pkg}  ${alert.ghsa}  [${alert.severity}]`)
  }
}

/** `pnpm walnut security:reconcile`（只读；不执行 dismiss） */
export async function main(): Promise<void> {
  const repo = resolveRepo()
  const token = readGithubToken(repo.host)
  const workspaceText = fs.readFileSync(path.join(REPO_ROOT, 'pnpm-workspace.yaml'), 'utf8')
  const ignoreGhsas = extractIgnoreGhsas(workspaceText)
  const { entries: baseline, present } = readBaseline()
  if (!present) {
    out(
      `提示：audit 快照（${AUDIT_BASELINE_FILE}）尚未生成 —— 「应关注」清单为空。` +
        '先跑 `pnpm walnut audit:baseline`，再重新对账。',
    )
  }
  const alerts = await fetchOpenAlerts(repo, token)
  const buckets = reconcileBuckets(alerts, ignoreGhsas, baseline)
  out(
    `Dependabot open alerts：${alerts.length} 条；auditConfig.ignoreGhsas：${ignoreGhsas.length} 条；` +
      `audit 快照：${baseline.length} 条。`,
  )
  printBucket('可 dismiss（命中 auditConfig.ignoreGhsas）', buckets.dismissible)
  printBucket('应关注（在 audit 快照里）', buckets.watch)
  printBucket('新增欠账（两边都不在）', buckets.newDebt)
  out(
    '本工具只做只读对账，不执行 dismiss。dismiss 的 PATCH 方法与理由映射' +
      '（判据③ → not_used；判据①② → tolerable_risk）见文档站 dependency-security 页。',
  )
}

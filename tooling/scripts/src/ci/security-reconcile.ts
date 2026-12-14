/**
 * GitHub Dependabot 告警**三向对账**（G3 升级版，**只读**）：`open` + `auto_dismissed` ↔
 * 根目录 `dependency-exceptions.yaml` 例外登记 ↔ audit 快照，外加 auto-triage 规则内容生成（计划）。
 *
 * ## 它回答的问题
 *
 * pnpm 侧的「例外登记」与 GitHub 侧的告警看板是两本账：登记过的条目在 Dependabot 上仍然开着，
 * 真欠账被淹没；auto-triage 规则上线后又有反向风险 —— 规则压着登记里已经删掉的 GHSA。
 * 本工具把两个状态的告警分四桶，供人工 dismiss / reopen：
 */

import type { AuditBaselineEntry } from './audit-gate.ts'
import type { ExceptionEntry } from './dependency-exceptions.ts'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { PreconditionError } from '../lib/errors.ts'
import { gitRemoteUrl } from '../lib/git.ts'
import { apiBase, parseGithubRemote } from '../lib/github.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'
import { AUDIT_BASELINE_FILE, parseBaseline } from './audit-gate.ts'
import {
  extractExceptionGhsas,
  isoDateAfterDays,
  readDependencyExceptions,
  REVIEW_DUE_SOON_DAYS,
  reviewDueReport,
  todayIsoDate,
} from './dependency-exceptions.ts'

/**
 * 规则内容的落盘位置（仓库根相对）。
 *
 * 放生成器旁边（与 `audit-baseline.json` 同目录）而不是 gitignored 的 `.tmp/`：规则虽然只能在
 * GitHub 网页创建、没有 API / IaC，但这份内容是全仓唯一的复制源，而且
 * `__tests__/triage-rule.test.ts` 会拿它和真源（`dependency-exceptions.yaml` + audit 快照）锁步 ——
 * 丢了它，漂移就只能等季度对账时人肉发现。它是**机器投影**、不是文档，所以不进 `apps/docs/`；
 * 真源仍是根目录 `dependency-exceptions.yaml`，改真源后必须重跑本命令。
 */
export const TRIAGE_RULE_FILE = 'tooling/scripts/src/ci/dependabot-triage-rule.txt'

/** osv-scanner 配置文件名（仓库根；扫描时用 `--config` 显式指向，不依赖目录发现） */
export const OSV_CONFIG_FILE = 'osv-scanner.toml'

/**
 * 已知残余条目的投影有效期：生成日 + 90 天（例外登记条目用所属分组的 `review-by`）。
 *
 * 与季度复核节律对齐：到期后 `[[IgnoredVulns]]` 不再生效，OSV 扫描复红 —— 这是刻意的
 * 「到期复检」，不是漏配。续期必须先把该条按治理页判据重新复核一遍，再重跑生成器。
 */
export const OSV_CONFIG_TTL_DAYS = 90

/** 一条 osv-scanner 忽略项（`[[IgnoredVulns]]`） */
export interface OsvIgnoredEntry {
  id: string
  reason: string
  effectiveUntil: string
}

/**
 * osv-scanner 专属的**数据质量例外**（`[[PackageOverrides]]`，不是接受登记）。
 *
 * 为什么不能进 `IgnoredVulns` / `dependency-exceptions.yaml` 例外登记：
 * - OSV 的 SEMVER 语义里，只有 `introduced`、没有 `fixed` / `last_affected` 的 range 表示
 *   「从该版本起全部受影响」。GitHub advisory 的 `last_known_affected_version_range`（人读字段）
 *   可能与机器 range 不一致 —— 这是 OSV 已知的数据建模 artifact（google/osv.dev#3787）。
 * - 这类条目不是「不可达」（判据①②③ 都不成立），它只对 OSV 扫描器成立。
 */
export interface OsvPackageOverride {
  name: string
  version: string
  ecosystem: 'npm'
  reason: string
}

/**
 * 当前登记的 OSV 专属例外（每条都必须能解释成「数据建模 artifact，不是真实漏洞」）。
 *
 * `vue-i18n@11.4.24` / GHSA-mp7h-j8pr-w35w（CVE-4409）：
 * - advisory 的 `<9.0.0` 段在 OSV 里只有 `introduced: 7.0.0`、**没有 fixed**，
 *   osv-scanner 会把它读成「所有 >=7 的版本都受影响」；
 * - GitHub 源的 `last_known_affected_version_range` 是 `< 9.0.0`，9.x 线已在 **11.4.14**
 *   修复（v12 alpha 在 12.0.0-alpha.5），本仓解析到 11.4.24，实际不在受影响范围；
 * - 作用域限定精确版本：升级后 override 失效、扫描重新评估；到期后同样复评。
 */
export const OSV_PACKAGE_OVERRIDES: readonly OsvPackageOverride[] = [
  {
    name: 'vue-i18n',
    version: '11.4.24',
    ecosystem: 'npm',
    reason:
      'OSV 数据建模 artifact（GHSA-mp7h-j8pr-w35w）：<9.0.0 段只有 introduced、没有 fixed，' +
      'OSV 会把它读成所有 >=7 版本都受影响；GitHub advisory 的 last_known_affected_version_range ' +
      '是 < 9.0.0，且 9.x 线已在 11.4.14 修复，本仓解析到 11.4.24。作用域限定精确版本，' +
      '升级或到期后重新评估；上游修正数据后删除。',
  },
]

/** osv-scanner 配置投影（文本 + 生成信息，便于调用方报数与用例断言） */
export interface OsvConfig {
  /** 生成日（YYYY-MM-DD） */
  generatedOn: string
  /**
   * 全部条目共享同一致效日时为其值（`YYYY-MM-DD`）；混合（例外登记 review-by 与残余
   * 生成日 + 90 天不一致）时为 `null`，各条到期日见 `entries` / `overrides`。
   */
  effectiveUntil: string | null
  entries: OsvIgnoredEntry[]
  overrides: readonly OsvPackageOverride[]
  /** 落盘内容 */
  text: string
}

/**
 * 建议的规则名：带真源指针，人一看就知道规则压的是哪本账。
 */
export const TRIAGE_RULE_NAME = 'dependency exceptions accepted (see dependency-exceptions.yaml)'

/** 一条 Dependabot alert 的对账所需字段（其余字段不读，避免把 API 形状带进判定面） */
export interface DependabotAlert {
  /** alert 编号（PATCH /dependabot/alerts/{number} 用的就是它） */
  number: number
  ghsa: string
  pkg: string
  severity: string
  /** GitHub advisory 自带的 EPSS 利用概率（0-1）；字段缺失 / 非数值 / 越界均为 null */
  epss: number | null
}

export interface ReconcileBuckets {
  /** `open` 且命中例外登记：可 dismiss */
  dismissible: DependabotAlert[]
  /** `open` 且命中 audit 快照：真实可达但暂未修，保持 open */
  watch: DependabotAlert[]
  /** `open` 且两边都不在：新增欠账 */
  newDebt: DependabotAlert[]
  /** `auto_dismissed` 且已不在例外登记：规则漂移，建议 reopen */
  drift: DependabotAlert[]
  /** `auto_dismissed` 且仍命中例外登记：规则投影正确（不是问题） */
  suppressed: DependabotAlert[]
}

/** 两向集合差（GHSA 粒度：登记簿只登记 GHSA，规则也按 GHSA 聚合） */
export interface ReconcileInvariant {
  /** 看板（open ∪ auto_dismissed）有、登记（例外登记 ∪ 快照）没有 ⇒ 新增欠账 + 规则漂移 */
  boardOnly: string[]
  /** 登记有、看板没有 ⇒ 可能已修复（清理候选），不是违规 */
  registryOnly: string[]
}

/** auto-triage 规则内容（规则本身只能网页建，这里只生成可粘贴的文本） */
export interface TriageRule {
  ruleName: string
  /** 写进规则清单的 GHSA（升序去重；快照内真实欠账已排除） */
  ghsas: string[]
  /** 被排除的快照条目（真实欠账，必须保持 open） */
  excluded: AuditBaselineEntry[]
  /** 落盘内容 */
  text: string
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
        epss: parseEpss(advisory.epss),
      }
    })
    .sort(compareAlerts)
}

/** `security_advisory.epss.percentage`（0-1）→ number；缺失 / 非数字 / 越界一律退 null（不抛） */
function parseEpss(raw: unknown): number | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const percentage = (raw as Record<string, unknown>).percentage
  if (typeof percentage !== 'number' || !Number.isFinite(percentage)) return null
  if (percentage < 0 || percentage > 1) return null
  return percentage
}

/** EPSS 展示文本：有值显示百分比（两位小数），null 显示破折号 */
export function formatEpss(epss: number | null): string {
  return epss === null ? 'EPSS —' : `EPSS ${(epss * 100).toFixed(2)}%`
}

function compareAlerts(a: DependabotAlert, b: DependabotAlert): number {
  const byPkg = a.pkg.localeCompare(b.pkg)
  if (byPkg !== 0) return byPkg
  const byGhsa = a.ghsa.localeCompare(b.ghsa)
  return byGhsa !== 0 ? byGhsa : a.number - b.number
}

/** TOML 基本字符串转义（reason 全是单行；只处理会破坏语法的 `\` / `"` / 换行） */
export function tomlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n')}"`
}

/**
 * 从真源生成 osv-scanner 配置（纯函数）：例外条目 `effectiveUntil` 取分组 `review-by`，
 * 已知残余取生成日 + 90 天；按 GHSA 去重、升序输出。
 */
export function buildOsvConfig(
  exceptionEntries: readonly ExceptionEntry[],
  baseline: readonly AuditBaselineEntry[],
  generatedOn: string,
): OsvConfig {
  const ttlUntil = isoDateAfterDays(generatedOn, OSV_CONFIG_TTL_DAYS)
  const byId = new Map<string, OsvIgnoredEntry>()
  for (const entry of exceptionEntries) {
    if (byId.has(entry.ghsa)) continue
    byId.set(entry.ghsa, {
      id: entry.ghsa,
      reason:
        `已按 dependency-exceptions.yaml 登记接受（${entry.criteria.join(' / ')}；${entry.groupTitle}）。` +
        `到期后扫描复红，触发季度复核；续期前先复核该条仍成立。`,
      effectiveUntil: entry.reviewBy,
    })
  }
  const baselinePkgs = new Map<string, string[]>()
  for (const entry of baseline) {
    const pkgs = baselinePkgs.get(entry.ghsa) ?? []
    if (!pkgs.includes(entry.pkg)) pkgs.push(entry.pkg)
    baselinePkgs.set(entry.ghsa, pkgs)
  }
  for (const [id, pkgs] of baselinePkgs) {
    byId.set(id, {
      id,
      reason:
        `已知残余，见 pnpm-workspace.yaml 文件尾「残余」注释与 ${AUDIT_BASELINE_FILE}` +
        `（${pkgs.sort().join(' / ')}）。真实可达、上游无补丁，不属于接受登记；` +
        `到期后扫描复红，触发季度复核。`,
      effectiveUntil: ttlUntil,
    })
  }
  const entries = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id))
  const exceptionCount = new Set(exceptionEntries.map((entry) => entry.ghsa)).size
  const baselineCount = baselinePkgs.size
  const distinctUntil = new Set([
    ...entries.map((entry) => entry.effectiveUntil),
    ttlUntil, // PackageOverrides 共用生成日 + 90 天
  ])
  const effectiveUntil = distinctUntil.size === 1 ? ([...distinctUntil][0] ?? null) : null
  const text = [
    '# osv-scanner 配置（第二审计源的投影，不是真源）',
    '# 由 `pnpm walnut security:reconcile --emit-osv-config` 机械生成：',
    `#   - dependency-exceptions.yaml（${exceptionCount} 条例外登记）`,
    ...(baselineCount > 0 ? [`#   - ${AUDIT_BASELINE_FILE}（${baselineCount} 条已知残余）`] : []),
    `# 合计 ${entries.length} 条 [[IgnoredVulns]]；生成日 ${generatedOn}，${
      effectiveUntil !== null
        ? `effectiveUntil ${effectiveUntil}。`
        : `effectiveUntil 逐条标注（例外登记取 review-by，已知残余取生成日 + ${OSV_CONFIG_TTL_DAYS} 天）。`
    }`,
    ...(OSV_PACKAGE_OVERRIDES.length > 0
      ? [
          `# 另 ${OSV_PACKAGE_OVERRIDES.length} 条 [[PackageOverrides]]：OSV 数据质量例外，` +
            '不是接受登记，作用域精确到包版本。',
        ]
      : []),
    '# 到期后扫描复红，触发季度复核；续期须先复核该条仍成立，再重跑生成器。',
    '# 不要手改本文件：改真源（dependency-exceptions.yaml / 快照）后重跑生成器。',
    '#',
    `# 扫描：osv-scanner scan source -L pnpm-lock.yaml --config ${OSV_CONFIG_FILE}`,
    '',
    ...entries.flatMap((entry) => [
      '[[IgnoredVulns]]',
      `id = ${tomlString(entry.id)}`,
      `reason = ${tomlString(entry.reason)}`,
      `effectiveUntil = ${entry.effectiveUntil}`,
      '',
    ]),
    ...OSV_PACKAGE_OVERRIDES.flatMap((override) => [
      '[[PackageOverrides]]',
      `name = ${tomlString(override.name)}`,
      `version = ${tomlString(override.version)}`,
      `ecosystem = ${tomlString(override.ecosystem)}`,
      'vulnerability.ignore = true',
      `effectiveUntil = ${ttlUntil}`,
      `reason = ${tomlString(override.reason)}`,
      '',
    ]),
  ].join('\n')
  return { generatedOn, effectiveUntil, entries, overrides: OSV_PACKAGE_OVERRIDES, text }
}

/**
 * 四桶划分（外加 suppressed 计数桶）。判定按 (GHSA, pkg) 单元；同一告警跨 importer 出现时
 * 仍逐条列出（alert 数是另一口径）。
 *
 * - `open` 的告警按「ignore 优先于快照」进可 dismiss / 应关注 / 新增欠账；
 */
export function reconcileBuckets(
  open: readonly DependabotAlert[],
  exceptionGhsas: readonly string[],
  baseline: readonly AuditBaselineEntry[],
  autoDismissed: readonly DependabotAlert[] = [],
): ReconcileBuckets {
  const ignored = new Set(exceptionGhsas)
  const tracked = new Set(baseline.map((entry) => `${entry.ghsa}\u0000${entry.pkg}`))
  const buckets: ReconcileBuckets = {
    dismissible: [],
    watch: [],
    newDebt: [],
    drift: [],
    suppressed: [],
  }
  for (const alert of open) {
    if (ignored.has(alert.ghsa)) buckets.dismissible.push(alert)
    else if (tracked.has(`${alert.ghsa}\u0000${alert.pkg}`)) buckets.watch.push(alert)
    else buckets.newDebt.push(alert)
  }
  for (const alert of autoDismissed) {
    if (ignored.has(alert.ghsa)) buckets.suppressed.push(alert)
    else buckets.drift.push(alert)
  }
  buckets.dismissible.sort(compareAlerts)
  buckets.watch.sort(compareAlerts)
  buckets.newDebt.sort(compareAlerts)
  buckets.drift.sort(compareAlerts)
  buckets.suppressed.sort(compareAlerts)
  return buckets
}

/**
 * 对账不变量（GHSA 粒度）：
 *
 * ```
 * board    = open ∪ auto_dismissed ∪ 快照
 */
export function reconcileInvariant(
  open: readonly DependabotAlert[],
  autoDismissed: readonly DependabotAlert[],
  exceptionGhsas: readonly string[],
  baseline: readonly AuditBaselineEntry[],
): ReconcileInvariant {
  const board = new Set<string>()
  for (const alert of open) board.add(alert.ghsa)
  for (const alert of autoDismissed) board.add(alert.ghsa)
  for (const entry of baseline) board.add(entry.ghsa)
  const registry = new Set<string>(exceptionGhsas)
  for (const entry of baseline) registry.add(entry.ghsa)
  return {
    boardOnly: [...board].filter((ghsa) => !registry.has(ghsa)).sort(),
    registryOnly: [...registry].filter((ghsa) => !board.has(ghsa)).sort(),
  }
}

/**
 * 生成 auto-triage 规则内容。**快照内的真实欠账按 GHSA 排除，绝不进清单** —— 规则压住它
 * 就等于把真实可达的欠账藏起来，这正是治理页明令禁止的（历史案例：hbs / GHSA-7f5c， 已清零）。
 *
 * 去重 + 升序：规则内容是给人复制、给 diff 审的，顺序必须稳定（同一登记簿永远生成同一份文本）。
 */
export function buildTriageRule(
  exceptionGhsas: readonly string[],
  baseline: readonly AuditBaselineEntry[],
): TriageRule {
  const seenExcluded = new Set<string>()
  const excluded = baseline
    .filter((entry) => {
      if (seenExcluded.has(entry.ghsa)) return false
      seenExcluded.add(entry.ghsa)
      return true
    })
    .sort((a, b) => a.ghsa.localeCompare(b.ghsa))
  const excludedGhsas = new Set(excluded.map((entry) => entry.ghsa))
  const ghsas = [...new Set(exceptionGhsas)]
    .filter((ghsa) => !excludedGhsas.has(ghsa))
    .sort((a, b) => a.localeCompare(b))
  const lines = [
    '# GitHub Dependabot auto-triage 规则内容（计划 D2）',
    '# 由 `pnpm walnut security:reconcile --emit-triage-rule` 从根目录',
    '# `dependency-exceptions.yaml`（唯一真源）生成。',
    '# 规则**没有 API / IaC**，只能在网页创建：',
    '# repo Settings → Code security → Dependabot alert rules → New rule。',
    '#',
    `# 规则名：${TRIAGE_RULE_NAME}`,
    '# 动作：Dismiss alerts → indefinitely',
    '# 理由：dependency exceptions（判据 ①②③，口径见文档站 dependency-security 页）',
    '# 粘贴：下面每行一个 `ghsa_id:`，重复键 = OR 语义；整段填进规则的 GHSA ID 清单。',
    '# 维护：编辑规则不重评 —— 登记增减后要删掉重建，再跑 security:reconcile 核对漂移桶。',
    '#',
    ...(excluded.length > 0
      ? [
          '# 排除（快照内真实欠账，必须保持 open，绝不进本规则）：',
          ...excluded.map((entry) => `#   - ${entry.pkg} / ${entry.ghsa}`),
          '#',
        ]
      : []),
    `# 清单（${ghsas.length} 条，来源 dependency-exceptions.yaml）：`,
    ...ghsas.map((ghsa) => `ghsa_id: ${ghsa}`),
    '',
  ]
  return {
    ruleName: TRIAGE_RULE_NAME,
    ghsas,
    excluded,
    text: lines.join('\n'),
  }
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

/** 告警状态：`open` 是待处置面，`auto_dismissed` 是规则投影面（手动 dismiss 的两者都不是） */
export type AlertState = 'open' | 'auto_dismissed'

/** 拉某个状态的全部 alerts（按 Link 头的 rel="next" 翻页；不支持的 `page` 参数一个都不写） */
async function fetchAlerts(
  repo: GithubRepoRef,
  token: string,
  state: AlertState,
): Promise<DependabotAlert[]> {
  const base = apiBase({ ...repo, host: repo.host })
  let url: string | null =
    `${base}/repos/${repo.owner}/${repo.repo}/dependabot/alerts?state=${state}&per_page=100`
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
    out(
      `   - #${alert.number}  ${alert.pkg}  ${alert.ghsa}  [${alert.severity}]  ${formatEpss(alert.epss)}`,
    )
  }
}

export interface ReconcileFlags {
  /** `--emit-triage-rule`：只生成规则内容（离线，不拉 GitHub），写到 {@link TRIAGE_RULE_FILE} */
  emitTriageRule: boolean
  /** `--emit-osv-config`：从登记簿 + 快照生成根目录 `osv-scanner.toml`（离线） */
  emitOsvConfig: boolean
}

/** 解析本命令的旗标；未知参数报错（避免拼错后被静默忽略） */
export function parseReconcileFlags(argv: readonly string[]): ReconcileFlags {
  let emitTriageRule = false
  let emitOsvConfig = false
  for (const arg of argv) {
    if (arg === '--emit-triage-rule') {
      emitTriageRule = true
      continue
    }
    if (arg === '--emit-osv-config') {
      emitOsvConfig = true
      continue
    }
    throw new PreconditionError(
      `security:reconcile 不认识的参数「${arg}」；` +
        '用法：pnpm walnut security:reconcile [--emit-triage-rule] [--emit-osv-config]',
    )
  }
  return { emitTriageRule, emitOsvConfig }
}

/** 读本地例外登记与快照（两个命令形态都要用；不涉及网络与凭据） */
function readRegistries(): {
  exceptionEntries: ExceptionEntry[]
  exceptionGhsas: string[]
  baseline: AuditBaselineEntry[]
  present: boolean
} {
  const { entries, present } = readBaseline()
  const exceptionEntries = readDependencyExceptions()
  return {
    exceptionEntries,
    exceptionGhsas: extractExceptionGhsas(exceptionEntries),
    baseline: entries,
    present,
  }
}

/** 生成并写入规则内容；路径打印出来供复制（tracked 文件，漂移由 triage-rule.test.ts 拦） */
function emitTriageRuleText(
  exceptionGhsas: readonly string[],
  baseline: readonly AuditBaselineEntry[],
): void {
  const rule = buildTriageRule(exceptionGhsas, baseline)
  const file = path.join(REPO_ROOT, TRIAGE_RULE_FILE)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, rule.text, 'utf8')
  const lineCount = rule.text.trimEnd().split('\n').length
  out(`auto-triage 规则内容已写入 ${TRIAGE_RULE_FILE}（${lineCount} 行）：${file}`)
  out(`   规则名：${rule.ruleName}`)
  out(
    `   ghsa_id 清单：${rule.ghsas.length} 条` +
      `（dependency-exceptions.yaml 例外登记 ${exceptionGhsas.length} 条，` +
      `排除快照内真实欠账 ${rule.excluded.length} 条）`,
  )
  if (rule.excluded.length > 0) {
    const excluded = rule.excluded.map((entry) => `${entry.pkg} / ${entry.ghsa}`).join('、')
    out(`   已排除快照内真实欠账（必须保持 open）：${excluded}`)
  }
  out(
    '规则只能在网页创建：repo Settings → Code security → Dependabot alert rules → New rule；' +
      '把文件里的 `ghsa_id:` 行整段粘进 GHSA ID 清单，动作选 Dismiss alerts → indefinitely。',
  )
}

/** 生成并写入 osv-scanner 配置；生成日固定为今天（UTC），例外取 review-by、残余取 +90 天 */
function emitOsvConfigText(
  exceptionEntries: readonly ExceptionEntry[],
  baseline: readonly AuditBaselineEntry[],
  generatedOn: string = todayIsoDate(),
): void {
  const config = buildOsvConfig(exceptionEntries, baseline, generatedOn)
  const file = path.join(REPO_ROOT, OSV_CONFIG_FILE)
  fs.writeFileSync(file, config.text, 'utf8')
  const exceptionCount = new Set(exceptionEntries.map((entry) => entry.ghsa)).size
  const baselineCount = new Set(baseline.map((entry) => entry.ghsa)).size
  out(
    `osv-scanner 配置已写入 ${OSV_CONFIG_FILE}（${config.entries.length} 条 [[IgnoredVulns]]）：${file}`,
  )
  out(
    `   来源：dependency-exceptions.yaml 例外登记 ${exceptionCount} 条 + 已知残余 ${baselineCount} 条；` +
      `另有 ${config.overrides.length} 条 OSV 数据质量例外（[[PackageOverrides]]，不是接受登记）；` +
      `生成日 ${config.generatedOn}，effectiveUntil ${config.effectiveUntil ?? '逐条标注（见条目）'}。`,
  )
  out(
    '到期后 OSV 扫描会重新报红，届时按文档站 dependency-security 页的季度复核流程处理，' +
      '再重跑本命令续期；它不是 audit:check 的替代品。',
  )
}

/** `pnpm walnut security:reconcile [--emit-triage-rule] [--emit-osv-config]`（只读；不执行 dismiss） */
export async function main(argv: readonly string[] = []): Promise<void> {
  const flags = parseReconcileFlags(argv)
  const { exceptionEntries, exceptionGhsas, baseline, present } = readRegistries()
  if (!present) {
    out(
      `提示：audit 快照（${AUDIT_BASELINE_FILE}）尚未生成 —— 「应关注」清单为空。` +
        '先跑 `pnpm walnut audit:baseline`，再重新对账。',
    )
  }
  if (flags.emitTriageRule) emitTriageRuleText(exceptionGhsas, baseline)
  if (flags.emitOsvConfig) emitOsvConfigText(exceptionEntries, baseline)
  if (flags.emitTriageRule || flags.emitOsvConfig) return
  const repo = resolveRepo()
  const token = readGithubToken(repo.host)
  const [open, autoDismissed] = await Promise.all([
    fetchAlerts(repo, token, 'open'),
    fetchAlerts(repo, token, 'auto_dismissed'),
  ])
  const buckets = reconcileBuckets(open, exceptionGhsas, baseline, autoDismissed)
  out(
    `Dependabot open alerts：${open.length} 条；auto_dismissed：${autoDismissed.length} 条；` +
      `dependency-exceptions.yaml 例外登记：${exceptionGhsas.length} 条；audit 快照：${baseline.length} 条。`,
  )
  printBucket('可 dismiss（open 且命中 dependency-exceptions.yaml 例外登记）', buckets.dismissible)
  printBucket('应关注（open 且在 audit 快照里）', buckets.watch)
  printBucket('新增欠账（open 且两边都不在）', buckets.newDebt)
  printBucket(
    '规则漂移（auto_dismissed 但已不在 dependency-exceptions.yaml 例外登记）',
    buckets.drift,
  )
  out(`已由规则正确压住（auto_dismissed 且仍命中例外登记）：${buckets.suppressed.length} 条`)
  if (buckets.drift.length > 0) {
    out(
      '漂移处置：先删掉 GitHub 侧规则并重建（清单里去掉这些 GHSA），再在告警上 Reopen ——' +
        '否则规则会继续压住已撤销的登记。',
    )
  }

  const invariant = reconcileInvariant(open, autoDismissed, exceptionGhsas, baseline)
  if (invariant.boardOnly.length === 0) {
    line(
      'ok',
      '对账不变量：看板（open ∪ auto_dismissed ∪ 快照）⊆ 账面' +
        '（dependency-exceptions.yaml 例外登记 ∪ 快照），集合差为空。',
    )
  } else {
    lineErr(
      'warning',
      `对账不变量：看板有 ${invariant.boardOnly.length} 条不在账面（新增欠账 / 规则漂移）：`,
    )
    for (const ghsa of invariant.boardOnly) err(`   - ${ghsa}`)
  }
  if (invariant.registryOnly.length > 0) {
    out(
      `账面多出（已登记但看板无告警，可能已修复 → 清理候选）：${invariant.registryOnly.length} 条`,
    )
    for (const ghsa of invariant.registryOnly) out(`   - ${ghsa}`)
  }

  const meta = reviewDueReport(exceptionEntries, todayIsoDate())
  out(
    `例外登记元数据（owner / review-by）：已到期 ${meta.overdue.length} 条；` +
      `${REVIEW_DUE_SOON_DAYS} 天内到期 ${meta.dueSoon.length} 条。`,
  )
  if (meta.overdue.length > 0) {
    lineErr('warning', `例外登记 review-by 已到期：${meta.overdue.length} 条（按判据复核并续期）`)
    for (const entry of meta.overdue) {
      err(`   - ${entry.ghsa}（review-by ${entry.reviewBy}）`)
    }
  }
  if (meta.dueSoon.length > 0) {
    out(`例外登记即将到期（${REVIEW_DUE_SOON_DAYS} 天内，安排复核）：${meta.dueSoon.length} 条`)
    for (const entry of meta.dueSoon) {
      out(`   - ${entry.ghsa}（review-by ${entry.reviewBy}）`)
    }
  }
  out(
    '本工具只做只读对账，不执行 dismiss。dismiss 的 PATCH 方法与理由映射' +
      '（判据③ → not_used；判据①② → tolerable_risk）见文档站 dependency-security 页。',
  )
}

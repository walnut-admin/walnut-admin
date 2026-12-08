/**
 * GitHub Dependabot 告警**三向对账**（G3 升级版，**只读**）：`open` + `auto_dismissed` ↔
 * `auditConfig.ignoreGhsas` ↔ audit 快照，外加 auto-triage 规则内容生成（计划 D2）。
 *
 * ## 它回答的问题
 *
 * pnpm 侧的「接受登记」与 GitHub 侧的告警看板是两本账：登记过的条目在 Dependabot 上仍然开着，
 * 真欠账被淹没；auto-triage 规则上线后又有反向风险 —— 规则压着登记簿里已经删掉的 GHSA。
 * 本工具把两个状态的告警分四桶，供人工 dismiss / reopen：
 *
 * - **可 dismiss**：`open` 且 GHSA 命中 `auditConfig.ignoreGhsas`（已按判据①②③登记接受）；
 * - **应关注**：`open` 且命中 audit 快照（真实可达但暂未修，快照里有 reason 指针）；
 * - **新增欠账**：`open` 且两边都不在 —— 需要按治理页三档处置；
 * - **规则漂移**：`auto_dismissed` 但 GHSA 已不在 `auditConfig.ignoreGhsas` —— 规则活过了
 *   登记簿（登记删了、GitHub 侧还压着），需要 reopen 并把规则删掉重建。
 *
 * 另给出两向不变量：`open ∪ auto_dismissed ∪ 快照` 与 `auditConfig ∪ 快照` 的集合差。看板多出的
 * （= 新增欠账 + 规则漂移）非空即列出；账面多出的（登记了但看板无告警，可能已修复）只作清理候选。
 *
 * ## auto-triage 规则内容
 *
 * `--emit-triage-rule` 从 `auditConfig.ignoreGhsas` 生成可粘贴进 GitHub 网页的规则内容
 * （重复的 `ghsa_id:` 键 = OR 语义），写到 gitignored 的 `.tmp/dependabot-triage-rule.txt`。
 * 规则**没有 API / IaC**，只能在 repo Settings → Code security → Dependabot alert rules 网页创建；
 * 本工具只负责生成与漂移检测（漂移桶就是信号）。**快照里的真实欠账（hbs）绝不进规则清单** ——
 * 它必须保持 `open`。
 *
 * ## 它**不**做什么
 *
 * 不执行 dismiss。PATCH `/dependabot/alerts/{number}` 是不可逆错觉的开始（dismiss ≠ 修复），
 * 处置动作要人看着清单做、理由写在告警上（`not_used` / `tolerable_risk` + auditConfig 指针）。
 *
 * ## API 要点（2026-12-04 实测）
 *
 * - `GET /repos/{owner}/{repo}/dependabot/alerts?state=open&per_page=100`；`state=auto_dismissed`
 *   是同一个端点换参数；
 * - 该端点**不支持 `page` 参数**（400），必须读响应 `Link` 头的 `rel="next"` 游标翻页；
 * - 认证：本地 `git credential fill` 的 PAT（alerts 端点要求 `security_events` / repo admin）；
 *   环境里已有 `GITHUB_TOKEN` / `GH_TOKEN` 时优先用环境变量。
 *
 * 纯函数（Link 解析 / 响应解析 / 四桶划分 / 不变量 / 规则文本）与 IO 分开；IO 只做只读 GET
 * 与 `--emit-triage-rule` 的一次本地文件写入。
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
import { err, line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'
import { AUDIT_BASELINE_FILE, parseBaseline } from './audit-gate.ts'

/** 规则内容的落盘位置（仓库根相对；`.tmp/` 已 gitignore，只作复制源，不是真源） */
export const TRIAGE_RULE_FILE = '.tmp/dependabot-triage-rule.txt'

/** 建议的规则名：带审计指针，人一看就知道规则压的是哪本账 */
export const TRIAGE_RULE_NAME = 'auditConfig accepted (see pnpm-workspace.yaml#auditConfig)'

/** 一条 Dependabot alert 的对账所需字段（其余字段不读，避免把 API 形状带进判定面） */
export interface DependabotAlert {
  /** alert 编号（PATCH /dependabot/alerts/{number} 用的就是它） */
  number: number
  ghsa: string
  pkg: string
  severity: string
}

export interface ReconcileBuckets {
  /** `open` 且命中 auditConfig.ignoreGhsas：可 dismiss */
  dismissible: DependabotAlert[]
  /** `open` 且命中 audit 快照：真实可达但暂未修，保持 open */
  watch: DependabotAlert[]
  /** `open` 且两边都不在：新增欠账 */
  newDebt: DependabotAlert[]
  /** `auto_dismissed` 且已不在 auditConfig.ignoreGhsas：规则漂移，建议 reopen */
  drift: DependabotAlert[]
  /** `auto_dismissed` 且仍命中 auditConfig.ignoreGhsas：规则投影正确（不是问题） */
  suppressed: DependabotAlert[]
}

/** 两向集合差（GHSA 粒度：auditConfig 只登记 GHSA，规则也按 GHSA 聚合） */
export interface ReconcileInvariant {
  /** 看板（open ∪ auto_dismissed）有、登记（auditConfig ∪ 快照）没有 ⇒ 新增欠账 + 规则漂移 */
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

/**
 * 四桶划分（外加 suppressed 计数桶）。判定按 (GHSA, pkg) 单元；同一告警跨 importer 出现时
 * 仍逐条列出（alert 数是另一口径）。
 *
 * - `open` 的告警按「ignore 优先于快照」进可 dismiss / 应关注 / 新增欠账；
 * - `auto_dismissed` 的告警按「登记簿还在不在」进 suppressed / 规则漂移。
 *
 * `autoDismissed` 做成可选参数（缺省空集）是为了让只关心 open 的调用方与既有用例少传一个空数组。
 */
export function reconcileBuckets(
  open: readonly DependabotAlert[],
  ignoreGhsas: readonly string[],
  baseline: readonly AuditBaselineEntry[],
  autoDismissed: readonly DependabotAlert[] = [],
): ReconcileBuckets {
  const ignored = new Set(ignoreGhsas)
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
 * registry = auditConfig ∪ 快照
 * board − registry 应为空；非空 = 新增欠账 / 规则漂移（需要处理）。
 * ```
 *
 * 「快照」在两侧都出现、恒等抵消 —— 把它写进两侧是为了让定义与计划文档的措辞逐字对应
 * （快照条目 hbs 属于「真实欠账也必须留在看板」的那一类）。反向差 `registry − board`
 * 只作清理候选：登记过的 GHSA 看板已无告警（多半是修掉了），不是违规。
 */
export function reconcileInvariant(
  open: readonly DependabotAlert[],
  autoDismissed: readonly DependabotAlert[],
  ignoreGhsas: readonly string[],
  baseline: readonly AuditBaselineEntry[],
): ReconcileInvariant {
  const board = new Set<string>()
  for (const alert of open) board.add(alert.ghsa)
  for (const alert of autoDismissed) board.add(alert.ghsa)
  for (const entry of baseline) board.add(entry.ghsa)
  const registry = new Set<string>(ignoreGhsas)
  for (const entry of baseline) registry.add(entry.ghsa)
  return {
    boardOnly: [...board].filter((ghsa) => !registry.has(ghsa)).sort(),
    registryOnly: [...registry].filter((ghsa) => !board.has(ghsa)).sort(),
  }
}

/**
 * 生成 auto-triage 规则内容。**快照内的真实欠账（hbs）按 GHSA 排除，绝不进清单** —— 规则压住它
 * 就等于把真实可达的欠账藏起来，这正是治理页明令禁止的。
 *
 * 去重 + 升序：规则内容是给人复制、给 diff 审的，顺序必须稳定（同一登记簿永远生成同一份文本）。
 */
export function buildTriageRule(
  ignoreGhsas: readonly string[],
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
  const ghsas = [...new Set(ignoreGhsas)]
    .filter((ghsa) => !excludedGhsas.has(ghsa))
    .sort((a, b) => a.localeCompare(b))
  const lines = [
    '# GitHub Dependabot auto-triage 规则内容（计划 D2）',
    '# 由 `pnpm walnut security:reconcile --emit-triage-rule` 从 pnpm-workspace.yaml 的',
    '# auditConfig.ignoreGhsas 生成。规则**没有 API / IaC**，只能在网页创建：',
    '# repo Settings → Code security → Dependabot alert rules → New rule。',
    '#',
    `# 规则名：${TRIAGE_RULE_NAME}`,
    '# 动作：Dismiss alerts → indefinitely',
    '# 理由：auditConfig accepted（判据①②③，口径见文档站 dependency-security 页）',
    '# 粘贴：下面每行一个 `ghsa_id:`，重复键 = OR 语义；整段填进规则的 GHSA ID 清单。',
    '# 维护：编辑规则不重评 —— 登记簿增减后要删掉重建，再跑 security:reconcile 核对漂移桶。',
    '#',
    ...(excluded.length > 0
      ? [
          '# 排除（快照内真实欠账，必须保持 open，绝不进本规则）：',
          ...excluded.map((entry) => `#   - ${entry.pkg} / ${entry.ghsa}`),
          '#',
        ]
      : []),
    `# 清单（${ghsas.length} 条，来源 pnpm-workspace.yaml#auditConfig.ignoreGhsas）：`,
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
    out(`   - #${alert.number}  ${alert.pkg}  ${alert.ghsa}  [${alert.severity}]`)
  }
}

export interface ReconcileFlags {
  /** `--emit-triage-rule`：只生成规则内容（离线，不拉 GitHub），写到 {@link TRIAGE_RULE_FILE} */
  emitTriageRule: boolean
}

/** 解析本命令的旗标；未知参数报错（避免拼错后被静默忽略） */
export function parseReconcileFlags(argv: readonly string[]): ReconcileFlags {
  let emitTriageRule = false
  for (const arg of argv) {
    if (arg === '--emit-triage-rule') {
      emitTriageRule = true
      continue
    }
    throw new PreconditionError(
      `security:reconcile 不认识的参数「${arg}」；` +
        '用法：pnpm walnut security:reconcile [--emit-triage-rule]',
    )
  }
  return { emitTriageRule }
}

/** 读本地登记簿与快照（两个命令形态都要用；不涉及网络与凭据） */
function readRegistries(): {
  ignoreGhsas: string[]
  baseline: AuditBaselineEntry[]
  present: boolean
} {
  const workspaceText = fs.readFileSync(path.join(REPO_ROOT, 'pnpm-workspace.yaml'), 'utf8')
  const { entries, present } = readBaseline()
  return { ignoreGhsas: extractIgnoreGhsas(workspaceText), baseline: entries, present }
}

/** 生成并写入规则内容；路径打印出来供复制（`.tmp/` 是 gitignored 的临时产物） */
function emitTriageRuleText(
  ignoreGhsas: readonly string[],
  baseline: readonly AuditBaselineEntry[],
): void {
  const rule = buildTriageRule(ignoreGhsas, baseline)
  const file = path.join(REPO_ROOT, TRIAGE_RULE_FILE)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, rule.text, 'utf8')
  const lineCount = rule.text.trimEnd().split('\n').length
  out(`auto-triage 规则内容已写入 ${TRIAGE_RULE_FILE}（${lineCount} 行）：${file}`)
  out(`   规则名：${rule.ruleName}`)
  out(
    `   ghsa_id 清单：${rule.ghsas.length} 条` +
      `（auditConfig.ignoreGhsas ${ignoreGhsas.length} 条，排除快照内真实欠账 ${rule.excluded.length} 条）`,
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

/** `pnpm walnut security:reconcile [--emit-triage-rule]`（只读；不执行 dismiss） */
export async function main(argv: readonly string[] = []): Promise<void> {
  const flags = parseReconcileFlags(argv)
  const { ignoreGhsas, baseline, present } = readRegistries()
  if (!present) {
    out(
      `提示：audit 快照（${AUDIT_BASELINE_FILE}）尚未生成 —— 「应关注」清单为空。` +
        '先跑 `pnpm walnut audit:baseline`，再重新对账。',
    )
  }
  if (flags.emitTriageRule) {
    emitTriageRuleText(ignoreGhsas, baseline)
    return
  }
  const repo = resolveRepo()
  const token = readGithubToken(repo.host)
  const [open, autoDismissed] = await Promise.all([
    fetchAlerts(repo, token, 'open'),
    fetchAlerts(repo, token, 'auto_dismissed'),
  ])
  const buckets = reconcileBuckets(open, ignoreGhsas, baseline, autoDismissed)
  out(
    `Dependabot open alerts：${open.length} 条；auto_dismissed：${autoDismissed.length} 条；` +
      `auditConfig.ignoreGhsas：${ignoreGhsas.length} 条；audit 快照：${baseline.length} 条。`,
  )
  printBucket('可 dismiss（open 且命中 auditConfig.ignoreGhsas）', buckets.dismissible)
  printBucket('应关注（open 且在 audit 快照里）', buckets.watch)
  printBucket('新增欠账（open 且两边都不在）', buckets.newDebt)
  printBucket('规则漂移（auto_dismissed 但已不在 auditConfig）', buckets.drift)
  out(`已由规则正确压住（auto_dismissed 且仍命中 auditConfig）：${buckets.suppressed.length} 条`)
  if (buckets.drift.length > 0) {
    out(
      '漂移处置：先删掉 GitHub 侧规则并重建（清单里去掉这些 GHSA），再在告警上 Reopen ——' +
        '否则规则会继续压住已撤销的登记。',
    )
  }

  const invariant = reconcileInvariant(open, autoDismissed, ignoreGhsas, baseline)
  if (invariant.boardOnly.length === 0) {
    line(
      'ok',
      '对账不变量：看板（open ∪ auto_dismissed ∪ 快照）⊆ 账面（auditConfig ∪ 快照），集合差为空。',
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
  out(
    '本工具只做只读对账，不执行 dismiss。dismiss 的 PATCH 方法与理由映射' +
      '（判据③ → not_used；判据①② → tolerable_risk）见文档站 dependency-security 页。',
  )
}

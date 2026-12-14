/**
 * 依赖审计快照门禁（G1）：`pnpm audit --json` 的 (GHSA, pkg) 集合与快照做**子集比较**。
 *
 * `pnpm audit` 全量输出（pnpm-workspace.yaml 已无 ignore 块）；`dependency-exceptions.yaml`
 * 覆盖的 GHSA 先由 {@link filterExceptedHits} 扣除，只把待处理命中与快照比较。
 * 为什么用快照而不是阈值：清账前存量会把每次 push 怼红、闸很快会被整段豁免；快照让
 * 「只减不增」从第一天可执行，新增 (GHSA, pkg) 才红，清掉一条就删一条。
 */

import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline/promises'
import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { getPnpmBin } from '../lib/pnpm-launcher.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'
import { extractExceptionGhsas, readDependencyExceptions } from './dependency-exceptions.ts'

/** 快照文件的仓库相对路径（与 `tooling/scripts/src/ci/` 同目录，随包一起 review） */
export const AUDIT_BASELINE_FILE = 'tooling/scripts/src/ci/audit-baseline.json'

/** 一条 audit 命中（同一 advisory 的多个解析副本已按 (GHSA, pkg) 合并） */
export interface AuditHit {
  ghsa: string
  pkg: string
  severity: string
  title: string
  /** 锁文件里的依赖路径（`a>b>c`），用于红了之后直接看链路 */
  paths: string[]
}

/** 快照条目：reason 必须是指针（dependency-exceptions.yaml 例外登记 / 残余注释 / 处置决定） */
export interface AuditBaselineEntry {
  ghsa: string
  pkg: string
  reason: string
}

export interface FilteredAuditHits {
  /** 命中且被 `dependency-exceptions.yaml` 例外登记覆盖（不进入快照比较） */
  excepted: AuditHit[]
  /** 命中且未被例外登记覆盖（与快照比较的待处理集合） */
  pending: AuditHit[]
}

/** 按 GHSA 把 audit 命中分为「例外登记覆盖」与「待处理」两组（保持原有排序） */
export function filterExceptedHits(
  hits: readonly AuditHit[],
  exceptionGhsas: readonly string[],
): FilteredAuditHits {
  const exceptedSet = new Set(exceptionGhsas)
  const excepted: AuditHit[] = []
  const pending: AuditHit[] = []
  for (const hit of hits) {
    if (exceptedSet.has(hit.ghsa)) excepted.push(hit)
    else pending.push(hit)
  }
  return { excepted, pending }
}

/** 集合键。分隔符用 NUL：GHSA 与包名都不可能出现它，拼串不会撞键 */
export function auditKey(ghsa: string, pkg: string): string {
  return `${ghsa}\u0000${pkg}`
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

/**
 * 解析 `pnpm audit --json` 的 stdout。**同一 (GHSA, pkg) 合并路径**：同一 advisory 会在
 * `findings[]` 里给出多个解析副本，集合比较只认单元，但红的时候需要全部链路。
 */
export function parseAuditReport(raw: unknown): AuditHit[] {
  const report = asRecord(raw, 'pnpm audit --json 的输出')
  const advisories = report.advisories
  if (advisories === undefined) return []
  const advisoryRecords = Array.isArray(advisories)
    ? advisories
    : Object.values(asRecord(advisories, 'advisories'))
  const merged = new Map<string, AuditHit>()
  for (const value of advisoryRecords) {
    const advisory = asRecord(value, 'advisory')
    const ghsa = requireString(advisory.github_advisory_id, 'advisory.github_advisory_id')
    const pkg = requireString(advisory.module_name, 'advisory.module_name')
    const severity = typeof advisory.severity === 'string' ? advisory.severity : 'unknown'
    const title = typeof advisory.title === 'string' ? advisory.title : ''
    const paths = new Set<string>()
    const findings = advisory.findings
    if (Array.isArray(findings)) {
      for (const finding of findings) {
        const record = asRecord(finding, 'advisory.findings[]')
        if (!Array.isArray(record.paths)) continue
        for (const item of record.paths) {
          if (typeof item === 'string' && item !== '') paths.add(item)
        }
      }
    }
    const key = auditKey(ghsa, pkg)
    const previous = merged.get(key)
    if (previous !== undefined) {
      for (const item of paths) {
        if (!previous.paths.includes(item)) previous.paths.push(item)
      }
      previous.paths.sort()
      continue
    }
    merged.set(key, { ghsa, pkg, severity, title, paths: [...paths].sort() })
  }
  return [...merged.values()].sort(compareHits)
}

function compareHits(a: AuditHit, b: AuditHit): number {
  return auditKey(a.ghsa, a.pkg).localeCompare(auditKey(b.ghsa, b.pkg))
}

/** 解析快照文件。形态错误（不是数组 / 条目缺字段 / 重复键）一律抛 —— 快照是门禁的真源 */
export function parseBaseline(text: string): AuditBaselineEntry[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new TypeError(`审计快照不是合法 JSON：${error instanceof Error ? error.message : error}`)
  }
  if (!Array.isArray(parsed)) throw new TypeError('审计快照必须是数组')
  const seen = new Set<string>()
  const entries: AuditBaselineEntry[] = []
  for (const value of parsed) {
    const entry = asRecord(value, '审计快照条目')
    const ghsa = requireString(entry.ghsa, '快照条目的 ghsa')
    const pkg = requireString(entry.pkg, '快照条目的 pkg')
    const reason = requireString(entry.reason, '快照条目的 reason')
    const key = auditKey(ghsa, pkg)
    if (seen.has(key)) throw new TypeError(`审计快照有重复键：${ghsa} / ${pkg}`)
    seen.add(key)
    entries.push({ ghsa, pkg, reason })
  }
  return entries.sort((a, b) => auditKey(a.ghsa, a.pkg).localeCompare(auditKey(b.ghsa, b.pkg)))
}

/** 快照的稳定序列化形态（排序已在 parse / merge 里做过；结尾保留一个换行） */
export function serializeBaseline(entries: readonly AuditBaselineEntry[]): string {
  return `${JSON.stringify(entries, null, 2)}\n`
}

export interface AuditDiff {
  /** 当前命中、快照里没有 ⇒ 门禁红 */
  added: AuditHit[]
  /** 快照里有、当前已无命中 ⇒ 提示删除（不判红：清账进度要看得见） */
  missing: AuditBaselineEntry[]
}

/** 集合比较：当前命中 ⊆ 快照 ⇒ added 为空。missing 只提示，不改变绿 / 红 */
export function compareAudit(
  hits: readonly AuditHit[],
  baseline: readonly AuditBaselineEntry[],
): AuditDiff {
  const hitKeys = new Set(hits.map((hit) => auditKey(hit.ghsa, hit.pkg)))
  const baselineKeys = new Set(baseline.map((entry) => auditKey(entry.ghsa, entry.pkg)))
  return {
    added: hits.filter((hit) => !baselineKeys.has(auditKey(hit.ghsa, hit.pkg))),
    missing: baseline.filter((entry) => !hitKeys.has(auditKey(entry.ghsa, entry.pkg))),
  }
}

/**
 * 以当前命中为准重建快照：已有条目保留原 reason（重跑不会把人手写的指针冲掉），新条目用
 * `reason` 兜底；当前已无命中的条目**丢弃**（快照只记录存留项，「只减不增」的减就在这里发生）。
 */
export function mergeBaseline(
  hits: readonly AuditHit[],
  previous: readonly AuditBaselineEntry[],
  reason: string,
): AuditBaselineEntry[] {
  const previousReasons = new Map(
    previous.map((entry) => [auditKey(entry.ghsa, entry.pkg), entry.reason] as const),
  )
  return hits
    .map((hit) => ({
      ghsa: hit.ghsa,
      pkg: hit.pkg,
      reason: previousReasons.get(auditKey(hit.ghsa, hit.pkg)) ?? reason,
    }))
    .sort((a, b) => auditKey(a.ghsa, a.pkg).localeCompare(auditKey(b.ghsa, b.pkg)))
}

/** 解析 `--reason <文本>` / `--reason=<文本>`；未知参数报错（避免拼错后被静默忽略） */
export function parseReasonFlag(argv: readonly string[]): string | null {
  let reason: string | null = null
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    if (arg === '--reason' || arg.startsWith('--reason=')) {
      const value = arg === '--reason' ? argv[++index] : arg.slice('--reason='.length)
      if (value === undefined || value.trim() === '') {
        throw new PreconditionError('--reason 需要一段非空文本（写成快照条目的 reason 指针）')
      }
      if (reason !== null) throw new PreconditionError('--reason 只能给一次')
      reason = value.trim()
      continue
    }
    throw new PreconditionError(
      `audit:baseline 不认识的参数「${arg}」；用法：pnpm walnut audit:baseline [--reason "<指针>"]`,
    )
  }
  return reason
}

/** 跑 `pnpm audit --json`。audit 在「有漏洞」时退出码是 1，stdout 仍是完整 JSON —— 两种都收 */
export function runAuditJson(): unknown {
  const bin = getPnpmBin()
  let stdout: string
  try {
    stdout = execFileSync(bin, ['audit', '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
  } catch (error) {
    const failure = error as { stdout?: unknown; stderr?: unknown; status?: unknown }
    const captured =
      typeof failure.stdout === 'string'
        ? failure.stdout
        : Buffer.isBuffer(failure.stdout)
          ? failure.stdout.toString('utf8')
          : ''
    const stderr =
      typeof failure.stderr === 'string'
        ? failure.stderr.trim()
        : Buffer.isBuffer(failure.stderr)
          ? failure.stderr.toString('utf8').trim()
          : ''
    if (captured.trim() === '') {
      throw new PreconditionError(
        `pnpm audit 没有产出 JSON（退出码 ${String(failure.status)}）：${stderr || '没有 stderr 输出'}`,
      )
    }
    stdout = captured
  }
  try {
    return JSON.parse(stdout)
  } catch (error) {
    throw new PreconditionError(
      `pnpm audit --json 的输出不是合法 JSON：${error instanceof Error ? error.message : error}`,
    )
  }
}

function baselineFilePath(): string {
  return path.join(REPO_ROOT, AUDIT_BASELINE_FILE)
}

function readBaselineIfExists(): AuditBaselineEntry[] | null {
  const file = baselineFilePath()
  if (!fs.existsSync(file)) return null
  return parseBaseline(fs.readFileSync(file, 'utf8'))
}

/** 非交互环境（CI / 管道）必须给 `--reason`；交互环境提示一次，写入本轮全部新条目 */
async function askReason(count: number): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new PreconditionError(
      `快照有 ${count} 条新条目缺少 reason，而当前不是交互终端：` +
        '用 `pnpm walnut audit:baseline --reason "<指向 dependency-exceptions.yaml / 残余注释的指针>"` 重跑，' +
        '生成后再手工校正逐条 reason。',
    )
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const answer = await prompt.question(
      `为 ${count} 条新快照条目填写 reason（指向 dependency-exceptions.yaml 例外登记 / 残余注释 / 处置决定；之后可逐条手改）：`,
    )
    const reason = answer.trim()
    if (reason === '') throw new PreconditionError('reason 不能为空：它必须说明为什么这条可以存留')
    return reason
  } finally {
    prompt.close()
  }
}

/** `pnpm walnut audit:baseline [--reason "<指针>"]` */
export async function mainBaseline(argv: readonly string[]): Promise<void> {
  const suppliedReason = parseReasonFlag(argv)
  const rawHits = parseAuditReport(runAuditJson())
  const exceptionGhsas = extractExceptionGhsas(readDependencyExceptions())
  const { excepted, pending: hits } = filterExceptedHits(rawHits, exceptionGhsas)
  const previous = readBaselineIfExists()
  const previousEntries = previous ?? []
  const previousKeys = new Set(previousEntries.map((entry) => auditKey(entry.ghsa, entry.pkg)))
  const newHits = hits.filter((hit) => !previousKeys.has(auditKey(hit.ghsa, hit.pkg)))
  let reason = suppliedReason
  if (newHits.length > 0 && reason === null) {
    if (previous !== null) {
      out(`快照有 ${newHits.length} 条新命中，需要 reason 指针（已有条目保留原 reason）。`)
    }
    reason = await askReason(newHits.length)
  }
  const entries = mergeBaseline(hits, previousEntries, reason ?? '')
  fs.mkdirSync(path.dirname(baselineFilePath()), { recursive: true })
  fs.writeFileSync(baselineFilePath(), serializeBaseline(entries), 'utf8')
  const dropped = previousEntries.filter(
    (entry) => !hits.some((hit) => auditKey(hit.ghsa, hit.pkg) === auditKey(entry.ghsa, entry.pkg)),
  )
  out(
    `审计快照已写入 ${AUDIT_BASELINE_FILE}：当前待处理命中 ${hits.length} 条` +
      `（例外登记覆盖 ${excepted.length} 条），新增 ${newHits.length} 条` +
      `${dropped.length > 0 ? `，移除 ${dropped.length} 条已无命中的旧条目` : ''}。`,
  )
  line(
    'ok',
    '下一步：逐条把 reason 改成 dependency-exceptions.yaml 例外登记 / 残余注释 / 处置决定的指针，再提交。',
  )
}

/** `pnpm walnut audit:check` */
export function mainCheck(): void {
  const baseline = readBaselineIfExists()
  if (baseline === null) {
    throw new PreconditionError(
      `审计快照不存在（${AUDIT_BASELINE_FILE}）：先跑 \`pnpm walnut audit:baseline\` 生成。` +
        '快照是本门禁的真源；批 7 登记完成后生成的初值才是正式基线。',
    )
  }
  const rawHits = parseAuditReport(runAuditJson())
  const exceptionGhsas = extractExceptionGhsas(readDependencyExceptions())
  const { excepted, pending: hits } = filterExceptedHits(rawHits, exceptionGhsas)
  const { added, missing } = compareAudit(hits, baseline)
  out(
    `当前 audit 命中 ${rawHits.length} 条（例外登记覆盖 ${excepted.length} 条，待处理 ${hits.length} 条）；` +
      `快照 ${baseline.length} 条。`,
  )
  if (missing.length > 0) {
    lineErr(
      'warning',
      `快照里有 ${missing.length} 条已无命中（清账进度）：请从快照删除；本段不因此判红。`,
    )
    for (const entry of missing) err(`   - ${entry.ghsa} / ${entry.pkg}`)
  }
  if (added.length > 0) {
    for (const hit of added) {
      const paths = hit.paths.length > 0 ? `\n       链路：${hit.paths.join('  |  ')}` : ''
      err(`   ✖ ${hit.ghsa} / ${hit.pkg} [${hit.severity}] ${hit.title}${paths}`)
    }
    throw new ViolationError(
      `audit 出现 ${added.length} 条快照外的 (GHSA, pkg)：要么修掉，要么按治理页的三档处置` +
        '（升级 → override 钉版 → 例外登记），再由 audit:baseline 更新快照并写明 reason。',
    )
  }
  line(
    'ok',
    `没有快照外的新增漏洞（待处理 ${hits.length} 条 ⊆ 快照 ${baseline.length} 条` +
      `${excepted.length > 0 ? `；例外登记覆盖 ${excepted.length} 条` : ''}` +
      `${missing.length > 0 ? `；${missing.length} 条待从快照删除` : ''}）。`,
  )
}

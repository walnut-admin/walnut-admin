/**
 * `pnpm walnut contract:diff` —— 拿 `main` 的 openapi.json 当基线，跑 oasdiff 的 breaking diff
 * （C11 /）。
 *
 * ## 为什么门禁主体在 CI
 *
 * 契约的破坏性变更只有在**合并前**才拦得住：合并之后 main 自己与自己的基线不再有 diff。
 * 所以 CI 的 openapi job 是权威闸门（`.github/workflows/ci.yml` 里装 oasdiff 后跑本命令），
 * 本地这一段是提前量、按 oasdiff 的**可用性**降级：
 */

import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { ChildRunError, runArgs, runSync } from '../lib/child-run.ts'
import { PreconditionError, SkippedError, ViolationError } from '../lib/errors.ts'
import { err, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

/** 被比较的当前文档（相对仓库根） */
export const OPENAPI_FILE = 'apps/server/openapi.json'
/** 已批准的 breaking 放行表（相对仓库根；格式见文件头） */
export const APPROVED_BREAKINGS_FILE = 'tooling/scripts/contract/oasdiff-approved-breakings.txt'
/** 已批准的 WARN 放行账本（C12；格式与匹配口径同 ERR 放行表） */
export const WARN_IGNORE_FILE = 'tooling/scripts/contract/oasdiff-warn-ignore.txt'
/**
 * oasdiff 原生 fingerprint 审批账本（Round18 统一账号模型批次）。
 *
 * 为什么不只用文本账本：工作树最终强制零旧术语，而被批准的破坏性变更（旧字段 / 旧路径 /
 * 退役错误码）的 `METHOD /path <说明>` 文本本身就含旧术语，不能写回仓库。fingerprint 是
 * oasdiff `breaking --format json` 给出的稳定标识，账本只登记 `{ severity, kind, fingerprint }`，
 * 运行时再把「已批准的 fingerprint」对应的变更从 oasdiff 实时输出还原成 ignore 行。
 * 文件缺失 / entries 为空 = 无 fingerprint 批准（文本账本照常生效）；合并入 main 后可删除。
 */
export const APPROVED_FINGERPRINTS_FILE =
  'tooling/scripts/contract/oasdiff-approved-fingerprints.json'
/** 基线 ref 的优先顺序：远端跟踪分支优先（本地 main 可能落后） */
export const BASELINE_REFS = ['origin/main', 'main'] as const
/** 本地 docker 回退用的镜像（best-effort；可用 OASDIFF_DOCKER_IMAGE 覆盖钉版本 / 换源） */
export const DEFAULT_OASDIFF_DOCKER_IMAGE = 'tufin/oasdiff:latest'
/**
 * 判红档位：**WARN**（C12 起）。UNIGNORED 的 ERR 与 WARN 都非零退出；INFO 只打计数。
 *
 * C11 起步档是 `ERR`（存量 80 条 WARN 未入账），那会让新增的 WARN 静默通过；账本建好后
 * 收紧到 WARN。别退回 ERR：那等于把「仅凭 spec 无法确认」的形态重新变成静默通道。
 */
export const FAIL_ON = 'WARN'

/**
 * 纯函数：docker 回退镜像的最终取值。
 *
 * `OASDIFF_DOCKER_IMAGE`（去首尾空白后非空）优先于默认值 —— docker 回退的镜像 tag 允许
 * 使用者钉版本 / 换镜像源，而不改脚本。空白字符串视为未设置，避免 `--` 传进 docker 变成空镜像。
 */
export function resolveDockerImage(env: NodeJS.ProcessEnv = process.env): string {
  return env.OASDIFF_DOCKER_IMAGE?.trim() || DEFAULT_OASDIFF_DOCKER_IMAGE
}

/** 本进程是否在 GitHub Actions 里（决定「工具/基线缺失」是红还是跳过） */
export function isCi(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.GITHUB_ACTIONS ?? '').toLowerCase() === 'true'
}

/** 探测一个可执行文件是否真的能启动（PATH 查找 + 版本输出）；任何失败都返回 false */
function probeCommand(command: string, args: readonly string[]): boolean {
  try {
    const result = spawnSync(command, [...args], {
      stdio: 'ignore',
      // 30s 而不是 10s：Windows 上 20MB 的 Go 二进制在杀软扫描 / 满载时启动可超过 10s，
      // 10s 实测把一次真跑判成「工具缺失」（本机一次 13s 的 contract:diff 即此）。
      // 探测失败只会退化成「跳过未验证」，不该因为一台忙机器而误判。
      timeout: 30_000,
      windowsHide: true,
      // 不传 shell：Windows 上 `oasdiff` 由 CreateProcess 按 PATH 解析到 .exe，
      // `docker` 同理解析到 docker.exe；shell:true 只会把参数再交给一层 cmd。
      shell: false,
    })
    return result.status === 0
  } catch {
    return false
  }
}

/** 本机 PATH 上的 oasdiff（`oasdiff --version` 真的能跑） */
export function hasOasdiffBinary(): boolean {
  return probeCommand('oasdiff', ['--version'])
}

/** 本机 docker 守护进程可用（只装 CLI 但 daemon 没起不算） */
export function hasDockerDaemon(): boolean {
  return probeCommand('docker', ['info', '--format', '{{.ServerVersion}}'])
}

/** `git show <ref>:<path>` 是否能取到（ref 存在且文件在该提交里） */
export function baselineAvailable(ref: string): boolean {
  return runSync('git', ['cat-file', '-e', `${ref}:${OPENAPI_FILE}`], { cwd: REPO_ROOT }).code === 0
}

/** oasdiff 的执行形态：本机二进制，或 docker 容器 */
export type OasdiffRunnerKind = 'binary' | 'docker'

/**
 * 组装 oasdiff 的 argv（纯函数：二进制 / docker 两条通道的差异只在这里）。
 *
 * 两条通道都显式给 `--fail-on WARN`（**不依赖工具的默认值**：1.41.0 实测默认不断红，
 * 只打印统计）、`--err-ignore`（已批准 ERR breaking 的放行表）与 `--warn-ignore`
 */
export function oasdiffArgs(
  kind: OasdiffRunnerKind,
  files: { base: string; revision: string; approved: string; warnIgnored: string },
  dockerImage = DEFAULT_OASDIFF_DOCKER_IMAGE,
): string[] {
  if (kind === 'binary')
    return [
      'breaking',
      files.base,
      files.revision,
      '--fail-on',
      FAIL_ON,
      '--err-ignore',
      files.approved,
      '--warn-ignore',
      files.warnIgnored,
    ]
  // docker：整个临时目录挂到 /specs，容器内的路径全部是绝对路径（镜像的 WORKDIR 不依赖）
  return [
    'run',
    '--rm',
    '-v',
    `${path.dirname(files.base)}:/specs`,
    '-w',
    '/specs',
    dockerImage,
    'breaking',
    '/specs/base.json',
    '/specs/current.json',
    '--fail-on',
    FAIL_ON,
    '--err-ignore',
    '/specs/approved-breakings.txt',
    '--warn-ignore',
    '/specs/warn-ignore.txt',
  ]
}

/** 严重级（与 oasdiff JSON changelist 的 `level` 对应：3=ERR、2=WARN） */
export type BreakingSeverity = 'error' | 'warning'

/** `oasdiff breaking --format json` 的一条变更（只在内存里用，不落仓库） */
export interface BreakingChange {
  severity: BreakingSeverity
  /** oasdiff check id（fingerprint 审批的 kind 维度） */
  kind: string
  fingerprint: string
  method: string
  path: string
  text: string
}

/** fingerprint 账本里的一条批准 */
export interface FingerprintApproval {
  severity: BreakingSeverity
  kind: string
  fingerprint: string
}

/** fingerprint 审批账本（`oasdiff-approved-fingerprints.json`）的形状 */
export interface FingerprintApprovalLedger {
  batch: string
  baselineRef: string
  baselineCommit: string
  rationale: string
  counts: { error: number; warning: number }
  entries: FingerprintApproval[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/** oasdiff JSON changelist 的 `level` → 严重级；非 breaking 级返回 null */
function severityOfLevel(level: unknown): BreakingSeverity | null {
  if (level === 3) return 'error'
  if (level === 2) return 'warning'
  return null
}

/** fingerprint 账本模式下取全量 changelist 的 argv（binary / docker 两条通道，不带 ignore 与 fail-on） */
export function oasdiffJsonArgs(
  kind: OasdiffRunnerKind,
  files: { base: string; revision: string },
  dockerImage = DEFAULT_OASDIFF_DOCKER_IMAGE,
): string[] {
  if (kind === 'binary') return ['breaking', files.base, files.revision, '--format', 'json']
  return [
    'run',
    '--rm',
    '-v',
    `${path.dirname(files.base)}:/specs`,
    '-w',
    '/specs',
    dockerImage,
    'breaking',
    '/specs/base.json',
    '/specs/current.json',
    '--format',
    'json',
  ]
}

/**
 * 解析 `oasdiff breaking --format json` 的 changelist（纯函数）。
 *
 * 只校验并抽出审批 / 还原 ignore 行需要的字段；任何形态不符都 fail loudly，不能把
 * 「解析不到变更」当成「没有破坏性变更」静默放行。
 */
export function parseBreakingChangesJson(text: string): BreakingChange[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new PreconditionError(
      `oasdiff JSON 输出不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (!Array.isArray(parsed)) {
    throw new PreconditionError('oasdiff JSON 输出不是变更数组')
  }

  const changes: BreakingChange[] = []
  for (const [index, raw] of parsed.entries()) {
    if (!isRecord(raw)) {
      throw new PreconditionError(`oasdiff JSON changelist[${index}] 不是对象`)
    }
    const severity = severityOfLevel(raw.level)
    if (severity === null) {
      throw new PreconditionError(
        `oasdiff JSON changelist[${index}] 的 level=${String(raw.level)} 不是 breaking 级别（应为 2 或 3）`,
      )
    }
    if (
      !isNonEmptyString(raw.id) ||
      !isNonEmptyString(raw.fingerprint) ||
      !isNonEmptyString(raw.operation) ||
      typeof raw.path !== 'string' ||
      !isNonEmptyString(raw.text)
    ) {
      throw new PreconditionError(
        `oasdiff JSON changelist[${index}] 缺 id/fingerprint/operation/path/text`,
      )
    }
    changes.push({
      severity,
      kind: raw.id,
      fingerprint: raw.fingerprint,
      method: raw.operation,
      path: raw.path,
      text: raw.text,
    })
  }

  const seen = new Set<string>()
  for (const change of changes) {
    if (seen.has(change.fingerprint)) {
      throw new PreconditionError(
        `oasdiff JSON changelist 含重复 fingerprint：${change.fingerprint}`,
      )
    }
    seen.add(change.fingerprint)
  }
  return changes
}

/**
 * 校验并读取 fingerprint 账本（纯函数）。
 *
 * 错误一律 ViolationError：格式错 / 条目缺字段 / 重复 fingerprint / counts 与 entries 不一致
 * （= 批准条目缺失或多余）。老文本账本缺失仍合法，但 fingerprint 账本一旦存在就必须自洽。
 */
export function loadFingerprintApprovals(text: string): FingerprintApprovalLedger {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new ViolationError(
      `fingerprint 审批账本不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (!isRecord(parsed)) throw new ViolationError('fingerprint 审批账本不是对象')

  for (const key of ['batch', 'baselineRef', 'baselineCommit', 'rationale'] as const) {
    if (!isNonEmptyString(parsed[key])) {
      throw new ViolationError(`fingerprint 审批账本缺 ${key}`)
    }
  }
  if (
    !isRecord(parsed.counts) ||
    !Number.isInteger(parsed.counts.error) ||
    !Number.isInteger(parsed.counts.warning) ||
    (parsed.counts.error as number) < 0 ||
    (parsed.counts.warning as number) < 0
  ) {
    throw new ViolationError('fingerprint 审批账本 counts 必须是 { error, warning } 两个非负整数')
  }
  if (!Array.isArray(parsed.entries)) {
    throw new ViolationError('fingerprint 审批账本缺 entries 数组')
  }

  const entries: FingerprintApproval[] = []
  const seen = new Set<string>()
  parsed.entries.forEach((raw, index) => {
    if (!isRecord(raw)) {
      throw new ViolationError(`fingerprint 审批账本 entries[${index}] 不是对象`)
    }
    if (raw.severity !== 'error' && raw.severity !== 'warning') {
      throw new ViolationError(
        `fingerprint 审批账本 entries[${index}].severity=${String(raw.severity)} 必须是 error / warning`,
      )
    }
    if (!isNonEmptyString(raw.kind) || !isNonEmptyString(raw.fingerprint)) {
      throw new ViolationError(`fingerprint 审批账本 entries[${index}] 缺 kind 或 fingerprint`)
    }
    if (seen.has(raw.fingerprint)) {
      throw new ViolationError(
        `fingerprint 审批账本存在重复条目：${raw.fingerprint}（同一变更不能批准两次）`,
      )
    }
    seen.add(raw.fingerprint)
    entries.push({ severity: raw.severity, kind: raw.kind, fingerprint: raw.fingerprint })
  })

  const counts = {
    error: entries.filter((entry) => entry.severity === 'error').length,
    warning: entries.filter((entry) => entry.severity === 'warning').length,
  }
  if (parsed.counts.error !== counts.error || parsed.counts.warning !== counts.warning) {
    throw new ViolationError(
      `fingerprint 审批账本 counts 与 entries 不一致（声明 error=${String(parsed.counts.error)} / ` +
        `warning=${String(parsed.counts.warning)}，实际 ${counts.error} / ${counts.warning}）——` +
        '批准条目缺失或多余',
    )
  }

  return {
    batch: parsed.batch as string,
    baselineRef: parsed.baselineRef as string,
    baselineCommit: parsed.baselineCommit as string,
    rationale: parsed.rationale as string,
    counts,
    entries,
  }
}

export interface ResolvedFingerprintApprovals {
  /** 已批准的 ERR 变更还原出的 `METHOD /path <说明>` 行（写入 err ignore 文件） */
  errorLines: string[]
  /** 已批准的 WARN 变更还原出的行（写入 warn ignore 文件） */
  warningLines: string[]
  approved: { error: number; warning: number }
  /** 账本里有、但本次 diff 已不存在的 fingerprint（基线推进 / 变更已合并；只提示不阻断） */
  unused: string[]
}

/**
 * fingerprint 账本 ↔ 本次 changelist 对账（纯函数）：已批准 → 还原 ignore 行（按 changelist 顺序）；
 * severity / kind 与 oasdiff 实际输出不一致 → ViolationError；未批准的变更不产生 ignore 行，
 * 最终 `--fail-on WARN` 照常判红（不绕过、不隐藏）。
 */
export function resolveFingerprintApprovals(
  changes: readonly BreakingChange[],
  ledger: FingerprintApprovalLedger,
): ResolvedFingerprintApprovals {
  const approvals = new Map(ledger.entries.map((entry) => [entry.fingerprint, entry]))
  const known = new Set(changes.map((change) => change.fingerprint))
  const errorLines: string[] = []
  const warningLines: string[] = []
  const approved = { error: 0, warning: 0 }

  for (const change of changes) {
    const entry = approvals.get(change.fingerprint)
    if (entry === undefined) continue
    if (entry.severity !== change.severity) {
      throw new ViolationError(
        `fingerprint ${change.fingerprint} 的 severity 与本次 oasdiff 输出不一致：` +
          `账本=${entry.severity}，oasdiff=${change.severity}`,
      )
    }
    if (entry.kind !== change.kind) {
      throw new ViolationError(
        `fingerprint ${change.fingerprint} 的 kind 与本次 oasdiff 输出不一致：` +
          `账本=${entry.kind}，oasdiff=${change.kind}`,
      )
    }
    const ignoreLine = changeIgnoreLine(change)
    if (change.severity === 'error') {
      errorLines.push(ignoreLine)
      approved.error += 1
    } else {
      warningLines.push(ignoreLine)
      approved.warning += 1
    }
  }

  const unused = ledger.entries
    .filter((entry) => !known.has(entry.fingerprint))
    .map((entry) => entry.fingerprint)
  return { errorLines, warningLines, approved, unused }
}

/** 一条 changelist 变更 → oasdiff 文本 ignore 行（与文本账本格式完全同形） */
export function changeIgnoreLine(change: BreakingChange): string {
  return `${change.method} ${change.path} ${change.text}`
}

/** 文本账本里的变更行（去空行 / # 注释 / 首尾空白；按原顺序） */
export function textLedgerChangeLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
}

/** 原始文本账本（调用方必须传「未混入本进程由 fingerprint 还原出的临时行」的版本） */
export interface RawTextLedgers {
  approvedText: string
  warnText: string
}

export interface UnapprovedBreakingChange extends BreakingChange {
  /** 与 oasdiff 文本 ignore 行同形的 `METHOD /path <说明>`（用于报错输出） */
  line: string
}

/**
 * 原始 JSON changelist 的集合校验（纯函数）—— 审批只认两类命中（按严重级各认各的账本）：
 * 1) fingerprint 账本登记的 fingerprint（且 severity / kind 一致）；
 * 2) 调用方传入的**原始**文本账本行（不是本进程由 fingerprint 还原出的临时行）。
 * 同文本不同 fingerprint 的未批准变更必须进 unapproved（文本 ignore 会误伤，不能拿它当审批）。
 */
export function findUnapprovedChanges(
  changes: readonly BreakingChange[],
  ledger: FingerprintApprovalLedger | null,
  textLedgers: RawTextLedgers,
): { unapproved: UnapprovedBreakingChange[]; approvedByTextLedger: number } {
  const approvals = new Map((ledger?.entries ?? []).map((entry) => [entry.fingerprint, entry]))
  const textLines: Record<BreakingSeverity, ReadonlySet<string>> = {
    error: new Set(textLedgerChangeLines(textLedgers.approvedText)),
    warning: new Set(textLedgerChangeLines(textLedgers.warnText)),
  }
  const unapproved: UnapprovedBreakingChange[] = []
  let approvedByTextLedger = 0

  for (const change of changes) {
    const entry = approvals.get(change.fingerprint)
    if (entry !== undefined) {
      if (entry.severity !== change.severity || entry.kind !== change.kind) {
        throw new ViolationError(
          `fingerprint ${change.fingerprint} 的 severity / kind 与本次 oasdiff 输出不一致：` +
            `账本=${entry.severity}/${entry.kind}，oasdiff=${change.severity}/${change.kind}`,
        )
      }
      continue
    }
    const line = changeIgnoreLine(change)
    if (textLines[change.severity].has(line)) {
      approvedByTextLedger += 1
      continue
    }
    unapproved.push({ ...change, line })
  }
  return { unapproved, approvedByTextLedger }
}

/** 把 fingerprint 还原出的 ignore 行并入文本账本（保留注释 / 既有行；同 trim 后去重） */
export function mergeIgnoreLedger(existingText: string, extraLines: readonly string[]): string {
  const merged: string[] = []
  const present = new Set<string>()
  const existingLines = existingText === '' ? [] : existingText.split(/\r?\n/)
  for (const line of existingLines) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) {
      merged.push(line)
      continue
    }
    if (present.has(trimmed)) continue
    present.add(trimmed)
    merged.push(line)
  }
  for (const line of extraLines) {
    const trimmed = line.trim()
    if (trimmed === '' || present.has(trimmed)) continue
    present.add(trimmed)
    merged.push(line)
  }
  while (merged.length > 0 && merged[merged.length - 1]!.trim() === '') merged.pop()
  return merged.length === 0 ? '' : `${merged.join('\n')}\n`
}

/** oasdiff 输出末尾的统计行（`119 changes: 39 error, 80 warning, 0 info`） */
export interface DiffTally {
  changes: number
  errors: number
  warnings: number
  infos: number
}

/** 纯函数：从 oasdiff 的 text 输出里读统计行；读不到返回 null（调用方用通用文案兜底） */
export function parseTally(output: string): DiffTally | null {
  // 零差异时 oasdiff 打的是 `No changes detected`（1.41.0 实测），没有统计行。
  // 全部 change 都被 ignore 时打的是 `No breaking changes to report, but the specs are
  // different.`（C12 收紧到 --fail-on WARN 后全量入账即此形态）—— 两者都读成全 0。
  if (/No changes(?: detected)?/i.test(output))
    return { changes: 0, errors: 0, warnings: 0, infos: 0 }
  if (/No breaking changes to report/i.test(output))
    return { changes: 0, errors: 0, warnings: 0, infos: 0 }
  const match = /(\d+) changes?: (\d+) errors?, (\d+) warnings?, (\d+) infos?/i.exec(output)
  if (match === null) return null
  return {
    changes: Number(match[1]),
    errors: Number(match[2]),
    warnings: Number(match[3]),
    infos: Number(match[4]),
  }
}

/**
 * 选基线 ref：优先 origin/main，其次 main；**ref 存在且该提交里有 openapi.json** 才算可用。
 *
 * 只看 ref 不够：浅克隆 / 早期提交里可能有 ref 但没有生成物（openapi.json 是后加的），
 * 那种情况要落到下一个候选，而不是直接跳过。
 */
export function pickBaselineRef(refs: readonly string[] = BASELINE_REFS): string | null {
  for (const ref of refs) {
    const resolved =
      runSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: REPO_ROOT })
        .code === 0
    if (resolved && baselineAvailable(ref)) return ref
  }
  return null
}

/** 可选参数：`--verbose` 打印 oasdiff 的完整清单（默认只在失败时回放） */
function wantsVerbose(argv: readonly string[]): boolean {
  return argv.includes('--verbose')
}

/** 跑一次 oasdiff 并捕获输出；退出码 1（存在 breaking）视为正常结果，其余失败抛出 */
async function runOasdiffCaptured(
  command: string,
  args: readonly string[],
): Promise<{ exitCode: number; output: string }> {
  const chunks: string[] = []
  let exitCode = 0
  try {
    await runArgs(command, [...args], {
      cwd: REPO_ROOT,
      output: { write: (text) => chunks.push(text) },
      note: () => {},
      heartbeatMs: 0,
      // docker 首次拉镜像要下载；10 分钟与 prepush 的默认段预算同口径
      budgetDefaultMs: 10 * 60_000,
      timeoutHint:
        '   oasdiff 超过 10 分钟没有结束。本地 docker 回退可能卡在拉镜像（tufin/oasdiff）；' +
        '单独跑 `docker pull tufin/oasdiff` 看网络，或改用本机二进制。',
    })
  } catch (error) {
    if (error instanceof ChildRunError && error.exitCode === 1) exitCode = 1
    else throw error
  }
  return { exitCode, output: chunks.join('') }
}

export async function main(): Promise<void> {
  const verbose = wantsVerbose(process.argv.slice(2))
  if (!existsSync(path.join(REPO_ROOT, OPENAPI_FILE)))
    throw new PreconditionError(
      `${OPENAPI_FILE} 不存在：先 \`pnpm walnut openapi:check:export\` 产出生成物。`,
    )

  const ref = pickBaselineRef()
  if (ref === null) {
    const message =
      '本地没有可用的 main 基线（origin/main 与 main 都取不到 openapi.json）。' +
      '常见于刚建的分支 / 浅克隆：`git fetch origin main` 后重试；CI 由 workflow 负责这一步。'
    if (isCi()) throw new PreconditionError(message)
    throw new SkippedError(`${message}（本地按可用性跳过；CI 的 openapi job 是权威闸门）`)
  }

  const binary = hasOasdiffBinary()
  const docker = !binary && hasDockerDaemon()
  if (!binary && !docker) {
    const message =
      '本机没有 oasdiff，也没有可用的 docker daemon。安装方式见 ' +
      'https://github.com/oasdiff/oasdiff#installation（Windows 有 amd64 二进制包）；' +
      '或装 Docker 后用 tufin/oasdiff 镜像。'
    if (isCi()) throw new PreconditionError(`${message} CI 必须可用（GITHUB_ACTIONS=true）。`)
    throw new SkippedError(`${message}（本地按可用性跳过；CI 的 openapi job 是权威闸门）`)
  }
  const kind: OasdiffRunnerKind = binary ? 'binary' : 'docker'

  const workDir = mkdtempSync(path.join(tmpdir(), 'walnut-contract-diff-'))
  try {
    const baseFile = path.join(workDir, 'base.json')
    const revisionFile = path.join(workDir, 'current.json')
    const approvedFile = path.join(workDir, 'approved-breakings.txt')
    const warnIgnoreFile = path.join(workDir, 'warn-ignore.txt')

    // 基线用 `git show` 落盘（不是 git worktree / 不是子模块）：只读、不碰工作区。
    // maxBuffer 必须放宽：openapi.json 已超过 1MB，spawnSync 的默认上限会让 stdout 变空
    // 且退出码非零，看上去像「基线不存在」。
    const show = runSync('git', ['show', `${ref}:${OPENAPI_FILE}`], {
      cwd: REPO_ROOT,
      maxBuffer: 64 * 1024 * 1024,
    })
    if (show.code !== 0 || show.stdout.trim() === '')
      throw new PreconditionError(
        `从 ${ref} 读 ${OPENAPI_FILE} 失败：${show.stderr.trim() || '空输出'}。先 git fetch origin main。`,
      )
    writeFileSync(baseFile, show.stdout)
    copyFileSync(path.join(REPO_ROOT, OPENAPI_FILE), revisionFile)
    const command = kind === 'binary' ? 'oasdiff' : 'docker'

    // 放行表允许缺失或为空：合并进 main 后整表清空（甚至删文件）是文档承诺的路径。
    // 缺失 = 无已批准项；oasdiff 的 --err-ignore / --warn-ignore 需要一个可读路径，
    // 合并结果为空时落空文件。
    const approvedPath = path.join(REPO_ROOT, APPROVED_BREAKINGS_FILE)
    let approvedText = existsSync(approvedPath) ? readFileSync(approvedPath, 'utf8') : ''
    const warnIgnorePath = path.join(REPO_ROOT, WARN_IGNORE_FILE)
    let warnIgnoreText = existsSync(warnIgnorePath) ? readFileSync(warnIgnorePath, 'utf8') : ''

    // fingerprint 审批账本（可选）：先取全量 JSON changelist 做集合校验 —— 每条变更必须命中
    // 已批准 fingerprint 或**原始**文本账本（本进程还原的临时行不算审批，否则同文本不同
    // fingerprint 会被二次 oasdiff 的文本 ignore 误放行）；有未批准立即判红，全部批准才合并 ignore。
    const fingerprintPath = path.join(REPO_ROOT, APPROVED_FINGERPRINTS_FILE)
    let changeSummary: string | null = null
    if (existsSync(fingerprintPath)) {
      const ledger = loadFingerprintApprovals(readFileSync(fingerprintPath, 'utf8'))
      const jsonRun = await runOasdiffCaptured(
        command,
        oasdiffJsonArgs(kind, { base: baseFile, revision: revisionFile }, resolveDockerImage()),
      )
      const changes = parseBreakingChangesJson(jsonRun.output)
      const resolved = resolveFingerprintApprovals(changes, ledger)
      const { unapproved, approvedByTextLedger } = findUnapprovedChanges(changes, ledger, {
        approvedText,
        warnText: warnIgnoreText,
      })
      if (unapproved.length > 0) {
        for (const change of unapproved) {
          err(
            `${change.severity === 'error' ? 'ERR' : 'WARN'} [${change.kind}] ${change.line}（fingerprint=${change.fingerprint}）`,
          )
        }
        lineErr(
          'violation',
          '以上 breaking 变更既不在 fingerprint 账本、也不在原始文本账本 —— 未批准即判红' +
            '（不依赖二次 oasdiff 的文本 ignore 结果）。修法：回退变更，或按 fingerprint 登记到 ' +
            `${APPROVED_FINGERPRINTS_FILE}，或把整行加入对应文本账本。`,
        )
        throw new ViolationError(
          `未批准的 breaking 变更 ${unapproved.length} 条（未命中 fingerprint 账本 / ` +
            `原始文本账本；基线 ${ref}）`,
        )
      }
      approvedText = mergeIgnoreLedger(approvedText, resolved.errorLines)
      warnIgnoreText = mergeIgnoreLedger(warnIgnoreText, resolved.warningLines)
      const errors = changes.filter((change) => change.severity === 'error').length
      const warnings = changes.length - errors
      const textLedgerNote =
        approvedByTextLedger === 0 ? '' : `；原始文本账本另放行 ${approvedByTextLedger} 条`
      changeSummary = `${changes.length} 条 breaking（${errors} error / ${warnings} warning）；fingerprint 账本已批准 ${resolved.approved.error} ERR / ${resolved.approved.warning} WARN${textLedgerNote}${
        resolved.unused.length === 0
          ? ''
          : `（另有 ${resolved.unused.length} 条账本条目已不在本次 diff，合并后可清理）`
      }`
    }
    writeFileSync(approvedFile, approvedText)
    writeFileSync(warnIgnoreFile, warnIgnoreText)

    const args = oasdiffArgs(
      kind,
      {
        base: baseFile,
        revision: revisionFile,
        approved: approvedFile,
        warnIgnored: warnIgnoreFile,
      },
      resolveDockerImage(),
    )
    const { exitCode, output } = await runOasdiffCaptured(command, args)
    const tally = parseTally(output)
    const counts =
      tally === null
        ? '（统计行没读到，见下方清单）'
        : `${tally.errors} 处 error / ${tally.warnings} 处 warning / ${tally.infos} 处 info`
    const summary = changeSummary === null ? counts : `${changeSummary}；未入账 ${counts}`
    out(
      `契约 diff（oasdiff，基线 ${ref}，${kind === 'binary' ? '本机二进制' : 'docker'}）：${summary}`,
    )

    if (exitCode === 0) {
      if (verbose) out(output.trimEnd())
      else if (tally !== null && (tally.errors > 0 || tally.warnings > 0))
        out(
          `未入账的 breaking 为 0（已入账的 ERR / WARN 见 tooling/scripts/contract/ 的文本账本与 ` +
            'fingerprint 账本；加 --verbose 看 oasdiff 原始输出）。',
        )
      return
    }

    // 非零：未批准的 breaking（ERR 或 WARN 级）。完整清单是唯一能定位的线索，必须打出来
    // （--verbose 与否都打）。
    err(output.trimEnd() || '（oasdiff 没有输出，只有非零退出码）')
    lineErr(
      'violation',
      `修法：要么回退这次破坏性变更；要么把它逐条加进 ${APPROVED_BREAKINGS_FILE}（ERR 级）` +
        `或 ${WARN_IGNORE_FILE}（WARN 级），或在对应批次的 ${APPROVED_FINGERPRINTS_FILE} 里按 ` +
        'fingerprint 登记，带理由与来源批次。',
    )
    throw new ViolationError(
      `${tally?.errors ?? '若干'} 处未批准的 ERR / ${tally?.warnings ?? '若干'} 处未入账的 WARN breaking change` +
        `（基线 ${ref}，档位 fail-on ${FAIL_ON}）`,
    )
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

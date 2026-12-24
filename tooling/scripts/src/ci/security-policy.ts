/**
 * 依赖安全的**本地核心**：读取两本本地账本，并构造 `osv-scanner.toml` 投影。
 *
 * 这里不 import GitHub API / git remote / token 读取代码；`security:sync` 与 G1 / G5
 * 都能在没有 GitHub 的环境里运行。例外登记与 audit 快照的口径见
 * `dependency-exceptions.ts` / `audit-gate.ts`；本模块只负责把它们组合成 OSV 投影，
 * 不执行审计、不判断是否接受。
 */

import type { AuditBaselineEntry } from './audit-gate.ts'
import type { ExceptionEntry } from './dependency-exceptions.ts'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../lib/repo-root.ts'
import { AUDIT_BASELINE_FILE, parseBaseline } from './audit-gate.ts'
import {
  DEPENDENCY_EXCEPTIONS_FILE,
  extractExceptionGhsas,
  isoDateAfterDays,
  parseDependencyExceptions,
} from './dependency-exceptions.ts'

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

/** 两本本地账本的一次严格读取结果（供同步器与在线适配器共用） */
export interface SecurityLedgers {
  exceptionEntries: ExceptionEntry[]
  exceptionGhsas: string[]
  baseline: AuditBaselineEntry[]
  /** audit 快照尚不存在时为 false（快照为空数组；缺快照由 G1 的前置条件另行报红） */
  baselinePresent: boolean
}

/**
 * 读取并严格校验本地两本账本。
 *
 * `repoRoot` 只用于测试注入临时目录；生产调用默认仓库根。文件缺失或格式非法直接抛，
 * 不静默退化成空集（否则会把门禁/投影变绿）。
 */
export function readSecurityLedgers(repoRoot: string = REPO_ROOT): SecurityLedgers {
  const exceptionEntries = parseDependencyExceptions(
    fs.readFileSync(path.join(repoRoot, DEPENDENCY_EXCEPTIONS_FILE), 'utf8'),
  )
  const baselineFile = path.join(repoRoot, AUDIT_BASELINE_FILE)
  const baselinePresent = fs.existsSync(baselineFile)
  const baseline = baselinePresent ? parseBaseline(fs.readFileSync(baselineFile, 'utf8')) : []
  return {
    exceptionEntries,
    exceptionGhsas: extractExceptionGhsas(exceptionEntries),
    baseline,
    baselinePresent,
  }
}

/** TOML 基本字符串转义（reason 全是单行；只处理会破坏语法的 `\` / `"` / 换行） */
export function tomlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n')}"`
}

/**
 * 从真源生成 osv-scanner 配置（纯函数）：例外取 review-by，残余取生成日 + 90 天，按 GHSA 去重升序。
 * baseline reason 只陈述账本事实并指向 audit-baseline.json；不声称上游无补丁、不指手写残余注释。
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
        `已知残余，见 ${AUDIT_BASELINE_FILE}（${pkgs.sort().join(' / ')}）。` +
        `真实可达、尚未修复，不属于接受登记；到期后扫描复红，触发季度复核。`,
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
    '# 由 `pnpm walnut security:sync` 机械生成：',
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
    '# 兼容别名：`pnpm walnut security:reconcile --emit-osv-config`（委托本生成器）。',
    '# 不要手改本文件：改真源（dependency-exceptions.yaml / audit-baseline.json）后重跑生成器。',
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

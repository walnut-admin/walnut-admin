/**
 * `security:sync` —— 本地核心投影的**唯一写入入口**（离线、无 token、无网络）。
 *
 * 只重建 `osv-scanner.toml`：真源是 `dependency-exceptions.yaml` + `audit-baseline.json`，
 * 由 `security-policy.ts` 严格读取并构造。GitHub 的 Dependabot triage 规则是可选平台投影，
 * 不属于这里（仍由 `security:reconcile --emit-triage-rule` 单独维护）。
 *
 * 为什么不提供每日 `--check`：`effectiveUntil` 对残余条目按「生成日 + 90 天」计算，
 * 跨日重建会整体后移到期日；在把复核日期锚进真源之前，自动 check 会把日期漂移误报成内容漂移。
 */

import type { OsvConfig, SecurityLedgers } from './security-policy.ts'
import fs from 'node:fs'
import path from 'node:path'
import { PreconditionError } from '../lib/errors.ts'
import { out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'
import { AUDIT_BASELINE_FILE } from './audit-gate.ts'
import { todayIsoDate } from './dependency-exceptions.ts'
import { buildOsvConfig, OSV_CONFIG_FILE, readSecurityLedgers } from './security-policy.ts'

export interface SecuritySyncOptions {
  /** 生成日（YYYY-MM-DD）；缺省 UTC 今天。测试/复现时显式传入。 */
  generatedOn?: string
  /** 仓库根；缺省 REPO_ROOT。测试可注入临时目录。 */
  repoRoot?: string
  /** 已读取的账本；在线适配器委托本生成器时避免重复读盘。 */
  ledgers?: SecurityLedgers
}

export interface SecuritySyncResult {
  repoRoot: string
  generatedOn: string
  file: string
  config: OsvConfig
  exceptionCount: number
  baselineCount: number
  baselinePresent: boolean
}

/**
 * 重建并写入核心 OSV 投影（纯本地 I/O；不读取环境变量 token、不发起网络请求）。
 *
 * 没有 `write: false` / `--check` 形态：见文件头的 effectiveUntil 说明。
 */
export function syncSecurityProjections(options: SecuritySyncOptions = {}): SecuritySyncResult {
  const repoRoot = options.repoRoot ?? REPO_ROOT
  const generatedOn = options.generatedOn ?? todayIsoDate()
  const ledgers = options.ledgers ?? readSecurityLedgers(repoRoot)
  const config = buildOsvConfig(ledgers.exceptionEntries, ledgers.baseline, generatedOn)
  const file = path.join(repoRoot, OSV_CONFIG_FILE)
  fs.writeFileSync(file, config.text, 'utf8')
  return {
    repoRoot,
    generatedOn,
    file,
    config,
    exceptionCount: new Set(ledgers.exceptionEntries.map((entry) => entry.ghsa)).size,
    baselineCount: new Set(ledgers.baseline.map((entry) => entry.ghsa)).size,
    baselinePresent: ledgers.baselinePresent,
  }
}

/** 写入结果的统一人读输出（独立 CLI 与旧 `security:reconcile --emit-osv-config` 共用） */
export function printSecuritySyncSummary(result: SecuritySyncResult): void {
  out(
    `osv-scanner 配置已写入 ${OSV_CONFIG_FILE}（${result.config.entries.length} 条 [[IgnoredVulns]]）：${result.file}`,
  )
  out(
    `   来源：dependency-exceptions.yaml 例外登记 ${result.exceptionCount} 条 + 已知残余 ${result.baselineCount} 条；` +
      `另有 ${result.config.overrides.length} 条 OSV 数据质量例外（[[PackageOverrides]]，不是接受登记）；` +
      `生成日 ${result.config.generatedOn}，effectiveUntil ${result.config.effectiveUntil ?? '逐条标注（见条目）'}。`,
  )
  out(
    '到期后 OSV 扫描会重新报红，届时按文档站依赖安全章节的复核流程处理，' +
      '再重跑本命令续期；它不是 audit:check 的替代品。',
  )
}

/**
 * `pnpm walnut security:sync`（通过 `walnut-security-sync` bin 执行）。
 *
 * 只接受零参数：拼错/误加 `--check` 等旗标必须响亮失败，不能静默忽略；`--check` 在
 * effectiveUntil 生成日语义解决前刻意不提供。
 */
export function main(argv: readonly string[] = []): void {
  const [arg] = argv
  if (arg !== undefined) {
    throw new PreconditionError(
      `security:sync 不接受参数「${arg}」；用法：pnpm walnut security:sync（当前不提供 --check，` +
        'effectiveUntil 由生成日推导，跨日重建会漂移）。',
    )
  }
  const result = syncSecurityProjections()
  if (!result.baselinePresent) {
    out(
      `提示：audit 快照（${AUDIT_BASELINE_FILE}）尚未生成 —— OSV 投影目前只来自例外登记；` +
        '先跑 `pnpm walnut audit:baseline`，再重跑本命令。',
    )
  }
  printSecuritySyncSummary(result)
}

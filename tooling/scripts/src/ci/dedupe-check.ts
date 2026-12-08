/**
 * 锁文件去重卫生门禁：`pnpm dedupe --check` + **信息性**重复统计。
 *
 * ## 为什么需要这一段
 *
 * pnpm 12 的 `autoDedupe` 只在非 frozen 安装时合并兼容版本；CI 的
 * `pnpm install --frozen-lockfile` 不会主动 dedupe。一次手工 install / 升级就可能把旧副本
 * 悄悄带回来 —— 重复副本里可能带着已经修过的漏洞版本。`pnpm dedupe --check` 不写锁文件，
 * 有可去重项即非零退出，适合做推送前 / CI / 发版电池的卫生门禁。
 *
 * 它**不是安全门禁**：只能合并同 major、range 可交集的副本，不能替代升级 / 替换 / 补丁。
 *
 * ## 信息性重复统计
 *
 * 参考 OpenDigitalProductFactory 的预算思路，只读打印四个数：
 *
 * - **resolved components**：锁文件 `packages:` 段的条目数（name@version 对；
 *   peer context 共享同一份 tarball，不另算一个 component）；
 * - **duplicated names**：有多个解析版本的包名数；
 * - **excess instances**：重复版本多出来的副本数（`Σ(distinct versions - 1)`）；
 * - **multi-major names**：跨 major 的包名数。
 *
 * **严格阈值先不做**：刚 dedupe 过的锁没有历史基线，立刻设上限会把正常升级判红。等下一轮
 * lockfile maintenance 记录基线后，再按「增长即红」接预算（见下方 TODO）。
 *
 * ## 统计面
 *
 * `pnpm-lock.yaml` 是**两份 YAML 文档**：第一份是 packageManagerDependencies（pnpm 自己的
 * 平台包），第二份是 workspace 依赖图。取 `packages` 条目最多的那份 —— pnpm 自己的平台包
 * 不进重复预算，否则统计会跟着 pnpm 版本漂。
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseAllDocuments } from 'yaml'
import { ChildRunError, runArgs } from '../lib/child-run.ts'
import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { out } from '../lib/log.ts'
import { getPnpmBin } from '../lib/pnpm-launcher.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

export interface DedupeStats {
  /** 锁文件 `packages:` 段的条目数（name@version 对） */
  resolvedComponents: number
  /** 能解析出 semver 版本的包名数 */
  uniqueNames: number
  /** 有多个解析版本的包名数 */
  duplicatedNames: number
  /** 重复版本多出来的副本数：Σ(distinct versions - 1) */
  excessInstances: number
  /** 跨 major 的包名数 */
  multiMajorNames: number
}

/** 精确 semver（含 prerelease / build metadata）；`latest` / `file:` 一类不算解析版本 */
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Z.-]+)?(?:\+[0-9A-Z.-]+)?$/i

/**
 * 拆锁文件 `packages:` 的键（`name@version`）。
 *
 * 用**最后一个** `@` 切分：scoped 包名本身以 `@` 开头（`@babel/core@7.29.17`），最后一个
 * `@` 才是 name / version 的分界。版本必须像精确 semver，否则该键不参与重复统计（键本身
 * 仍算一个 resolved component）。
 */
export function parsePackageKey(key: string): { name: string; version: string } | null {
  const at = key.lastIndexOf('@')
  if (at <= 0) return null
  const name = key.slice(0, at)
  const version = key.slice(at + 1)
  if (name === '' || !SEMVER.test(version)) return null
  return { name, version }
}

/** 纯函数：从 `packages:` 键集合算四个重复指标（测试直接喂合成键） */
export function summarizeLockfilePackages(keys: Iterable<string>): DedupeStats {
  const versionsByName = new Map<string, Set<string>>()
  let resolvedComponents = 0
  for (const key of keys) {
    resolvedComponents++
    const parsed = parsePackageKey(key)
    if (parsed === null) continue
    let versions = versionsByName.get(parsed.name)
    if (versions === undefined) {
      versions = new Set()
      versionsByName.set(parsed.name, versions)
    }
    versions.add(parsed.version)
  }

  let duplicatedNames = 0
  let excessInstances = 0
  let multiMajorNames = 0
  for (const versions of versionsByName.values()) {
    if (versions.size <= 1) continue
    duplicatedNames++
    excessInstances += versions.size - 1
    const majors = new Set([...versions].map((version) => version.split('.')[0]))
    if (majors.size > 1) multiMajorNames++
  }

  return {
    resolvedComponents,
    uniqueNames: versionsByName.size,
    duplicatedNames,
    excessInstances,
    multiMajorNames,
  }
}

/**
 * 从 `pnpm-lock.yaml` 文本取 workspace 依赖图的 `packages:` 键。
 *
 * 多文档锁取 `packages` 条目最多的那份（见文件头「统计面」）；空 / 畸形文档返回空集，
 * 由 `pnpm dedupe --check` 自己报锁文件问题，本函数不抢它的失败口径。
 */
export function collectDedupeStats(lockfileText: string): DedupeStats {
  let docs: unknown[]
  try {
    docs = parseAllDocuments(lockfileText).map((doc) => doc.toJS() as unknown)
  } catch {
    // 畸形锁文件的失败口径归 `pnpm dedupe --check`（它会给出具体行号）；统计先退回全 0，
    // 不让本函数抢在 check 之前抛一个更难读的 YAML 错误。
    return summarizeLockfilePackages([])
  }
  let packageKeys: string[] = []
  for (const doc of docs) {
    if (typeof doc !== 'object' || doc === null) continue
    const packages = (doc as Record<string, unknown>).packages
    if (typeof packages !== 'object' || packages === null || Array.isArray(packages)) continue
    const keys = Object.keys(packages as Record<string, unknown>)
    if (keys.length > packageKeys.length) packageKeys = keys
  }
  return summarizeLockfilePackages(packageKeys)
}

/** 渲染信息性统计（纯函数，便于用例钉住字段与 TODO 口径） */
export function formatDedupeStats(stats: DedupeStats): string[] {
  return [
    '锁文件重复统计（信息性，不是门禁阈值）：',
    `  resolved components ${stats.resolvedComponents}；unique names ${stats.uniqueNames}；` +
      `duplicated names ${stats.duplicatedNames}；excess instances ${stats.excessInstances}；` +
      `multi-major names ${stats.multiMajorNames}`,
    // TODO(D3): 严格预算阈值待基线稳定后启用（增长即红）。刚 dedupe 过的锁没有历史基线，
    // 立刻设上限会把正常升级判红；现在只读打印，把数留给下一轮 lockfile maintenance 当基线。
    '  TODO：严格预算阈值待基线稳定后启用（增长即红）；现在只读打印，避免把正常升级判红。',
  ]
}

function printDedupeStats(stats: DedupeStats): void {
  for (const textLine of formatDedupeStats(stats)) out(textLine)
}

/**
 * 门禁主体：先打印信息性统计，再跑 `pnpm dedupe --check`。
 *
 * 退出码口径（由 `runCli` 统一映射）：
 * - 0：没有可去重项；
 * - 1：有可去重项（`pnpm dedupe` 即可清理）或 `--check` 解析失败；
 * - 2：锁文件 / pnpm 不可用（前置条件未满足）。
 */
export async function mainDedupeCheck(): Promise<void> {
  const lockfilePath = path.join(REPO_ROOT, 'pnpm-lock.yaml')
  let lockfileText: string
  try {
    lockfileText = readFileSync(lockfilePath, 'utf8')
  } catch {
    throw new PreconditionError(`读不到 ${lockfilePath}：先在本仓根跑一次 pnpm install`)
  }
  printDedupeStats(collectDedupeStats(lockfileText))

  const pnpmBin = getPnpmBin()
  try {
    await runArgs(pnpmBin, ['dedupe', '--check'], {
      cwd: REPO_ROOT,
      hint: '检查锁文件是否有可去重项（只读，不写 pnpm-lock.yaml）',
      budgetDefaultMs: 5 * 60_000,
      // 门禁输出已由执行器按需回放；心跳在成功路径上只会制造噪声
      heartbeatMs: 0,
    })
  } catch (error) {
    if (error instanceof ChildRunError && error.exitCode === 1) {
      throw new ViolationError(
        'pnpm dedupe --check 退出 1：锁文件有可去重项（或 --check 解析失败）。' +
          '先跑 `pnpm dedupe` 清理并提交 pnpm-lock.yaml；若是解析错误，按上面的输出修锁文件。',
      )
    }
    throw error
  }
}

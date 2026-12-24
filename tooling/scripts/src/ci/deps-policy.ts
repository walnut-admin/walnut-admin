/**
 * `deps:policy` —— 依赖供应链策略的静态防退化门禁（离线、只读）。
 *
 * 这些策略都是文本配置：`minimumReleaseAge` / `trustPolicy` / `blockExoticSubdeps` /
 * `strictDepBuilds` / `allowBuilds` / 例外清单 / `packageManager` 被手滑改松时，`audit:check`
 * 不会告诉你。规则：strict catalog + 显式冷却期 >= 1440 + no-downgrade + 禁止 trustLockfile；
 * 例外只许精确版本（exclude 另允许 pnpm 12.26+ 的受 scope 限制名称通配）且仍能在 lock 解析；
 * allowBuilds 的 true 只许逐版本批准；
 * packageManager 与 lock 的 packageManagerDependencies.pnpm.version 一致。
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parseAllDocuments, parse as parseYaml } from 'yaml'

import type { ExactSelector } from '../deps/spec.ts'
import { isExactVersion, parseExactSelector } from '../deps/spec.ts'
import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'
import { parseLockedVersions } from './check-catalog-lockstep.ts'

export const MIN_RELEASE_AGE_MINUTES = 1440

export interface PolicyFinding {
  rule: string
  detail: string
}

export interface DepsPolicyInput {
  workspace: Record<string, unknown>
  rootManifest: Record<string, unknown>
  lockfile: string
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/**
 * 从 lock 的两段式 YAML 里找 `importers['.'].packageManagerDependencies.pnpm.version`
 * （也接受顶层同名字段，兼容不同 pnpm 写法）。读不到返回 null —— 由调用方判违规，不静默放行。
 */
export function packageManagerVersionFromLock(lockfile: string): string | null {
  try {
    for (const document of parseAllDocuments(lockfile)) {
      const root = asRecord(document.toJS())
      if (root === null) continue
      const importers = asRecord(root.importers)
      const rootImporter = importers === null ? null : asRecord(importers['.'])
      const candidates = [
        rootImporter === null ? null : asRecord(rootImporter.packageManagerDependencies),
        asRecord(root.packageManagerDependencies),
      ]
      for (const candidate of candidates) {
        const pnpm = candidate === null ? null : asRecord(candidate.pnpm)
        if (pnpm !== null && typeof pnpm.version === 'string') return pnpm.version
      }
    }
  } catch {
    return null
  }
  return null
}

function checkExactExclusions(
  kind: 'release-age-exclude' | 'trust-policy-exclude',
  raw: unknown,
  lockedVersions: ReadonlyMap<string, ReadonlySet<string>>,
  findings: PolicyFinding[],
): void {
  if (raw === undefined) return
  if (!Array.isArray(raw)) {
    findings.push({
      rule: `${kind}-exact`,
      detail: `${kind} 必须是字符串数组（当前不是数组）。`,
    })
    return
  }
  for (const entry of raw) {
    if (typeof entry !== 'string' || entry.trim() === '') {
      findings.push({
        rule: `${kind}-exact`,
        detail: `${kind} 里有非字符串 / 空条目：${JSON.stringify(entry)}。`,
      })
      continue
    }
    const alternatives = entry
      .split('||')
      .map((part) => part.trim())
      .filter((part) => part !== '')
    if (alternatives.length === 0) {
      findings.push({ rule: `${kind}-exact`, detail: `${kind} 条目 \`${entry}\` 为空。` })
      continue
    }
    let previousName: string | null = null
    for (const selector of alternatives) {
      // pnpm 文档的 `pkg@1.0.0 || 2.0.0` 写法：`||` 后的裸版本沿用前一项的包名。
      const parsed: ExactSelector | null =
        parseExactSelector(selector, { allowScopedNamePattern: true }) ??
        (previousName !== null && isExactVersion(selector)
          ? { name: previousName, version: selector }
          : null)
      if (parsed === null) {
        findings.push({
          rule: `${kind}-exact`,
          detail:
            `${kind} 条目 \`${entry}\` 不是精确的 name@x.y.z，也不是受 scope 限制的 ` +
            '@scope/name-*@x.y.z（不允许无版本通配、范围、裸名或 parent>child）。',
        })
        continue
      }
      previousName = parsed.name
      const star = parsed.name.indexOf('*')
      const matched =
        star === -1
          ? lockedVersions.get(parsed.name)?.has(parsed.version) === true
          : (() => {
              const prefix = parsed.name.slice(0, star)
              const suffix = parsed.name.slice(star + 1)
              for (const [name, versions] of lockedVersions) {
                if (
                  name.startsWith(prefix) &&
                  name.endsWith(suffix) &&
                  versions.has(parsed.version)
                )
                  return true
              }
              return false
            })()
      if (!matched) {
        findings.push({
          rule: `${kind}-stale`,
          detail: `${kind} 条目 \`${selector}\` 在当前 pnpm-lock.yaml 已无解析版本 —— 删除这条陈旧豁免（不要扩大成包名）。`,
        })
      }
    }
  }
}

/** 纯函数：已解析的三份输入 → 发现列表（空数组 = 全部策略在位）。 */
export function checkDepsPolicy(input: DepsPolicyInput): PolicyFinding[] {
  const findings: PolicyFinding[] = []
  const add = (rule: string, detail: string): void => {
    findings.push({ rule, detail })
  }
  const workspace = input.workspace

  if (workspace.catalogMode !== 'strict')
    add(
      'catalog-mode',
      `pnpm-workspace.yaml 的 catalogMode 必须是 strict（当前 ${String(workspace.catalogMode)}）。`,
    )
  if (workspace.saveExact !== true)
    add('save-exact', 'pnpm-workspace.yaml 的 saveExact 必须是 true（外部依赖版本只写精确版本）。')
  if (
    typeof workspace.minimumReleaseAge !== 'number' ||
    !Number.isFinite(workspace.minimumReleaseAge) ||
    workspace.minimumReleaseAge < MIN_RELEASE_AGE_MINUTES
  )
    add(
      'release-age',
      `minimumReleaseAge 必须 >= ${MIN_RELEASE_AGE_MINUTES}（当前 ${String(workspace.minimumReleaseAge)}）；` +
        '这是新发布版本的冷却期，不能为了赶新版本把它关掉。',
    )
  if (workspace.minimumReleaseAgeStrict === false)
    add(
      'release-age-strict',
      'minimumReleaseAgeStrict 不能是 false（没有成熟版本时必须失败，不能回退到未满龄版本）。',
    )
  if (workspace.trustPolicy !== 'no-downgrade')
    add(
      'trust-policy',
      `trustPolicy 必须是 no-downgrade（当前 ${String(workspace.trustPolicy)}）。`,
    )
  if (workspace.blockExoticSubdeps !== true)
    add(
      'exotic-subdeps',
      'blockExoticSubdeps 必须是 true（传递依赖不允许 git / 直连 tarball 等异源）。',
    )
  if (workspace.strictDepBuilds !== true)
    add(
      'strict-dep-builds',
      'strictDepBuilds 必须是 true（新依赖带未批准的构建脚本时必须让安装失败，不能只告警后继续）。',
    )
  if (workspace.trustLockfile === true)
    add(
      'trust-lockfile',
      '不允许 trustLockfile: true —— 它会让 pnpm 跳过对 lockfile 的供应链策略重验证。',
    )
  if (workspace.dangerouslyAllowAllBuilds === true)
    add(
      'dangerously-allow-all-builds',
      '不允许 dangerouslyAllowAllBuilds: true —— 构建脚本必须逐包逐版本批准。',
    )

  let lockedVersions: Map<string, Set<string>>
  try {
    lockedVersions = parseLockedVersions(input.lockfile)
  } catch {
    add('lockfile-parse', 'pnpm-lock.yaml 无法解析出 packages: 段，无法做例外陈旧检查。')
    lockedVersions = new Map()
  }

  checkExactExclusions(
    'release-age-exclude',
    workspace.minimumReleaseAgeExclude,
    lockedVersions,
    findings,
  )
  checkExactExclusions(
    'trust-policy-exclude',
    workspace.trustPolicyExclude,
    lockedVersions,
    findings,
  )

  const allowBuilds = workspace.allowBuilds
  if (allowBuilds !== undefined) {
    const entries = asRecord(allowBuilds)
    if (entries === null) {
      add('allow-builds-shape', 'allowBuilds 必须是包名/selector 到 true|false 的映射。')
    } else {
      for (const [selector, allowed] of Object.entries(entries)) {
        if (allowed === true) {
          if (parseExactSelector(selector) === null)
            add(
              'allow-builds-exact',
              `allowBuilds 的 true 项必须带精确版本（\`${selector}\` 不是 <pkg>@<version>）；` +
                '逐版本批准才能在升级后重新评审构建脚本。',
            )
        } else if (allowed !== false) {
          add(
            'allow-builds-shape',
            `allowBuilds.\`${selector}\` 的值必须是 true 或 false（当前 ${String(allowed)}）。`,
          )
        }
      }
    }
  }

  const packageManager =
    typeof input.rootManifest.packageManager === 'string' ? input.rootManifest.packageManager : ''
  const pinned = /^pnpm@(.+)$/.exec(packageManager)?.[1]
  if (pinned === undefined || !isExactVersion(pinned)) {
    add(
      'package-manager-pin',
      `根 package.json 的 packageManager 必须是 pnpm@<exact-version>（当前 ${packageManager === '' ? '缺失' : packageManager}）。`,
    )
  } else {
    const lockVersion = packageManagerVersionFromLock(input.lockfile)
    if (lockVersion === null)
      add(
        'package-manager-pin',
        `pnpm-lock.yaml 里读不到 packageManagerDependencies.pnpm.version；它必须与 packageManager (${packageManager}) 锁步。`,
      )
    else if (lockVersion !== pinned)
      add(
        'package-manager-pin',
        `packageManager 是 ${packageManager}，但 lock 记录的 packageManagerDependencies.pnpm.version 是 ${lockVersion}；` +
          '升级 pnpm 时两者必须一起重建。',
      )
  }

  return findings
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/** 读工作区的三份文件 → 发现；缺文件 / 解析失败按 `precondition` 返回（不是静默通过）。 */
export function collectDepsPolicyFindings(cwd = REPO_ROOT): PolicyFinding[] {
  const workspaceText = readText(path.join(cwd, 'pnpm-workspace.yaml'))
  const rootText = readText(path.join(cwd, 'package.json'))
  const lockfile = readText(path.join(cwd, 'pnpm-lock.yaml'))
  const missing = [
    workspaceText === null ? 'pnpm-workspace.yaml' : null,
    rootText === null ? 'package.json' : null,
    lockfile === null ? 'pnpm-lock.yaml' : null,
  ].filter((value): value is string => value !== null)
  if (missing.length > 0 || workspaceText === null || rootText === null || lockfile === null)
    return [
      {
        rule: 'precondition',
        detail: `读不到 ${missing.join(' / ')}（先确认在仓库根且依赖已安装）。`,
      },
    ]

  let workspace: unknown
  let rootManifest: unknown
  try {
    workspace = parseYaml(workspaceText)
    rootManifest = JSON.parse(rootText) as unknown
  } catch (error) {
    return [
      {
        rule: 'precondition',
        detail: `解析 pnpm-workspace.yaml / package.json 失败：${error instanceof Error ? error.message : String(error)}`,
      },
    ]
  }
  const workspaceRecord = asRecord(workspace)
  const rootRecord = asRecord(rootManifest)
  if (workspaceRecord === null || rootRecord === null)
    return [{ rule: 'precondition', detail: 'pnpm-workspace.yaml / package.json 的顶层不是映射。' }]
  return checkDepsPolicy({ workspace: workspaceRecord, rootManifest: rootRecord, lockfile })
}

export const DEPS_POLICY_USAGE = [
  '用法：pnpm walnut deps:policy',
  '  离线只读检查 pnpm 供应链策略与例外卫生；不需要网络 / token / 环境变量。',
  '  失败时按 [rule] 打印每条违规；修完配置后重跑即可（不会自动改任何文件）。',
].join('\n')

export function main(argv: readonly string[] = process.argv.slice(2), cwd = REPO_ROOT): void {
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    out(DEPS_POLICY_USAGE)
    return
  }
  if (argv.length > 0)
    throw new PreconditionError(`deps:policy 不接受参数；用法见 --help。收到：${argv.join(' ')}`)

  const findings = collectDepsPolicyFindings(cwd)
  const precondition = findings.filter((item) => item.rule === 'precondition')
  if (precondition.length > 0)
    throw new PreconditionError(precondition.map((item) => item.detail).join('\n'))

  if (findings.length === 0) {
    line(
      'ok',
      '依赖供应链策略正常：strict catalog / 冷却期 / trustPolicy / blockExoticSubdeps / strictDepBuilds / ' +
        '例外精确且仍解析 / allowBuilds 逐版本 / packageManager 锁步。',
    )
    return
  }

  lineErr(
    'violation',
    `依赖供应链策略有 ${findings.length} 处违规 —— 这些设置会被无声放松，必须修回：\n`,
  )
  for (const item of findings) err(`  [${item.rule}] ${item.detail}`)
  err(
    '\n修法：按上面 rule 改 pnpm-workspace.yaml / 根 package.json 后重跑 `pnpm walnut deps:policy`。',
  )
  throw new ViolationError(`deps:policy 命中 ${findings.length} 条违规（明细见上）`)
}

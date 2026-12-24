/**
 * `pnpm walnut deps` —— 外部依赖新增 / 升级的单一本地入口（只做编排，不重写 pnpm 与门禁）。
 *
 * add 走 `pnpm add --save-catalog --save-exact`；upgrade 只改 catalog 的精确版本行后 `pnpm install`。
 * 调用前快照 workspace yaml / 目标 manifest / lockfile：年龄或 trustPolicy 失败回滚；构建脚本失败
 * （ERR_PNPM_IGNORED_BUILDS）保留写入供人按 allowBuilds 逐版本批准。成功后自动跑 `VERIFY_STEPS`。
 * 绝不自动加例外 / override / audit-baseline，绝不自动取 latest。运行面可注入，单测零真实 pnpm。
 */

import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parse as parseYaml } from 'yaml'

import type { PackageManifest } from '../lib/workspace.ts'
import { parseDeclaredCatalog, parseDeclaredOverrides } from '../ci/check-catalog-lockstep.ts'
import { ChildRunError, runArgs } from '../lib/child-run.ts'
import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { err, out, writeOut } from '../lib/log.ts'
import { getPnpmBin } from '../lib/pnpm-launcher.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'
import { workspacePackages } from '../lib/workspace.ts'
import { parseDepsArgs, usageText } from './args.ts'
import { setCatalogVersion, setSameNameOverrideVersion } from './catalog-edit.ts'
import { isExactVersion } from './spec.ts'

export interface PnpmResult {
  code: number
  output: string
}

export interface DepsTarget {
  name: string
  dir: string
  manifest: PackageManifest
}

/** 入口的可注入运行面：生产 = fs + pnpm 子进程；单测 = 内存 fake。 */
export interface DepsRuntime {
  cwd: string
  readFile: (relPath: string) => string | null
  writeFile: (relPath: string, content: string) => void
  runPnpm: (args: readonly string[]) => Promise<PnpmResult>
  log: (text: string) => void
  error: (text: string) => void
  targets: readonly DepsTarget[]
}

interface Snapshot {
  path: string
  content: string | null
}

export interface AddRequest {
  name: string
  version: string
  to: string
  dev: boolean
}

/** 只拼 argv；真实行为由 pnpm 12.30.1 临时工作区验证过（add --save-catalog / root -w / --filter）。 */
export function buildAddArgs(request: AddRequest): string[] {
  const devFlag = request.dev ? ['-D'] : []
  const spec = `${request.name}@${request.version}`
  if (request.to === 'root')
    return ['add', '-w', '--save-catalog', '--save-exact', ...devFlag, spec]
  return ['add', '--save-catalog', '--save-exact', ...devFlag, '--filter', request.to, spec]
}

export type PnpmFailureKind = 'build-scripts' | 'release-age' | 'trust-policy' | 'other'

/** 从 pnpm 输出里认失败类别（错误码是 pnpm 的稳定面；不靠中文文案）。 */
export function classifyPnpmFailure(output: string): PnpmFailureKind {
  if (output.includes('ERR_PNPM_IGNORED_BUILDS')) return 'build-scripts'
  if (
    output.includes('ERR_PNPM_NO_MATURE_MATCHING_VERSION') ||
    output.includes('ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION')
  )
    return 'release-age'
  if (output.includes('ERR_PNPM_TRUST_DOWNGRADE')) return 'trust-policy'
  return 'other'
}

export function pnpmErrorCode(output: string): string | null {
  return /\bERR_PNPM_[A-Z0-9_]+\b/.exec(output)?.[0] ?? null
}

export interface VerifyStep {
  label: string
  args: readonly string[]
}

/** 与 prepush 的依赖段 / CI quality 的依赖步骤同序：策略 → 锁步 → 一致性 → 去重 → 审计。 */
export const VERIFY_STEPS: readonly VerifyStep[] = [
  { label: '依赖供应链策略（deps:policy）', args: ['walnut', 'deps:policy'] },
  {
    label: '工作区 catalog ↔ 锁文件锁步（lint:lockfile --worktree）',
    args: ['exec', 'walnut-check-catalog-lockstep', '--worktree'],
  },
  { label: '依赖一致性（syncpack:lint）', args: ['walnut', 'syncpack:lint'] },
  { label: '锁文件去重卫生（dedupe:check）', args: ['walnut', 'dedupe:check'] },
  { label: '依赖审计快照（audit:check）', args: ['walnut', 'audit:check'] },
]

function mustRead(runtime: DepsRuntime, relPath: string): string {
  const text = runtime.readFile(relPath)
  if (text === null)
    throw new PreconditionError(`读不到 ${relPath}；请在仓库根运行，并确认依赖已安装。`)
  return text
}

function parseWorkspaceRecord(text: string): Record<string, unknown> {
  try {
    const parsed = parseYaml(text) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      throw new Error('顶层不是映射')
    return parsed as Record<string, unknown>
  } catch (error) {
    throw new PreconditionError(
      `pnpm-workspace.yaml 解析失败：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

function parseManifest(text: string, label: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      throw new Error('顶层不是对象')
    return parsed as Record<string, unknown>
  } catch (error) {
    throw new PreconditionError(
      `${label} 解析失败：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
] as const

function declaredField(manifest: Record<string, unknown>, name: string): string | null {
  for (const field of DEPENDENCY_FIELDS) {
    const deps = manifest[field]
    if (
      typeof deps === 'object' &&
      deps !== null &&
      !Array.isArray(deps) &&
      Object.hasOwn(deps, name)
    )
      return field
  }
  return null
}

function resolveTarget(runtime: DepsRuntime, to: string): { manifestPath: string; label: string } {
  if (to === 'root') return { manifestPath: 'package.json', label: 'root (package.json)' }
  const target = runtime.targets.find((item) => item.name === to)
  if (target === undefined) {
    const known = runtime.targets.map((item) => item.name).join(', ')
    throw new PreconditionError(
      `未知 workspace 包 \`${to}\`。可用：root、${known === '' ? '（当前未解析到 workspace 包）' : known}`,
    )
  }
  return { manifestPath: `${target.dir}/package.json`, label: `${to} (${target.dir}/package.json)` }
}

function takeSnapshots(runtime: DepsRuntime, paths: readonly string[]): Snapshot[] {
  return paths.map((filePath) => ({ path: filePath, content: runtime.readFile(filePath) }))
}

function restoreSnapshots(runtime: DepsRuntime, snapshots: readonly Snapshot[]): void {
  for (const snapshot of snapshots) {
    if (snapshot.content !== null) runtime.writeFile(snapshot.path, snapshot.content)
  }
}

/**
 * pnpm 失败后的统一出口。
 *
 * `ERR_PNPM_IGNORED_BUILDS` 时保留 pnpm 已经写入的状态（catalog / manifest / lock 与 node_modules），
 * 因为它需要人按 allowBuilds 逐版本批准；其余类别回滚本次入口触达的三份文件。
 */
function failAfterPnpm(
  runtime: DepsRuntime,
  snapshots: readonly Snapshot[],
  result: PnpmResult,
  requestLabel: string,
): never {
  const kind = classifyPnpmFailure(result.output)
  const code = pnpmErrorCode(result.output)
  runtime.error(`\n[deps] pnpm 失败：${requestLabel}${code === null ? '' : `（${code}）`}`)

  if (kind === 'build-scripts') {
    runtime.error('新依赖带尚未批准的构建脚本：保留本次写入，等待人工逐版本决定 allowBuilds。')
    runtime.error('  查看：pnpm ignored-builds')
    runtime.error(
      '  在 pnpm-workspace.yaml 的 allowBuilds 里写 `<pkg>@<exact-version>: false`（默认拒绝；' +
        '只有确认构建必需且审过脚本才写 true），再跑 pnpm install，然后 pnpm walnut deps verify。',
    )
    throw new ViolationError(`依赖构建脚本待批准：${requestLabel}`)
  }

  restoreSnapshots(runtime, snapshots)
  runtime.error('已回滚本次对 pnpm-workspace.yaml / 目标 manifest / pnpm-lock.yaml 的写入。')

  if (kind === 'release-age') {
    runtime.error(
      '该版本尚未满 minimumReleaseAge（24h）：等版本满龄后重跑同一命令；' +
        '不得自动向 minimumReleaseAgeExclude 写豁免。若确需立即升级，按治理页人工写明精确版本 + 理由 + review-by 后再跑。',
    )
  } else if (kind === 'trust-policy') {
    runtime.error(
      'trustPolicy（no-downgrade）拒绝该版本：先核实发布者 / provenance 变化；' +
        '只有人工确认后才写精确的 trustPolicyExclude（带理由），不得自动加或改成包名通配。',
    )
  } else {
    runtime.error(
      '请检查上面的 pnpm 输出（可能原因：版本不存在、网络、catalog 冲突、预检未覆盖的配置限制）。',
    )
  }
  throw new ViolationError(`依赖变更失败：${requestLabel}`)
}

async function runVerify(runtime: DepsRuntime): Promise<void> {
  for (const step of VERIFY_STEPS) {
    runtime.log(`\n[deps verify] ${step.label}`)
    const result = await runtime.runPnpm(step.args)
    if (result.code !== 0) {
      runtime.error(
        `依赖验证失败：${step.label}（pnpm ${step.args.join(' ')}，退出码 ${result.code}）。` +
          '变更保留在工作区，按上面的失败输出处置；不要为了让门禁变绿而自动加例外。',
      )
      throw new ViolationError(`依赖验证失败：${step.label}`)
    }
  }
  runtime.log(
    '\n[deps verify] 依赖切片全部通过（deps:policy / 工作区锁步 / syncpack / dedupe / audit）。',
  )
}

function printNextSteps(runtime: DepsRuntime, command: 'add' | 'upgrade'): void {
  runtime.log(
    [
      '',
      `deps ${command} 完成；下一步由人完成：`,
      '  1. 审阅 git diff：依赖声明（pnpm-workspace.yaml 的 catalog 行 / 同名 override）与 pnpm-lock.yaml 必须成对；不要手改 lockfile。',
      '  2. 定向验证受影响的 consumer：lint / types:check / test / build，运行时依赖补真实路径冒烟。',
      '  3. 跑 pnpm walnut prepush；提交后由 CI 的同一组本地命令复核。',
      '  4. 若 audit:check 命中新增告警：按 dependency-security 三档决策树处置；绝不自动写 audit-baseline / 例外 / override。',
    ].join('\n'),
  )
}

async function verifyAfterChange(runtime: DepsRuntime): Promise<void> {
  runtime.log('\n自动运行依赖切片验证（任何一项失败都意味着变更还不能提交）：')
  await runVerify(runtime)
}

async function runAdd(
  args: Extract<ReturnType<typeof parseDepsArgs>, { kind: 'add' }>,
  runtime: DepsRuntime,
): Promise<void> {
  const workspaceText = mustRead(runtime, 'pnpm-workspace.yaml')
  parseWorkspaceRecord(workspaceText)
  const catalog = parseDeclaredCatalog(workspaceText)
  const overrides = parseDeclaredOverrides(workspaceText)

  const target = resolveTarget(runtime, args.to)
  const manifest = parseManifest(mustRead(runtime, target.manifestPath), target.manifestPath)
  const field = declaredField(manifest, args.name)
  if (field !== null)
    throw new PreconditionError(
      `${args.name} 已在 ${target.manifestPath} 的 ${field} 声明；升级请用 ` +
        `pnpm walnut deps upgrade ${args.name}@<exact-version>（或先从 manifest 移除）。`,
    )

  const existing = catalog.get(args.name)
  if (existing !== undefined && existing !== args.version)
    throw new PreconditionError(
      `catalog 已锁定 ${args.name}@${existing}（请求 ${args.version}）；共享版本升级请用 ` +
        `pnpm walnut deps upgrade ${args.name}@${args.version}。`,
    )
  const overrideValue = overrides.get(args.name)
  if (overrideValue !== undefined && overrideValue !== args.version)
    throw new PreconditionError(
      `\`${args.name}\` 被同名 override 固定为 ${overrideValue}，直接声明不会按请求版本解析；` +
        '请先按 override 治理流程处理。',
    )

  const snapshots = takeSnapshots(runtime, [
    'pnpm-workspace.yaml',
    target.manifestPath,
    'pnpm-lock.yaml',
  ])
  runtime.log(
    `\n[deps add] ${args.name}@${args.version} → ${target.label}` +
      `（${args.dev ? 'devDependencies' : 'dependencies'}）`,
  )
  const result = await runtime.runPnpm(
    buildAddArgs({ name: args.name, version: args.version, to: args.to, dev: args.dev }),
  )
  if (result.code !== 0)
    failAfterPnpm(runtime, snapshots, result, `add ${args.name}@${args.version}`)

  runtime.log(`[deps add] 已写入 catalog / ${target.manifestPath} / pnpm-lock.yaml。`)
  await verifyAfterChange(runtime)
  printNextSteps(runtime, 'add')
}

async function runUpgrade(
  args: Extract<ReturnType<typeof parseDepsArgs>, { kind: 'upgrade' }>,
  runtime: DepsRuntime,
): Promise<void> {
  const workspaceText = mustRead(runtime, 'pnpm-workspace.yaml')
  parseWorkspaceRecord(workspaceText)
  const catalog = parseDeclaredCatalog(workspaceText)
  const overrides = parseDeclaredOverrides(workspaceText)

  const oldVersion = catalog.get(args.name)
  if (oldVersion === undefined)
    throw new PreconditionError(
      `catalog 里没有 \`${args.name}\`；新增依赖用 deps add，带 scoped override 的包按 override 流程人工处理。`,
    )
  if (!isExactVersion(oldVersion))
    throw new PreconditionError(
      `catalog.${args.name} 当前值 \`${oldVersion}\` 不是普通精确版本（如 npm: 别名）；请按手动流程处理。`,
    )
  if (oldVersion === args.version)
    throw new PreconditionError(`catalog.${args.name} 已经是 ${args.version}，无需升级。`)

  const overrideValue = overrides.get(args.name)
  if (overrideValue !== undefined && overrideValue !== oldVersion)
    throw new PreconditionError(
      `同名 override 把 \`${args.name}\` 固定在 ${overrideValue}（catalog 是 ${oldVersion}）；` +
        '只改 catalog 不会生效，请按 override 治理流程人工处理。',
    )

  let nextWorkspace = setCatalogVersion(workspaceText, args.name, args.version)
  if (overrideValue !== undefined)
    nextWorkspace = setSameNameOverrideVersion(nextWorkspace, args.name, args.version)

  const snapshots = takeSnapshots(runtime, ['pnpm-workspace.yaml', 'pnpm-lock.yaml'])
  runtime.writeFile('pnpm-workspace.yaml', nextWorkspace)
  runtime.log(
    `\n[deps upgrade] ${args.name}: ${oldVersion} → ${args.version}${overrideValue === undefined ? '' : '（catalog + 同名 override 一起改）'}`,
  )
  const result = await runtime.runPnpm(['install', '--no-frozen-lockfile'])
  if (result.code !== 0)
    failAfterPnpm(runtime, snapshots, result, `upgrade ${args.name}@${args.version}`)

  runtime.log('[deps upgrade] 已重算 pnpm-lock.yaml。')
  await verifyAfterChange(runtime)
  printNextSteps(runtime, 'upgrade')
}

export async function runDeps(
  argv: readonly string[],
  runtime: DepsRuntime = createDepsRuntime(),
): Promise<void> {
  const args = parseDepsArgs(argv)
  if (args.kind === 'help') {
    runtime.log(usageText())
    return
  }
  if (args.kind === 'verify') {
    await runVerify(runtime)
    return
  }
  if (args.kind === 'add') {
    await runAdd(args, runtime)
    return
  }
  await runUpgrade(args, runtime)
}

async function runPnpmCapture(cwd: string, args: readonly string[]): Promise<PnpmResult> {
  let output = ''
  try {
    await runArgs(getPnpmBin(), [...args], {
      cwd,
      heartbeatMs: 0,
      budgetDefaultMs: 20 * 60_000,
      output: {
        write: (text) => {
          output += text
          writeOut(text, false)
        },
      },
    })
    return { code: 0, output }
  } catch (error) {
    if (error instanceof ChildRunError)
      return { code: error.exitCode, output: output === '' ? error.message : output }
    throw error
  }
}

export function createDepsRuntime(root = REPO_ROOT): DepsRuntime {
  return {
    cwd: root,
    readFile(relPath) {
      try {
        return readFileSync(path.join(root, relPath), 'utf8')
      } catch {
        return null
      }
    },
    writeFile(relPath, content) {
      writeFileSync(path.join(root, relPath), content, 'utf8')
    },
    runPnpm: (args) => runPnpmCapture(root, args),
    log: (text) => out(text),
    error: (text) => err(text),
    targets: workspacePackages()
      .filter((pkg) => pkg.manifest.name !== undefined)
      .map((pkg) => ({ name: pkg.manifest.name!, dir: pkg.dir, manifest: pkg.manifest })),
  }
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  await runDeps(argv)
}

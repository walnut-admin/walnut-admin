/**
 * 提交 → 包归属，以及 workspace / fixed 组的机械审计。
 *
 * 本仓是单一 fixed 组，归属到哪个包不影响版本号 —— 真正决定的是「这条提交要不要产生
 * 意图」。归属按优先级：路径最长前缀 → commit scope 查表 → 不产生意图（基础设施 scope、
 * 未在册 scope、只动仓库级文件）。最后一档是刻意设计：凡真动了某个包的文件，路径就会命中。
 */

import type { ParsedCommit } from './commit-intent.ts'
import fs from 'node:fs'
import path from 'node:path'
import { PreconditionError } from '@walnut/scripts/lib/errors'
import { lsFilesWithUntracked } from '@walnut/scripts/lib/git'
import { REPO_ROOT } from '@walnut/scripts/lib/repo-root'
import { isWorkspacePackageDir } from '@walnut/scripts/lib/workspace'
import { parse as parseYaml } from 'yaml'
import { BUMP_MAP } from './commit-intent.ts'

/**
 * commit scope（括号内的名字）→ workspace 包名。与 commitlint 的包名段同口径。
 * 每个值都必须是真实存在的 workspace 包：指向已删除的包会让 scope 兜底写出幽灵版本
 * 意图。`attribution.test.ts` 用 `workspacePackages()` 反过来钉住这条不变量。
 * 导出仅为让那条不变量可测。
 */
export const SCOPE_TO_PACKAGE: Record<string, string> = {
  // apps
  admin: '@walnut/admin',
  server: '@walnut/server',
  docs: '@walnut/docs',
  // platform-any
  utils: '@walnut/utils',
  contract: '@walnut/contract',
  types: '@walnut/types',
  // 请求签名 SDK 在 SDK 目录组容器 `packages/platform-any/sdk/sign` 下；归属由路径最长前缀命中，
  // 这条 scope 兜底只给「改了 manifest 之外的仓库级文件但写了 sign-sdk scope」用。
  'sign-sdk': '@walnut/sign-sdk',
  // 无状态密码学机制 SDK（packages/platform-any/sdk/crypto → @walnut/crypto-sdk）。
  'crypto-sdk': '@walnut/crypto-sdk',
  // 认证 / 会话编排 SDK（packages/platform-any/sdk/auth → @walnut/auth-sdk）。
  'auth-sdk': '@walnut/auth-sdk',
  // 本地加密存储 SDK（packages/platform-any/sdk/storage → @walnut/storage-sdk）。
  'storage-sdk': '@walnut/storage-sdk',
  // 会话 P-256 密钥生命周期 / v3 请求签名 SDK（packages/platform-any/sdk/session-key → @walnut/session-key-sdk）。
  'session-key-sdk': '@walnut/session-key-sdk',
  // 设备身份核心 SDK（packages/platform-any/sdk/device → @walnut/device-identity-sdk）。
  'device-identity-sdk': '@walnut/device-identity-sdk',
  // business（packages/business/request → @walnut/request；路径归属由最长前缀命中，这条兜底）
  request: '@walnut/request',
  // business（packages/business/error-presentation → @walnut/error-presentation；错误码表现策略表）
  'error-presentation': '@walnut/error-presentation',
  // platform-web
  client: '@walnut/client',
  http: '@walnut/http',
  // tooling
  'eslint-config': '@walnut/eslint-config',
  'commitlint-config': '@walnut/commitlint-config',
  // 这里**刻意没有** `'tooling'` 这一条：`tooling` 是 commitlint 允许的 scope，但仓里没有
  // 同名包 —— 工具链各包要么有自己的 scope（eslint-config / commitlint-config），要么只按**路径**
  // 归属（tsconfig / vitest-config / scripts / release）。它归入下面的 NON_PACKAGE_SCOPES。
}

/**
 * 基础设施 scope：**刻意不归因**。
 *
 * 它们改的是仓库/部署本身，不是某个包；把它们算进来会让「改一行 CI 脚本」带动整个产品 minor。
 * 与 `@walnut/commitlint-config` 的 SCOPES 后半段一致（`release` 只用于发版记账提交
 * `chore(release): vX.Y.Z`，那种提交的 type 是 chore，本来就不会发版）。
 */
const INFRA_SCOPES: readonly string[] = ['docker', 'deploy', 'pnpm', 'release']

/**
 * 「在册但不是包」的 scope：commitlint 白名单允许，但仓库里没有同名包 ⇒ 同样不产生意图。
 *
 * `tooling` 是工具链改动的兜底 scope。真正改了工具链包目录的提交由**路径**归属到具体包，
 * 根本走不到 scope 兜底；只有「scope 写 tooling、却没动任何包目录」（例如只改根 `turbo.json`）才会
 * 落到这里 —— 那种提交不该带动产品版本号，与基础设施 scope 同理。
 */
const NON_PACKAGE_SCOPES: readonly string[] = [...INFRA_SCOPES, 'tooling']

export interface WorkspacePackage {
  /** 仓库相对目录，例如 `apps/admin` */
  dir: string
  name: string
  version: string | null
}

/**
 * 枚举 workspace 包 —— 从盘上现算（跟踪面 ∪ 未跟踪但未被忽略），不维护手写清单。
 * 走 git 能自动排除 node_modules / dist；带 `--others` 是因为新增包未提交时也要算进
 * fixed 组，否则审计会报假警。git 跑不动时抛错而不是返回空集：把「扫描面未知」静默
 * 收敛成「没有包」会让发版以为自己在一个空仓库里工作。
 */
export function workspacePackages(): WorkspacePackage[] {
  const packages: WorkspacePackage[] = []
  for (const file of lsFilesWithUntracked('*package.json')) {
    const dir = path.posix.dirname(file)
    if (!isWorkspacePackageDir(dir)) continue
    const absolute = path.join(REPO_ROOT, file)
    // 被跟踪但盘上已不存在 = 删除还没进提交（`git ls-files` 只看索引）。
    // 这是**合法**的过渡状态（改名/删包之后、提交之前），跳过而不是抛错 ——
    // 真正的「组里有、工作区没有」由 auditFixedGroup() 的 unknown 集在提交后拦。
    if (!fs.existsSync(absolute)) continue
    try {
      const manifest = JSON.parse(fs.readFileSync(absolute, 'utf8')) as {
        name?: string
        version?: string
      }
      if (!manifest.name) continue
      packages.push({ dir, name: manifest.name, version: manifest.version ?? null })
    } catch (error: any) {
      throw new PreconditionError(`读不动 workspace 清单 ${file}：${error?.message ?? error}`)
    }
  }
  return packages.sort((a, b) => a.dir.localeCompare(b.dir))
}

/** 该 workspace 包是否有版本号（= 该被 fixed 组覆盖的那些） */
export function versionedPackages(
  packages: WorkspacePackage[] = workspacePackages(),
): WorkspacePackage[] {
  return packages.filter((pkg) => pkg.version !== null)
}

export interface WorkspaceVersioningConfig {
  fixed: string[][]
  changelogStorage: string | null
}

/**
 * 读 `pnpm-workspace.yaml` 的 `versioning` 段 —— 版本策略的**唯一真源**。
 *
 * 解析不出 `versioning.fixed` 即抛前置条件错：本仓的发版编排整套都建立在这段配置上，
 * 读不到就不该继续（而不是退化成一个「没有 fixed 组」的假象）。
 */
export function readVersioningConfig(): WorkspaceVersioningConfig {
  const configPath = path.join(REPO_ROOT, 'pnpm-workspace.yaml')
  let raw: string
  try {
    raw = fs.readFileSync(configPath, 'utf8')
  } catch (error: any) {
    throw new PreconditionError(
      `读不到 pnpm-workspace.yaml（${configPath}）：${error?.message ?? error}`,
    )
  }
  let parsed: any
  try {
    parsed = parseYaml(raw)
  } catch (error: any) {
    throw new PreconditionError(`pnpm-workspace.yaml 不是合法 YAML：${error?.message ?? error}`)
  }
  const versioning = parsed?.versioning
  if (!versioning || typeof versioning !== 'object')
    throw new PreconditionError(
      'pnpm-workspace.yaml 里没有 versioning 段 —— 本仓的版本策略以它为唯一真源',
    )
  const fixed = Array.isArray(versioning.fixed) ? versioning.fixed : []
  if (fixed.length === 0)
    throw new PreconditionError(
      'pnpm-workspace.yaml 的 versioning.fixed 为空 —— 发版编排依赖它做整组锁步',
    )
  return {
    fixed: fixed.map((group: unknown) =>
      Array.isArray(group) ? group.map(String) : [String(group)],
    ),
    changelogStorage: versioning?.changelog?.storage ?? null,
  }
}

export interface FixedGroupAudit {
  /** 有版本号却不在任何 fixed 组里的包（漏登记） */
  missing: string[]
  /** 在 fixed 组里但工作区不存在（改了包名/删了包没同步） */
  unknown: string[]
  /** fixed 组里的包名重复出现 */
  duplicated: string[]
}

/**
 * 机械审计 fixed 组与实际 workspace 的一致性：`versioning.fixed` 是手写清单，新增 /
 * 改名包最容易漏改。`pnpm change check` 只校验组内版本锁步，不校验是否所有包都在组内 ——
 * 漏登记的包会安静地脱离锁步，直到发版打出对不上的 tag。
 */
export function auditFixedGroup(
  packages: WorkspacePackage[] = versionedPackages(),
): FixedGroupAudit {
  const members = readVersioningConfig().fixed.flat()
  const memberSet = new Set(members)
  const seen = new Set<string>()
  const duplicated: string[] = []
  for (const name of members) {
    if (seen.has(name)) duplicated.push(name)
    seen.add(name)
  }
  const workspace = new Set(packages.map((pkg) => pkg.name))
  return {
    missing: packages
      .map((pkg) => pkg.name)
      .filter((name) => !memberSet.has(name))
      .sort(),
    unknown: [...memberSet].filter((name) => !workspace.has(name)).sort(),
    duplicated: [...new Set(duplicated)].sort(),
  }
}

export interface AttributionContext {
  /** 目录 → 包名（包含嵌套包；调用方一次构建、多次复用） */
  dirIndex: WorkspacePackage[]
}

/**
 * 基建提交的**载体包**：只动仓库级 / 基础设施文件的提交，意图挂在真实包 `@walnut/scripts` 上。
 *
 * 自造桶名会被 pnpm 拒（`ERR_PNPM_VERSIONING_UNKNOWN_PACKAGE`）；固定组下挂给谁不影响
 * 版本号，只决定意图记在哪个包的账上。它拥有 CI / 门禁 / 构建脚本，与基建改动职责最近。
 * 基建也是交付物：按 type 规则参与升级，否则发版构建的修复会永远合不进去。
 * 仍不产生意图的只有空提交与 skip 类型（docs / chore / style / test / build / ci）。
 */
export const INFRA_CARRIER = '@walnut/scripts'

export function buildAttributionContext(
  packages: WorkspacePackage[] = workspacePackages(),
): AttributionContext {
  return { dirIndex: packages }
}

/**
 * 归属一条提交。返回要写进意图的包名清单（去重、稳定序）；返回 `null` = **不产生意图**。
 *
 * 路径优先用的是「最长前缀」：`tooling/scripts` 会比 `tooling` 先命中
 * （后者不是包目录，所以这条现在只是防御性写法）。
 */
export function attributeCommit(
  parsed: ParsedCommit,
  files: string[],
  context: AttributionContext,
): string[] | null {
  // ① 路径优先
  const byPath = new Set<string>()
  for (const file of files) {
    let best: WorkspacePackage | null = null
    for (const pkg of context.dirIndex) {
      if (!file.startsWith(`${pkg.dir}/`)) continue
      if (best === null || pkg.dir.length > best.dir.length) best = pkg
    }
    if (best) byPath.add(best.name)
  }
  if (byPath.size > 0) return [...byPath].sort()

  // ② scope 兜底（仅当路径一个包都没命中）
  const scope = parsed.scope
  if (scope !== null && !NON_PACKAGE_SCOPES.includes(scope)) {
    const scoped = SCOPE_TO_PACKAGE[scope]
    if (scoped) return [scoped]
  }

  // ③ 基建提交挂到载体包（见 `INFRA_CARRIER`：pnpm 只接受本 workspace 的真实包名）
  if (files.length > 0) return [INFRA_CARRIER]

  return null
}

/** 诊断用：这条提交被谁挡住了（`--status` 与日志里解释「为什么没有意图」） */
export function describeAttributionSkip(parsed: ParsedCommit, files: string[]): string {
  if (files.length === 0) return '空改动（没有改任何文件）'
  if (parsed.type !== null && BUMP_MAP[parsed.type] === 'skip')
    return `类型 ${parsed.type} 按约定不进 changelog / 不升级版本（见 commit-intent.ts 的 BUMP_MAP）`
  return `无归属（本应挂到载体包 ${INFRA_CARRIER}）`
}

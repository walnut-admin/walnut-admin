/**
 * `pnpm walnut contract:coverage` —— spec 路由覆盖率门禁（controller 路由 ↔ `apps/server/openapi.json`），
 * C12 从 server 的 `apps/api/test/architecture/openapi-route-coverage.drift.spec.ts` 迁入。
 *
 * 分工（与 `contract-routes` 互补，不重叠）：
 * - route parity 管「controller 路由 ↔ `@walnut/contract` 路由常量」；
 * - 本守卫管「controller 路由 ↔ 文档」：扫描出的**每条**路由（含 `WalnutCrudDecorators`
 *   展开的 list / create / read / update / delete / deleteMany）都必须出现在 openapi.json
 *   的 `paths` 里。
 *
 * 为什么需要它：openapi.json 是前端类型（`@walnut/api-types`）的真源，但「新增 controller
 * 路由忘了写 swagger 装饰器 / 用了 `@ApiExcludeEndpoint` / 路由形态是 swagger 反射不到的
 * 计算式」全都会让端点从文档里静默消失 —— 前端拿不到类型、e2e 桥也拿不到。prepush 的
 * openapi 段只保证「导出物与提交物一致」，不保证「导出物完整」。
 *
 * 判据形态（迁移自原 spec，逐条保留）：
 * - 读 openapi.json 用 fs（**不 import 构建物**：它是导出脚本的产物，import 会把 JSON
 *   解析失败变成模块加载错误，且我们只要 paths 一个集合）；
 * - 路径参数形态归一后比较：openapi 写 `{id}`、Nest 源写 `:id`；
 * - **双向 + 基数**：真实路由 ⊆ openapi paths；openapi 里的每条 path 必须要么是扫描出的
 *   真实路由，要么在显式 `OPENAPI_NON_CONTROLLER_ALLOWLIST` 里；且
 *   `routes.size + allowlist.size === documented.size`（集合之外再钉基数，防止双向差集因
 *   归一化碰撞之类的边界同时漏两侧）。
 */

import type { IControllerCatalogEntry, ILoadedRouteCatalog } from './route-scan.ts'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'
import { loadRouteCatalog, RouteScanError } from './route-scan.ts'

/** 被比较的生成物（相对仓库根；与 contract-diff 的 OPENAPI_FILE 同源） */
export const OPENAPI_FILE = 'apps/server/openapi.json'

/**
 * openapi.json 里**非 controller 来源**的路径显式允许列表（初始为空）。
 *
 * 维护口径：只有当 openapi paths 出现「扫描器按设计扫不到」的来源（例如未来引入的非
 * controller 路由 / swagger 插件注入的公共路径）才往这里加，并在条目上方写一行注释说明
 * **谁产生这条路径**。**不是**用来放孤儿 controller 路径的：controller 路由漏扫先修
 * 扫描器，真实 controller 路径缺失先补 swagger 装饰器 —— 往这里塞会让反向判据静默退化。
 * 条目写归一化形态（`:id` 或 `{id}` 均可，`normalizeRoutePath` 会统一）；条目必须在
 * openapi 里真实存在（失效条目会虚增基数，用例会单独报）。
 */
export const OPENAPI_NON_CONTROLLER_ALLOWLIST: readonly string[] = []

/** openapi 的 `{id}` → Nest 的 `:id`；Nest 的 `:id(\\d+)` 约束体去掉（只比段名） */
export function normalizeRoutePath(path: string): string {
  return path.replace(/:([A-Z_$][\w$]*)\([^)]*\)/gi, ':$1').replace(/\{([^}]+)\}/g, ':$1')
}

interface IOpenApiDocument {
  paths?: Record<string, unknown>
}

export function readOpenApiPaths(repoRoot = REPO_ROOT): Set<string> {
  const file = join(repoRoot, OPENAPI_FILE)
  const text = readFileSync(file, 'utf8')
  const document = JSON.parse(text) as IOpenApiDocument
  const paths = document.paths
  if (paths === undefined || typeof paths !== 'object')
    throw new TypeError('openapi.json 没有 paths 对象（导出物形态变了？）')

  return new Set(Object.keys(paths).map(normalizeRoutePath))
}

/** 真实路由（扫描器口径）→ 去重后的归一化路径集合 */
export function collectDocumentedRoutes(
  catalog: readonly IControllerCatalogEntry[],
): Map<string, string[]> {
  const routes = new Map<string, string[]>()
  for (const entry of catalog) {
    for (const route of entry.routes) {
      const normalized = normalizeRoutePath(route.fullPath)
      const owners = routes.get(normalized) ?? []
      owners.push(
        `${entry.file}#${route.handler}（${route.verb}` +
          `${route.generatedBy === undefined ? '' : `, ${route.generatedBy} 展开`}）`,
      )
      routes.set(normalized, owners)
    }
  }
  return routes
}

/** 差集计算（纯函数；篡改自测与真实断言共用同一实现，避免自测跑另一条空转路径） */
export function collectMissingRoutes(
  routes: ReadonlyMap<string, string[]>,
  documented: ReadonlySet<string>,
): string[] {
  return [...routes.entries()]
    .filter(([path]) => !documented.has(path))
    .map(([path, owners]) => `${path} ← ${owners.join(', ')}`)
}

/**
 * 反向差集：openapi 里有、但既不是真实路由也不在允许列表里的路径（纯函数）。
 * 空数组 = 每条文档路径都能入账。
 */
export function collectUnaccountedPaths(
  documented: ReadonlySet<string>,
  routes: ReadonlyMap<string, string[]>,
  allowlist: readonly string[] = OPENAPI_NON_CONTROLLER_ALLOWLIST,
): string[] {
  const allowed = new Set(allowlist.map(normalizeRoutePath))
  return [...documented].filter((path) => !routes.has(path) && !allowed.has(path)).sort()
}

/** 允许列表里登记了、但 openapi 并不存在的条目（纯函数；失效条目会让基数虚增） */
export function collectStaleAllowlistEntries(
  documented: ReadonlySet<string>,
  allowlist: readonly string[] = OPENAPI_NON_CONTROLLER_ALLOWLIST,
): string[] {
  return allowlist.map(normalizeRoutePath).filter((path) => !documented.has(path))
}

export interface ICoverageFinding {
  file: string
  detail: string
}

/**
 * 收集全部问题（纯函数式：给个仓库根就能跑，便于用例拿临时目录构造反例）。
 * `loaded` 缺省现扫（`main` 与被测用例可复用同一份扫描结果）。
 */
export function collectFindings(
  repoRoot = REPO_ROOT,
  loaded: ILoadedRouteCatalog = loadRouteCatalog(repoRoot),
): ICoverageFinding[] {
  const documented = readOpenApiPaths(repoRoot)
  const routes = collectDocumentedRoutes(loaded.catalog)
  const findings: ICoverageFinding[] = []
  const add = (file: string, detail: string): void => {
    findings.push({ file, detail })
  }

  // 基础面非空（openapi paths / 扫描路由任一为空时，本守卫必须报警而不是静默通过）
  if (documented.size === 0) add(OPENAPI_FILE, 'openapi.json 的 paths 数为 0')
  if (routes.size === 0) add(OPENAPI_FILE, '扫描出的路由数为 0（含 CRUD 展开）—— 解析器失效了？')

  // 展开的 CRUD 路由也在比对面内（否则覆盖率只看了字面量路由）
  const crudRoutes = loaded.catalog.flatMap((entry) =>
    entry.routes.filter((route) => route.generatedBy !== undefined),
  )
  if (crudRoutes.length === 0) add(OPENAPI_FILE, 'CRUD 展开出的路由数为 0（比对面缺了展开路由）')

  // 抽四条代表形态：固定 path（list / read）与实参 field（locale delete / deleteMany）
  for (const path of [
    '/system/role/list',
    '/system/role/:id',
    '/system/locale/:key',
    '/system/locale/deleteMany/:keys',
  ])
    if (!routes.has(path)) add(OPENAPI_FILE, `比对面缺少 CRUD 展开路由 ${path}`)

  for (const missing of collectMissingRoutes(routes, documented))
    add(
      OPENAPI_FILE,
      `${missing}\n      这些路由没有出现在 openapi.json 里：swagger 装饰器缺失 / 被排除 / 路由形态反射不到；` +
        '补文档或修正扫描器（别让前端类型静默缺端点）',
    )

  for (const stale of collectStaleAllowlistEntries(documented))
    add(
      OPENAPI_FILE,
      `OPENAPI_NON_CONTROLLER_ALLOWLIST 里的 ${stale} 在 openapi.json 里不存在（条目失效 / 拼错）：` +
        '删掉它，否则基数判据会被虚增',
    )

  for (const unaccounted of collectUnaccountedPaths(documented, routes))
    add(
      OPENAPI_FILE,
      `openapi.json 里的 ${unaccounted} 扫描器扫不到、也不在 OPENAPI_NON_CONTROLLER_ALLOWLIST：` +
        '要么修扫描器 / 补 controller 装饰器，要么在允许列表登记产生方（见该常量注释）',
    )

  const allowlistSize = new Set(OPENAPI_NON_CONTROLLER_ALLOWLIST.map(normalizeRoutePath)).size
  if (routes.size + allowlistSize !== documented.size)
    add(
      OPENAPI_FILE,
      `基数不相等：扫描路由 ${routes.size} + 非 controller 允许列表 ${allowlistSize} 应等于 ` +
        `openapi paths 数 ${documented.size}（集合之外再钉数量，防止归一化碰撞同时漏两侧）`,
    )

  return findings
}

export function main(): void {
  const repoRoot = REPO_ROOT
  if (!existsSync(join(repoRoot, OPENAPI_FILE)))
    throw new PreconditionError(
      `${OPENAPI_FILE} 不存在：先 \`pnpm walnut openapi:check:export\` 产出生成物。`,
    )

  out('spec 路由覆盖率：controller 路由 ⊆ openapi.json paths（纯 fs + 零装载）')

  let loaded: ILoadedRouteCatalog
  let findings: ICoverageFinding[]
  try {
    loaded = loadRouteCatalog(repoRoot)
    findings = collectFindings(repoRoot, loaded)
  } catch (error) {
    if (error instanceof RouteScanError)
      throw new ViolationError(`路由扫描器无法解析输入（改代码 / 扩展扫描器）：${error.message}`)
    throw error
  }

  const documented = readOpenApiPaths(repoRoot)
  const routes = collectDocumentedRoutes(loaded.catalog)
  out(`  openapi paths ${documented.size} 条 / 扫描路由 ${routes.size} 条（含 CRUD 展开）`)

  if (findings.length === 0) {
    line(
      'ok',
      '每条真实路由都在 openapi.json 的 paths 里，且每条文档路径都有真实路由或显式允许列表兜底（基数相等）',
    )
    return
  }

  for (const finding of findings) lineErr('violation', `${finding.file}\n    ${finding.detail}`)
  err(
    '\nopenapi.json 是前端类型真源：路由新增 / 改名要补 swagger 装饰器并重导生成物；' +
      '孤儿路径先查是不是扫描器漏扫，别往允许列表里塞。',
  )
  throw new ViolationError(`路由覆盖率有 ${findings.length} 处问题（明细见上）`)
}

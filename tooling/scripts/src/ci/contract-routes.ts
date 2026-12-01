/**
 * `pnpm walnut contract:routes` —— 路由目录 parity 门禁（controller 路由 ↔ `@walnut/contract`
 * 路由常量），C12 从 server 的 `apps/api/test/architecture/route-catalog.drift.spec.ts` 迁入。
 *
 * 迁入判据（D11）：这条检查只读源码文本（fs + 正则、零装载），不 import server 任何运行时 —
 * 所以它能与 Spectral / oasdiff 同住 `tooling/scripts` 的 `contract:*` 命令族。迁入是**等价搬迁**：
 * 扫描器（`route-scan.ts`）与判定逻辑逐行保留，只把运行形态从 vitest spec 改成
 * 「check 脚本 + vitest 用例」，并把 `process.cwd()` 换成显式 `repoRoot`（bin 从任意目录调用都成立）。
 *
 * 判据（与原 spec 一一对应）：
 * ① 基础面非空：controller / 路由 / contract 常量任一为空 ⇒ 报警（扫描器失效不能静默变绿）；
 *    同一前缀两个 controller（Nest 路由冲突 + 前缀常量二义）也红。
 * ② 前缀：每个 controller 前缀都有精确相等的 contract 常量（U2a 前缀级补缺）。
 * ③ 覆盖：每条 fullPath 都被某个 contract 值覆盖（精确相等或段前缀）。
 * ④ 反孤儿：每个 contract 值都被真实路由锚定（前缀 / 精确 / 段前缀 / 带参 pattern，
 *    两侧模板段要求占位名逐段同名）。
 * ⑤ 分组结构：已知分组的域名对齐 + 值全仓唯一 + 无空分组。
 * ⑥ 复合 CRUD 装饰器：展开面非空、与字面量路由不重复、每个 controller 至少展开出 list；
 *    field 实参的两种代表形态（locale 的 `:key` / cache 的 `:key`）确实进 catalog。
 *
 * 解析失败（contract 形态变了 / controller 用了扫描器不支持的形态）抛 `RouteScanError`，
 * 这里统一转成违规（改代码就能过），不让它冒充「脚本自己崩了」。
 */

import type { ILoadedRouteCatalog } from './route-scan.ts'
import { ViolationError } from '../lib/errors.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'
import {
  collectContractOrphanProblems,
  collectGroupStructureProblems,
  collectPrefixProblems,
  collectRouteCoverageProblems,
  CONTRACT_ROUTES_FILE,
  controllerPrefixOf,
  loadRouteCatalog,
  RouteScanError,
} from './route-scan.ts'

export interface IRouteParityFinding {
  file: string
  detail: string
}

/** 扫描侧产出的一条路由（与 spec 的 `${verb} ${fullPath}` 口径一致） */
function routeKey(verb: string, fullPath: string): string {
  return `${verb} ${fullPath}`
}

/**
 * 收集全部问题（纯函数式：给个仓库根就能跑，便于用例拿临时目录构造反例）。
 *
 * `repoRoot` 缺省为真实仓库根；`loaded` 缺省现扫（`main` 与用例可复用同一份扫描结果，
 * 避免一次运行里把 controller 树扫三遍）。
 */
export function collectFindings(
  repoRoot = REPO_ROOT,
  loaded: ILoadedRouteCatalog = loadRouteCatalog(repoRoot),
): IRouteParityFinding[] {
  const { entries, groups, catalog } = loaded
  const findings: IRouteParityFinding[] = []
  const add = (file: string, detail: string): void => {
    findings.push({ file, detail })
  }

  const routeCount = catalog.reduce((total, entry) => total + entry.routes.length, 0)
  const scanRoot = 'apps/server/apps/api/src + apps/server/libs/*/src'

  // ① 基础面非空（扫描面为空 / 解析全漏时，本守卫必须报警而不是静默通过）
  if (catalog.length === 0)
    add(scanRoot, '扫描到的 controller 文件数为 0 —— 扫描面为空时本门禁必须报警，不能静默通过')
  if (routeCount === 0)
    add(scanRoot, '扫描到的方法路由数为 0（字面量 + CRUD 展开都没有）—— 解析器失效了？')
  if (entries.length === 0) add(CONTRACT_ROUTES_FILE, 'contract/routes.ts 解析到的常量数为 0')

  const prefixes = catalog.map(controllerPrefixOf)
  const duplicated = [
    ...new Set(prefixes.filter((prefix, index) => prefixes.indexOf(prefix) !== index)),
  ]
  for (const prefix of duplicated)
    add(scanRoot, `controller 前缀 ${prefix} 重复（Nest 路由冲突，且「前缀常量」二义）`)

  // ② 前缀级补缺（U2a 的机械判据）
  for (const problem of collectPrefixProblems(catalog, entries)) add(CONTRACT_ROUTES_FILE, problem)
  // ③ 路由覆盖（精确相等或段前缀）
  for (const problem of collectRouteCoverageProblems(catalog, entries)) add(scanRoot, problem)
  // ④ 反孤儿（含占位名逐段同名诊断）
  for (const problem of collectContractOrphanProblems(catalog, entries))
    add(CONTRACT_ROUTES_FILE, problem)
  // ⑤ 分组结构抽查
  for (const problem of collectGroupStructureProblems(groups)) add(CONTRACT_ROUTES_FILE, problem)

  // ⑥ 复合 CRUD 装饰器展开面（C4；展开为空 = 「消掉盲区」只是句空话）
  const compositeControllers = catalog.filter((entry) => entry.compositeDecorators.length > 0)
  if (compositeControllers.length === 0)
    add(scanRoot, '没有检测到任何复合装饰器 controller —— CRUD 展开面为空')

  const generatedRoutes = compositeControllers.flatMap((entry) =>
    entry.routes.filter((route) => route.generatedBy !== undefined),
  )
  if (generatedRoutes.length <= compositeControllers.length)
    add(scanRoot, `CRUD 展开出的路由数（${generatedRoutes.length}）必须大于复合 controller 数`)

  for (const entry of compositeControllers) {
    const literal = new Set(
      entry.routes
        .filter((route) => route.generatedBy === undefined)
        .map((route) => routeKey(route.verb, route.fullPath)),
    )
    for (const route of entry.routes.filter((item) => item.generatedBy !== undefined)) {
      if (literal.has(routeKey(route.verb, route.fullPath)))
        add(entry.file, `CRUD 展开的 ${route.verb} ${route.fullPath} 与字面量路由重复`)
    }

    if (!entry.routes.some((route) => route.generatedBy === 'WalnutAdminDecoratorList'))
      add(entry.file, '复合 controller 未展开出 list 路由（六个成员里最不可能缺席的那个）')
  }

  // field 实参影响展开路径（C4；locale 的 delete/deleteMany 是非 id 字段）
  const locale = catalog.find((entry) => entry.file.endsWith('locale.controller.ts'))
  if (locale === undefined) add(scanRoot, '未扫描到 locale.controller.ts（field 实参判据失去样本）')
  else {
    const paths = locale.routes
      .filter((route) => route.generatedBy !== undefined)
      .map((route) => routeKey(route.verb, route.fullPath))
    for (const expected of ['Delete /system/locale/:key', 'Delete /system/locale/deleteMany/:keys'])
      if (!paths.includes(expected)) add(locale.file, `CRUD 展开缺少 field 实参路由 ${expected}`)
  }

  const cache = catalog.find((entry) => entry.file.endsWith('cache.controller.ts'))
  if (cache === undefined) add(scanRoot, '未扫描到 cache.controller.ts（field 实参判据失去样本）')
  else if (
    !cache.routes.some(
      (route) => route.generatedBy !== undefined && route.fullPath === '/app/monitor/cache/:key',
    )
  )
    add(cache.file, 'cache 的单条删除应展开成 /app/monitor/cache/:key')

  return findings
}

export function main(): void {
  const repoRoot = REPO_ROOT
  out('路由目录对账：controller 路由 ↔ @walnut/contract 路由常量（纯 fs + 正则）')

  let loaded: ILoadedRouteCatalog
  let findings: IRouteParityFinding[]
  try {
    loaded = loadRouteCatalog(repoRoot)
    findings = collectFindings(repoRoot, loaded)
  } catch (error) {
    if (error instanceof RouteScanError)
      throw new ViolationError(`路由扫描器无法解析输入（改代码 / 扩展扫描器）：${error.message}`)
    throw error
  }

  const routeCount = loaded.catalog.reduce((total, entry) => total + entry.routes.length, 0)
  const generated = loaded.catalog.reduce(
    (total, entry) =>
      total + entry.routes.filter((route) => route.generatedBy !== undefined).length,
    0,
  )
  out(
    `  扫描 ${loaded.catalog.length} 个 controller / ${routeCount} 条路由（其中 CRUD 展开 ${generated} 条）/ ` +
      `contract 常量 ${loaded.entries.length} 条`,
  )

  if (findings.length === 0) {
    line(
      'ok',
      '路由目录与 contract 全量对齐：前缀精确常量、每条路由被覆盖、每个常量有真实执行点（含占位名逐段同名）、分组域名/唯一性正确、CRUD 展开面非空',
    )
    return
  }

  for (const finding of findings) lineErr('violation', `${finding.file}\n    ${finding.detail}`)
  err(
    '\ncontroller 路由与 contract 常量是两侧真源：路由改了要补常量，常量写了要有端点；' +
      '扫描器不支持的形态（数组路径 / 计算路径 / import 别名）要扩展扫描器，不许绕过。',
  )
  throw new ViolationError(`路由目录对账有 ${findings.length} 处问题（明细见上）`)
}

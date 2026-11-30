import { readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadRouteCatalog } from './route-scan'

/**
 * spec 路由覆盖率守卫（C4）—— 防「真实路由 ↔ `apps/server/openapi.json`」漂移。
 *
 * 分工（与 `route-catalog.drift.spec.ts` 互补，不重叠）：
 * - route parity 管「controller 路由 ↔ `@walnut/contract` 路由常量」；
 * - 本守卫管「controller 路由 ↔ 文档」：扫描出的**每条**路由（含 `WalnutCrudDecorators`
 *   展开的 list / create / read / update / delete / deleteMany）都必须出现在 openapi.json
 *   的 `paths` 里。
 *
 * 为什么需要它：openapi.json 是前端类型（`@walnut/api-types`）的真源，但「新增 controller
 * 路由忘了写 swagger 装饰器 / 用了 `@ApiExcludeEndpoint` / 路由形态是 swagger 反射不到的
 * 计算式」全都会让端点从文档里静默消失 —— 前端拿不到类型、e2e 桥也拿不到，直到有人手写
 * 类型为止。prepush 的 openapi 段只保证「导出物与提交物一致」，不保证「导出物完整」。
 *
 * 判据形态：
 * - 读 openapi.json 用 fs（**不 import 构建物**：它是导出脚本的产物，import 会把 JSON
 *   解析失败变成模块加载错误，且我们只要 paths 一个集合）；
 * - 路径参数形态归一后比较：openapi 写 `{id}`、Nest 源写 `:id`（`@nestjs/swagger` 会把
 *   path param 转成花括号，`@WalnutAdminDecoratorParamUuid` 之类的自定义参数装饰器也不影响
 *   路径本身）；
 * - **双向 + 基数**：真实路由 ⊆ openapi paths（缺路径 = swagger 装饰器缺失 / 被排除）；
 *   openapi 里的每条 path 必须要么是扫描出的真实路由，要么在显式
 *   `OPENAPI_NON_CONTROLLER_ALLOWLIST` 里（孤儿路径 = 文档多了一个没人实现的端点）；
 *   且 `routes.size + allowlist.size === documented.size` —— 集合相等之外再钉基数，
 *   防止双向差集因归一化碰撞之类的边界同时漏两侧（C4 review P2-2）。
 *
 * 非 controller 来源的路径走**显式允许列表**（初始为空，维护口径见该常量注释）：
 * 当初「反向不设断言」的理由是「openapi 还包含 Nest 自动生成的 path-level 元数据」，
 * 但 paths 是端点级集合，元数据不在这一层；未来真出现非 controller 路径时登记来源，
 * 而不是让反向断言整体退化成噪音。
 *
 * 已知边界：扫描器与 route parity 共用（见 `route-scan.ts` 头注释）；openapi.json 的
 * 零 diff 门禁仍在 prepush 段，这里只查「覆盖 / 入账」不查「内容一致」。
 */

const OPENAPI_FILE = resolve(process.cwd(), 'openapi.json')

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

function readOpenApiPaths(): Set<string> {
  const text = readFileSync(OPENAPI_FILE, 'utf8')
  const document = JSON.parse(text) as IOpenApiDocument
  const paths = document.paths
  if (paths === undefined || typeof paths !== 'object')
    throw new TypeError('openapi.json 没有 paths 对象（导出物形态变了？）')

  return new Set(Object.keys(paths).map(normalizeRoutePath))
}

/** 真实路由（扫描器口径）→ 去重后的归一化路径集合 */
function collectDocumentedRoutes(
  catalog: ReturnType<typeof loadRouteCatalog>['catalog'],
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

describe('spec 路由覆盖率（controller 路由 ⊆ openapi.json paths，纯 fs + 零装载）', () => {
  const { catalog } = loadRouteCatalog()
  const documented = readOpenApiPaths()
  const routes = collectDocumentedRoutes(catalog)

  it('基础面非空（openapi paths / 扫描路由任一为空时，本守卫必须报警而不是静默通过）', () => {
    expect(documented.size, 'openapi.json 的 paths 数').toBeGreaterThan(0)
    expect(routes.size, '扫描出的路由数（含 CRUD 展开）').toBeGreaterThan(0)
  })

  it('展开的 CRUD 路由也在比对面内（否则覆盖率只看了字面量路由）', () => {
    const crudRoutes = catalog.flatMap((entry) =>
      entry.routes.filter((route) => route.generatedBy !== undefined),
    )
    expect(crudRoutes.length, 'CRUD 展开出的路由数').toBeGreaterThan(0)

    // 抽两条代表形态：固定 path（list）与实参 field（locale delete `:key`）
    for (const path of [
      '/system/role/list',
      '/system/role/:id',
      '/system/locale/:key',
      '/system/locale/deleteMany/:keys',
    ])
      expect(routes.has(path), `比对面缺少 CRUD 展开路由 ${path}`).toBe(true)
  })

  it('每条真实路由都出现在 openapi.json 的 paths 里（参数形态归一后比较）', () => {
    expect(
      collectMissingRoutes(routes, documented),
      '这些路由没有出现在 openapi.json 里：swagger 装饰器缺失 / 被排除 / 路由形态反射不到；' +
        '补文档或修正扫描器（别让前端类型静默缺端点）',
    ).toEqual([])
  })

  it('openapi paths 全部入账：每条都是真实路由或显式允许列表成员（孤儿路径判红）', () => {
    expect(
      collectStaleAllowlistEntries(documented),
      'OPENAPI_NON_CONTROLLER_ALLOWLIST 里有 openapi.json 不存在的路径（条目失效 / 拼错）：' +
        '删掉它，否则基数判据会被虚增',
    ).toEqual([])

    expect(
      collectUnaccountedPaths(documented, routes),
      'openapi.json 里出现扫描器扫不到、也不在 OPENAPI_NON_CONTROLLER_ALLOWLIST 的路径：' +
        '要么修扫描器 / 补 controller 装饰器，要么在允许列表登记产生方（见该常量注释）',
    ).toEqual([])
  })

  it('基数相等：routes.size + 允许列表 == openapi paths 数（集合之外再钉数量）', () => {
    const allowlistSize = new Set(OPENAPI_NON_CONTROLLER_ALLOWLIST.map(normalizeRoutePath)).size
    expect(
      routes.size + allowlistSize,
      `扫描路由 ${routes.size} + 非 controller 允许列表 ${allowlistSize} 必须等于 ` +
        `openapi paths 数 ${documented.size}`,
    ).toBe(documented.size)
  })

  it('篡改自测：往 openapi paths 里加一条假路径后必须报「未入账」', () => {
    const tampered = new Set(documented)
    tampered.add('/ghost/fake-endpoint')

    const unaccounted = collectUnaccountedPaths(tampered, routes)
    expect(
      unaccounted,
      `加假路径后必须报未入账，实际：${unaccounted.join(' | ') || '（空）'}`,
    ).toContain('/ghost/fake-endpoint')

    const allowlistSize = new Set(OPENAPI_NON_CONTROLLER_ALLOWLIST.map(normalizeRoutePath)).size
    expect(routes.size + allowlistSize, '加假路径后基数必须不再相等').not.toBe(tampered.size)
  })

  it('差集自测：从 paths 里删掉一条真实路由后必须报出来（证明覆盖率不是空转）', () => {
    const tampered = new Set(documented)
    tampered.delete('/system/role/list')
    const missing = collectMissingRoutes(routes, tampered)
    expect(
      missing.some((item) => item.startsWith('/system/role/list')),
      `删掉 /system/role/list 后必须报缺，实际：${missing.join(' | ')}`,
    ).toBe(true)
  })

  it('openapi.json 与仓库相对路径同源（防止测试跑在别的 cwd / 旧产物上）', () => {
    expect(relative(process.cwd(), OPENAPI_FILE).split('\\').join('/')).toBe('openapi.json')
  })
})

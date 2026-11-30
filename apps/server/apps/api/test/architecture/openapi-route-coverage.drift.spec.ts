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
 * - 单向断言：真实路由 ⊆ openapi paths。反向（openapi 有、源码扫不到）不设断言 ——
 *   openapi 里还包含 Nest 自动生成的 path-level 元数据与未来可能引入的非 controller 路由，
 *   反向红会变成噪音；孤儿路径的清理归 openapi 导出脚本。
 *
 * 已知边界：扫描器与 route parity 共用（见 `route-scan.ts` 头注释）；openapi.json 的
 * 零 diff 门禁仍在 prepush 段，这里只查「覆盖」不查「内容一致」。
 */

const OPENAPI_FILE = resolve(process.cwd(), 'openapi.json')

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

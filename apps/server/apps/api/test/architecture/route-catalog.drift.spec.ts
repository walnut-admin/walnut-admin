import type { IControllerCatalogEntry } from './route-scan'
import { describe, expect, it } from 'vitest'
import {
  collectAllProblems,
  collectContractOrphanProblems,
  collectGroupStructureProblems,
  collectPrefixProblems,
  collectRouteCoverageProblems,
  controllerPrefixOf,
  isContractValueAnchored,
  loadRouteCatalog,
  matchesRoutePattern,
} from './route-scan'

/**
 * 路由目录 drift 守卫（U2a / C4）—— 防「controller 路由 ↔ `@walnut/contract` 路由常量」漂移。
 *
 * 背景：server 侧 controller 全部写裸字面量路径、0 处消费 contract 常量；contract 里的常量
 * 与真实路由存在缺口（缺 controller 前缀、个别值没有路由支撑）。判据是「字面量对齐」
 * 而不是完整路由表。扫描器与 openapi 覆盖率 spec 共用 `route-scan.ts`（同一份解析结果，
 * 两条门禁不会互相矛盾）。
 *
 * **C4 补面：复合 CRUD 装饰器**。`WalnutCrudDecorators(...)` 返回的 List / Create / Read /
 * Update / Delete / DeleteMany 在库里以 `applyDecorators(Post('list'), …)` 挂元数据，
 * controller 源文件没有 `@Post('list')` 字面量。扫描器按「工厂解构绑定 + 调用点实参」
 * 展开它们（展开规则的 verb / path 与 libs/crud/src 的工厂源码逐条锚定，见
 * `route-scan.ts` 的 `CRUD_DECORATOR_RULES`），因此本守卫的扫描面就是**全部方法级路由**，
 * 头注释原先的「复合装饰器盲区」主体已收口。
 *
 * ① 对账（三组断言）：
 *    a) 每条 fullPath 都被某个 contract 值**覆盖**：精确相等，或 contract 值是其段前缀
 *       （`fullPath.startsWith(value + '/')`）。覆盖允许「前缀常量兜底」—— 这正是 U2a 只补
 *       前缀级常量的原因；方法级命名端点按需再加。
 *    b) 反孤儿：每个 contract 值都被真实路由**锚定** —— 精确等于某 controller 前缀、精确等于
 *       某条 fullPath、是某条 fullPath 的段前缀（方法常量 ↔ 带参路由），或匹配某条带参路由
 *       的 pattern（`/app/key/current/AES_KEY_URL` ↔ `/app/key/current/:type`）。
 *       参数段按 `:name` 前缀识别，`:id(\\d+)` 这类路由约束只当通配段、不校验正则体；
 *       但**两侧都是模板段时占位名必须逐段同名**（C4 / C8 review P2-1：`:id` vs `:idd` 是
 *       漂移，消费面按名字替换占位）。
 *    c) 分组结构抽查：已知分组的值必须落在该分组域名下（`AppRoutes` 的 `/deps`、`/` 是显式
 *       例外）；新分组须登记 `ROUTE_GROUP_DOMAINS`；常量值全仓唯一。
 *
 * ② 已知边界（扫描器刻意不覆盖的形态，兜底不是本守卫）：
 *    - 多行装饰器 / 换行拼接：允许括号内换行与空白，但路径仍须是单字面量或 `Group.KEY`
 *      常量引用；计算路径、其它变量、模板串、跨装饰器拼接一律 fail（不静默漏）。
 *    - Nest 的路由数组形态（`@Get(['a', 'b'])`）与 options-only 的 `@Controller` 不支持。
 *    - 复合装饰器的 options（title / DTO / responseIsArray）不参与解析：路由只由成员名与
 *      field 实参决定；`import { X as Y }` 别名与工厂非解构绑定直接 fail（不静默漏）。
 *    - 路由真源的最终兜底仍是 `pnpm openapi:export`（CI 有零 diff 门禁）+
 *      `openapi-route-coverage.drift.spec.ts`（扫描出的每条路由都必须出现在 openapi paths）。
 *    - 两处已知盲区（评审 P3）：① 断言 a) 的前缀值对已常量化的 controller 是同源自洽
 *      （两侧一起改不会红），前缀值的真实改动由 openapi 零 diff 拦；② `Group.KEY` 按名字
 *      在 contract 内解析，不校验 controller 的 import 来源。
 *
 * 解析前先剥注释（字符串里的 `//` / `/*` 原样保留）—— 注释掉的旧路由不能参与对账。
 */

const { contractText, groups, entries, catalog } = loadRouteCatalog()

/** 把某条路由的 path 段改名（篡改自测用；返回新 catalog，不改原件） */
function renameRoutePlaceholder(
  source: IControllerCatalogEntry[],
  from: string,
  to: string,
): IControllerCatalogEntry[] {
  return source.map((entry) => ({
    ...entry,
    routes: entry.routes.map((route) => {
      if (!route.fullPath.includes(from)) return route
      const fullPath = route.fullPath.replaceAll(from, to)
      return {
        ...route,
        path: route.path.replaceAll(from, to),
        fullPath,
      }
    }),
  }))
}

describe('路由目录 drift 守卫（controller 路由 ↔ contract/routes.ts，纯 fs + 正则）', () => {
  it('基础面非空（扫描面为空 / 解析全漏时，本守卫必须报警而不是静默通过）', () => {
    expect(catalog.length, '扫描到的 controller 文件数').toBeGreaterThan(0)
    expect(
      catalog.flatMap((entry) => entry.routes).length,
      '扫描到的方法路由数（字面量 + CRUD 展开）',
    ).toBeGreaterThan(0)
    expect(entries.length, 'contract/routes.ts 解析到的常量数').toBeGreaterThan(0)

    // 同一前缀两个 controller 会让「前缀常量」二义，且 Nest 里也是路由冲突
    const prefixes = catalog.map(controllerPrefixOf)
    const duplicated = prefixes.filter((prefix, index) => prefixes.indexOf(prefix) !== index)
    expect([...new Set(duplicated)], '重复的 controller 前缀').toEqual([])
  })

  it('① 每个 controller 前缀都有精确相等的 contract 常量（前缀级补缺的机械判据）', () => {
    expect(collectPrefixProblems(catalog, entries)).toEqual([])
  })

  it('② a) 每条 fullPath 都被 contract 常量覆盖（精确相等或段前缀）', () => {
    expect(collectRouteCoverageProblems(catalog, entries)).toEqual([])
  })

  it('② b) 反孤儿：每个 contract 常量都被 controller 前缀或字面量路由锚定', () => {
    expect(collectContractOrphanProblems(catalog, entries)).toEqual([])
  })

  it('② c) 分组结构抽查：域名对齐 + 值唯一 + 无空分组', () => {
    expect(collectGroupStructureProblems(groups)).toEqual([])
  })

  it('复合 CRUD 装饰器展开出真实路由（C4；且与字面量路由不重复）', () => {
    const compositeControllers = catalog.filter((entry) => entry.compositeDecorators.length > 0)
    expect(compositeControllers.length, '检测到的复合装饰器 controller 数').toBeGreaterThan(0)

    const generated = compositeControllers.flatMap((entry) =>
      entry.routes.filter((route) => route.generatedBy !== undefined),
    )
    // 六个装饰器里 List/Create 固定路径、Read/Update/Delete/DeleteMany 是 `:field`
    // —— 展开面必须真的非空，否则「消掉盲区」只是句空话
    expect(generated.length, 'CRUD 展开出的路由数').toBeGreaterThan(compositeControllers.length)

    const key = (verb: string, fullPath: string): string => `${verb} ${fullPath}`
    for (const entry of compositeControllers) {
      const literal = new Set(
        entry.routes
          .filter((route) => route.generatedBy === undefined)
          .map((route) => key(route.verb, route.fullPath)),
      )
      for (const route of entry.routes.filter((item) => item.generatedBy !== undefined)) {
        expect(
          literal.has(key(route.verb, route.fullPath)),
          `${entry.file}: CRUD 展开的 ${route.verb} ${route.fullPath} 与字面量路由重复`,
        ).toBe(false)
      }
    }

    // 每个复合 controller 都必须至少展开出 list（六个成员里最不可能缺席的那个）
    for (const entry of compositeControllers) {
      expect(
        entry.routes.some((route) => route.generatedBy === 'WalnutAdminDecoratorList'),
        `${entry.file}: 未展开出 list 路由`,
      ).toBe(true)
    }
  })

  it('field 实参影响展开路径（C4；locale 的 delete/deleteMany 是非 id 字段）', () => {
    const locale = catalog.find((entry) => entry.file.endsWith('locale.controller.ts'))
    expect(locale, '未扫描到 locale.controller.ts').toBeDefined()

    const paths = (locale?.routes ?? [])
      .filter((route) => route.generatedBy !== undefined)
      .map((route) => `${route.verb} ${route.fullPath}`)
    expect(paths).toContain('Delete /system/locale/:key')
    expect(paths).toContain('Delete /system/locale/deleteMany/:keys')

    const cache = catalog.find((entry) => entry.file.endsWith('cache.controller.ts'))
    expect(
      cache?.routes.some(
        (route) => route.generatedBy !== undefined && route.fullPath === '/app/monitor/cache/:key',
      ),
      'cache 的单条删除应展开成 /app/monitor/cache/:key',
    ).toBe(true)
  })

  it('pattern 匹配要求占位名逐段同名（C4 / P2-1：`:id` vs `:idd` 必须不匹配）', () => {
    expect(matchesRoutePattern('/system/device/:id/lock', '/system/device/:id/lock')).toBe(true)
    expect(matchesRoutePattern('/system/device/:id/lock', '/system/device/:idd/lock')).toBe(false)
    // 字面量段 ↔ 模板段仍然允许（方法常量 ↔ 带参路由的既有口径）
    expect(matchesRoutePattern('/app/key/current/AES_KEY_URL', '/app/key/current/:type')).toBe(true)
    // `:id(\\d+)` 的正则体只当通配，但名字仍要一致
    expect(matchesRoutePattern('/x/:id', '/x/:id(\\d+)')).toBe(true)
    expect(matchesRoutePattern('/x/:idd', '/x/:id(\\d+)')).toBe(false)
  })

  it('对账自测：把 SystemRoutes.ROLE 改坏后必须报红（证明对账不是空转）', () => {
    const tampered = contractText.replace("ROLE: '/system/role'", "ROLE: '/system/role-typo'")
    expect(tampered, '篡改锚点没命中（SystemRoutes.ROLE 改名了？同步本自测）').not.toBe(
      contractText,
    )

    const problems = collectAllProblems(catalog, tampered)
    expect(
      problems.some((problem) => problem.includes('controller 前缀 /system/role')),
      `篡改后必须报「前缀缺常量」，实际：${problems.join(' | ')}`,
    ).toBe(true)
    expect(
      problems.some((problem) => problem.includes('SystemRoutes.ROLE=/system/role-typo')),
      `篡改后必须报「反孤儿」，实际：${problems.join(' | ')}`,
    ).toBe(true)
  })

  it('对账自测：路由占位名从 :id 改成 :idd 后必须报红（占位名一致性不是空转）', () => {
    // 只改路由一侧：`/system/device/:id/lock` → `/system/device/:idd/lock`。
    // 前缀 `/system/device` 仍然覆盖这条路由（断言 a 不会先红），能红的只有
    // 「contract `:id` ↔ 路由 `:idd`」这一条 —— 正是本用例要证明的判据。
    const tamperedCatalog = renameRoutePlaceholder(catalog, ':id/', ':idd/')
    const tamperedRoute = tamperedCatalog
      .flatMap((entry) => entry.routes)
      .find((route) => route.fullPath === '/system/device/:idd/lock')
    expect(tamperedRoute, '篡改锚点没命中（设备动作路由改名了？同步本自测）').toBeDefined()

    const coverage = collectRouteCoverageProblems(tamperedCatalog, entries)
    expect(
      coverage.some((problem) => problem.includes('/system/device/:idd/lock')),
      `前缀兜底应仍然覆盖（否则自测证明力被覆盖断言抢走），实际：${coverage.join(' | ')}`,
    ).toBe(false)

    const problems = collectContractOrphanProblems(tamperedCatalog, entries)
    expect(
      problems.some(
        (problem) =>
          problem.includes('SystemEndpointRoutes.DEVICE_LOCK=/system/device/:id/lock') &&
          problem.includes('占位名不一致'),
      ),
      `篡改后必须报「占位名不一致」，实际：${problems.join(' | ')}`,
    ).toBe(true)
  })
})

describe('route-scan —— 单点判据（直接钉纯函数，避免自测互相掩护）', () => {
  it('isContractValueAnchored：占位名不同不算锚定', () => {
    expect(isContractValueAnchored('/x/:id/lock', new Set(), ['/x/:id/lock'])).toBe(true)
    expect(isContractValueAnchored('/x/:id/lock', new Set(), ['/x/:idd/lock'])).toBe(false)
  })
})

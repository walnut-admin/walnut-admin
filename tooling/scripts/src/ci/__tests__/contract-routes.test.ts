/**
 * `contract-routes`（`pnpm walnut contract:routes`）的用例 —— C12 从 server 的
 * `route-catalog.drift.spec.ts` 迁移并改写为「夹具目录 + 纯函数」形态。
 *
 * 两部分：
 * - **真实仓库**：当前零问题；扫描面规模有下限（扫描器退回空集时先红）；
 * - **夹具反例**：每条判据都要证明自己会红（contract 值写错 / 占位名漂移 / CRUD 规则锚点
 *   失效 / 扫描面为空）。夹具是一棵最小仓库树（contract + controller + CRUD 工厂源码），
 *   与 check-seed 的夹具手法一致。
 */
import type {
  IPlannedContractRoute,
  IRouteParityFinding,
  IRouteParityOptions,
} from '../contract-routes.ts'
import type { IControllerCatalogEntry, ILoadedRouteCatalog } from '../route-scan.ts'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { REPO_ROOT } from '../../lib/repo-root.ts'
import {
  collectFindings,
  evaluatePlannedContractRoutes,
  PLANNED_CONTRACT_ROUTES,
} from '../contract-routes.ts'
import {
  CONTRACT_ROUTES_FILE,
  isContractValueAnchored,
  loadRouteCatalog,
  matchesRoutePattern,
  parseCompositeBindings,
  parseContractGroups,
  RouteScanError,
} from '../route-scan.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const DEFAULT_CONTRACT_ROUTES = `export const SystemRoutes = {
  DEMO: '/system/demo',
  LOCALE: '/system/locale',
  ROLE: '/system/role',
} as const

export const SystemEndpointRoutes = {
  DEMO_LOCK: '/system/demo/{id}/lock',
} as const

export const AppRoutes = {
  MONITOR_CACHE: '/app/monitor/cache',
} as const
`

/** 工厂源码锚点（与 route-scan 的 CRUD_DECORATOR_RULES 一一对应） */
const CRUD_FACTORY_FILES: Record<string, string> = {
  'list.ts': `export const list = () => applyDecorators(Post('list'))\n`,
  'create.ts': `export const create = () => applyDecorators(Post())\n`,
  'read.ts': `export const read = (field: string = 'id') => applyDecorators(Get(\`:$\{field}\`))\n`,
  'update.ts': `export const update = (field: string = 'id') => applyDecorators(Put(\`:$\{field}\`))\n`,
  'delete.ts': `export const remove = () => applyDecorators(Delete(\`:$\{field}\`))\n`,
  'deleteMany.ts': `export const removeMany = () => applyDecorators(Delete(\`/deleteMany/:$\{field}\`))\n`,
}

const APP_CONFIG = `export const config = { deleteField: 'key', deleteManyField: 'keys' }\n`

const CONTROLLERS: Record<string, string> = {
  'demo.controller.ts': `import { Controller, Get } from '@nestjs/common'

// 字面量前缀（不是 Group.KEY 引用）：这样「contract 值被篡改」只影响 contract 一侧，
// 前缀缺常量 / 反孤儿 / 覆盖三条判据才有各自独立的红点。
@Controller('system/demo')
export class DemoController {
  @Get('list') list() {}
  @Get(':id/lock') lock() {}
}
`,
  'locale.controller.ts': `const {
  WalnutAdminDecoratorList,
  WalnutAdminDecoratorCreate,
  WalnutAdminDecoratorRead,
  WalnutAdminDecoratorUpdate,
  WalnutAdminDecoratorDelete,
  WalnutAdminDecoratorDeleteMany,
} = WalnutCrudDecorators({ title: 'locale' })

@Controller(SystemRoutes.LOCALE)
export class LocaleController {
  @WalnutAdminDecoratorList() list() {}
  @WalnutAdminDecoratorCreate() create() {}
  @WalnutAdminDecoratorRead() read() {}
  @WalnutAdminDecoratorUpdate() update() {}
  @WalnutAdminDecoratorDelete('key') remove() {}
  @WalnutAdminDecoratorDeleteMany('keys') removeMany() {}
}
`,
  'role.controller.ts': `const { WalnutAdminDecoratorList, WalnutAdminDecoratorRead } = WalnutCrudDecorators({
  title: 'role',
})

@Controller(SystemRoutes.ROLE)
export class RoleController {
  @WalnutAdminDecoratorList() list() {}
  @WalnutAdminDecoratorRead() read() {}
}
`,
  'cache.controller.ts': `const {
  WalnutAdminDecoratorList,
  WalnutAdminDecoratorDelete,
} = WalnutCrudDecorators({ title: 'cache' })

@Controller(AppRoutes.MONITOR_CACHE)
export class CacheController {
  @WalnutAdminDecoratorList() list() {}
  @WalnutAdminDecoratorDelete('key') remove() {}
}
`,
}

/** 夹具默认的 openapi.json paths（与上面四个 controller 的展开结果全等） */
const OPENAPI_PATHS = [
  '/system/demo/list',
  '/system/demo/:id/lock',
  '/system/locale/list',
  '/system/locale',
  '/system/locale/:id',
  '/system/locale/:key',
  '/system/locale/deleteMany/:keys',
  '/system/role/list',
  '/system/role/:id',
  '/app/monitor/cache/list',
  '/app/monitor/cache/:key',
]

interface FixtureOptions {
  contractRoutes?: string
  controllers?: Record<string, string>
  crudOverrides?: Record<string, string>
  appConfig?: string
  openapiPaths?: string[]
  withOpenApi?: boolean
}

/** 造一棵最小仓库树：contract routes + CRUD 工厂源码 + controller（+ 可选 openapi.json） */
function makeRepo(options: FixtureOptions = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'walnut-contract-routes-'))
  roots.push(root)
  const write = (rel: string, content: string): void => {
    const file = join(root, rel)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
  }

  write(CONTRACT_ROUTES_FILE, options.contractRoutes ?? DEFAULT_CONTRACT_ROUTES)
  write('apps/server/libs/const/src/app/config.ts', options.appConfig ?? APP_CONFIG)
  for (const [file, content] of Object.entries(CRUD_FACTORY_FILES))
    write(`apps/server/libs/crud/src/${file}`, options.crudOverrides?.[file] ?? content)

  for (const [name, content] of Object.entries(options.controllers ?? CONTROLLERS))
    write(`apps/server/apps/api/src/modules/${name}`, content)

  if (options.withOpenApi === true) {
    const paths = options.openapiPaths ?? OPENAPI_PATHS
    write(
      'apps/server/openapi.json',
      `${JSON.stringify(
        { openapi: '3.0.0', paths: Object.fromEntries(paths.map((p) => [p, {}])) },
        null,
        2,
      )}\n`,
    )
  }

  return root
}

/**
 * 在最小合法树上追加 contract 常量（可再追加**假的** controller 条目），得到「假 loaded catalog」。
 *
 * 追加 controller 而不落盘，是为了单独证明「执行点已存在 ⇒ stale」判据，不受真实文件扫描干扰。
 */
function loadedWith(
  extraContract: string,
  extraCatalog: IControllerCatalogEntry[] = [],
): { root: string; loaded: ILoadedRouteCatalog } {
  const root = makeRepo({ contractRoutes: DEFAULT_CONTRACT_ROUTES + extraContract })
  const loaded = loadRouteCatalog(root)
  return { root, loaded: { ...loaded, catalog: [...loaded.catalog, ...extraCatalog] } }
}

const QR_TICKET_CONTRACT = `
export const AuthRoutes = {
  QR_TICKET: '/auth/qr/ticket',
} as const
`

/** 计划内豁免的样板条目（H0 冻结、Q1 落地），用例按需覆盖字段 */
const PLANNED_QR_TICKET: IPlannedContractRoute = {
  key: 'AuthRoutes.QR_TICKET',
  owner: 'auth-kernel/Q1',
  reason: '端点批次未落地，路由/错误码先冻结',
  expiresAt: '2027-06-30',
}

const NOW = new Date('2026-12-12T00:00:00.000Z')

function plannedRoute(overrides: Partial<IPlannedContractRoute> = {}): IPlannedContractRoute {
  return { ...PLANNED_QR_TICKET, ...overrides }
}

/**
 * 夹具判定：默认关掉真实仓库的计划豁免表 —— 夹具树里没有那些 AuthRoutes 常量，
 * 用生产登记表只会得到一片「不存在的常量」噪音，反而盖住夹具要证明的判据。
 */
function fixtureFindings(root: string, options: IRouteParityOptions = {}): IRouteParityFinding[] {
  return collectFindings(root, undefined, { plannedRoutes: [], ...options })
}

describe('contract-routes —— 真实仓库', () => {
  it('本仓当前零问题（这条会在路由 / contract 漂移时先红）', () => {
    expect(collectFindings(REPO_ROOT)).toEqual([])
  })

  it('计划内豁免登记表全部生效：真实常量、字段齐全、未过期、尚未实现', () => {
    const loaded = loadRouteCatalog(REPO_ROOT)
    const evaluation = evaluatePlannedContractRoutes(
      PLANNED_CONTRACT_ROUTES,
      loaded.entries,
      loaded.catalog,
      new Date(),
    )

    // 不存在的常量 / 缺 owner、reason、expiresAt / 过期 / stale 都会在这里出 finding
    expect(evaluation.findings).toEqual([])
    // 每条登记当前都必须真的对应一个 orphan（实现一条就该删一条，否则 stale 会红）
    expect(evaluation.exemptKeys.size).toBe(PLANNED_CONTRACT_ROUTES.length)
  })

  it('扫描面规模有下限（扫描器退回空集时本守卫必须报警，而不是「全都对」）', () => {
    const loaded = loadRouteCatalog(REPO_ROOT)
    const routes = loaded.catalog.reduce((total, entry) => total + entry.routes.length, 0)
    const generated = loaded.catalog.reduce(
      (total, entry) =>
        total + entry.routes.filter((route) => route.generatedBy !== undefined).length,
      0,
    )
    expect(loaded.catalog.length).toBeGreaterThan(20)
    expect(routes).toBeGreaterThan(100)
    expect(generated).toBeGreaterThan(20)
    expect(loaded.entries.length).toBeGreaterThan(50)
  })
})

describe('contract-routes —— 夹具正对照', () => {
  it('最小合法树（字面量 + CRUD 展开 + 常量引用）零问题', () => {
    expect(fixtureFindings(makeRepo())).toEqual([])
  })
})

describe('contract-routes —— 夹具反例（每条判据都要能红）', () => {
  it('contract 前缀值写错 ⇒ 前缀缺常量 + 反孤儿 + 路由未覆盖', () => {
    const root = makeRepo({
      contractRoutes: DEFAULT_CONTRACT_ROUTES.replace(
        "DEMO: '/system/demo'",
        "DEMO: '/system/demo-typo'",
      ),
    })
    const details = fixtureFindings(root).map((finding) => finding.detail)

    expect(details.some((detail) => detail.includes('controller 前缀 /system/demo'))).toBe(true)
    expect(details.some((detail) => detail.includes('SystemRoutes.DEMO=/system/demo-typo'))).toBe(
      true,
    )
    expect(details.some((detail) => detail.includes('/system/demo/list'))).toBe(true)
  })

  it('路由占位名从 :id 改成 :idd ⇒ 报「段形相同但占位名不一致」', () => {
    const root = makeRepo({
      controllers: {
        ...CONTROLLERS,
        'demo.controller.ts': CONTROLLERS['demo.controller.ts']!.replace(':id/lock', ':idd/lock'),
      },
    })
    const details = fixtureFindings(root).map((finding) => finding.detail)

    // 前缀值兜底让覆盖断言仍然绿，能红的只有占位名一致性
    expect(details.some((detail) => detail.includes('未覆盖'))).toBe(false)
    expect(
      details.some(
        (detail) =>
          detail.includes('SystemEndpointRoutes.DEMO_LOCK=/system/demo/{id}/lock') &&
          detail.includes('占位名不一致'),
      ),
    ).toBe(true)
  })

  it('contract 占位名从 {id} 改成 {idd} ⇒ 同样报「段形相同但占位名不一致」（反向）', () => {
    const root = makeRepo({
      contractRoutes: DEFAULT_CONTRACT_ROUTES.replace(
        "DEMO_LOCK: '/system/demo/{id}/lock'",
        "DEMO_LOCK: '/system/demo/{idd}/lock'",
      ),
    })
    const details = fixtureFindings(root).map((finding) => finding.detail)

    expect(details.some((detail) => detail.includes('未覆盖'))).toBe(false)
    expect(
      details.some(
        (detail) =>
          detail.includes('SystemEndpointRoutes.DEMO_LOCK=/system/demo/{idd}/lock') &&
          detail.includes('占位名不一致'),
      ),
    ).toBe(true)
  })

  it('crud field 实参改名后，代表形态缺失 ⇒ 报红', () => {
    const root = makeRepo({
      controllers: {
        ...CONTROLLERS,
        'locale.controller.ts': CONTROLLERS['locale.controller.ts']!.replace(
          "@WalnutAdminDecoratorDelete('key')",
          "@WalnutAdminDecoratorDelete('idd')",
        ),
      },
    })
    const details = fixtureFindings(root).map((finding) => finding.detail)

    expect(details.some((detail) => detail.includes('Delete /system/locale/:key'))).toBe(true)
  })

  it('crud 工厂锚点失效（Post(list) 改成 Post(query)）⇒ 扫描器 fail loudly（不是静默按旧规则）', () => {
    const root = makeRepo({
      crudOverrides: { 'list.ts': `export const list = () => applyDecorators(Post('query'))\n` },
    })

    expect(() => collectFindings(root)).toThrow(RouteScanError)
    expect(() => collectFindings(root)).toThrow(/找不到展开规则锚点/)
  })

  it('扫描面为空（没有 controller）⇒ 基础面报警', () => {
    const details = fixtureFindings(makeRepo({ controllers: {} })).map((finding) => finding.detail)
    expect(details.some((detail) => detail.includes('controller 文件数为 0'))).toBe(true)
  })

  it('contract 分组形态变化（计算值）⇒ 扫描器 fail loudly', () => {
    const root = makeRepo({
      contractRoutes: `export const SystemRoutes = {
  DEMO: '/' + 'system/demo',
  LOCALE: '/system/locale',
  ROLE: '/system/role',
} as const
`,
    })
    expect(() => collectFindings(root)).toThrow(RouteScanError)
  })
})

describe('contract-routes —— 计划内未落地路由的时间盒豁免', () => {
  it('命中豁免的 orphan 被过滤（精确 Group.KEY + 未过期）', () => {
    const { root, loaded } = loadedWith(QR_TICKET_CONTRACT)

    const findings = collectFindings(root, loaded, {
      now: NOW,
      plannedRoutes: [plannedRoute()],
    })

    expect(findings).toEqual([])
  })

  it('未登记的 orphan 仍然报（豁免不做前缀 / 模糊匹配）', () => {
    const { root, loaded } = loadedWith(`
export const AuthRoutes = {
  QR_TICKET: '/auth/qr/ticket',
  QR_CANCEL: '/auth/qr/cancel',
} as const
`)

    const details = collectFindings(root, loaded, {
      now: NOW,
      plannedRoutes: [plannedRoute()],
    }).map((finding) => finding.detail)

    expect(details.some((detail) => detail.includes('AuthRoutes.QR_TICKET'))).toBe(false)
    expect(details.some((detail) => detail.includes('AuthRoutes.QR_CANCEL=/auth/qr/cancel'))).toBe(
      true,
    )
  })

  it('过期即红，且对应 orphan 不再被豁免（fail closed）', () => {
    const { root, loaded } = loadedWith(QR_TICKET_CONTRACT)

    const details = collectFindings(root, loaded, {
      now: NOW,
      plannedRoutes: [plannedRoute({ expiresAt: '2026-01-01' })],
    }).map((finding) => finding.detail)

    expect(
      details.some((detail) => detail.includes('AuthRoutes.QR_TICKET') && detail.includes('过期')),
    ).toBe(true)
    expect(
      details.some(
        (detail) =>
          detail.includes('AuthRoutes.QR_TICKET=/auth/qr/ticket') &&
          detail.includes('不对应任何 controller'),
      ),
    ).toBe(true)
  })

  it('owner / reason / expiresAt 缺一即红，且对应 orphan 不再被豁免', () => {
    const overrides = [
      ['owner', { owner: '' }],
      ['reason', { reason: '' }],
      ['expiresAt', { expiresAt: '' }],
    ] as const

    for (const [field, override] of overrides) {
      const { root, loaded } = loadedWith(QR_TICKET_CONTRACT)
      const details = collectFindings(root, loaded, {
        now: NOW,
        plannedRoutes: [plannedRoute(override)],
      }).map((finding) => finding.detail)

      expect(
        details.some(
          (detail) => detail.includes('AuthRoutes.QR_TICKET') && detail.includes(`缺少 ${field}`),
        ),
        `${field} 为空时没有报红`,
      ).toBe(true)
      expect(
        details.some((detail) => detail.includes('AuthRoutes.QR_TICKET=/auth/qr/ticket')),
        `${field} 为空时 orphan 被错误豁免`,
      ).toBe(true)
    }
  })

  it('expiresAt 不是 ISO 日期 ⇒ 红', () => {
    const { root, loaded } = loadedWith(QR_TICKET_CONTRACT)

    const details = collectFindings(root, loaded, {
      now: NOW,
      plannedRoutes: [plannedRoute({ expiresAt: 'next-year' })],
    }).map((finding) => finding.detail)

    expect(
      details.some(
        (detail) =>
          detail.includes('AuthRoutes.QR_TICKET') && detail.includes('不是可解析的 ISO 日期'),
      ),
    ).toBe(true)
  })

  it('计划路由已有 controller 执行点 ⇒ 报 stale planned route（防止永久白条）', () => {
    const { root, loaded } = loadedWith(QR_TICKET_CONTRACT, [
      {
        file: 'apps/api/src/modules/qr.controller.ts',
        className: 'QrController',
        prefix: 'auth/qr',
        compositeDecorators: [],
        routes: [{ verb: 'Post', handler: 'ticket', path: 'ticket', fullPath: '/auth/qr/ticket' }],
      },
    ])

    const details = collectFindings(root, loaded, {
      now: NOW,
      plannedRoutes: [plannedRoute()],
    }).map((finding) => finding.detail)

    expect(
      details.some(
        (detail) =>
          detail.includes('stale planned route') && detail.includes('AuthRoutes.QR_TICKET'),
      ),
    ).toBe(true)
  })

  it('登记了 contract 中不存在的常量 ⇒ 红（豁免不能挂在幽灵常量上）', () => {
    const { root, loaded } = loadedWith(QR_TICKET_CONTRACT)

    const details = collectFindings(root, loaded, {
      now: NOW,
      plannedRoutes: [plannedRoute({ key: 'AuthRoutes.QR_GHOST' })],
    }).map((finding) => finding.detail)

    expect(details.some((detail) => detail.includes('不存在的常量 AuthRoutes.QR_GHOST'))).toBe(true)
  })
})

describe('route-scan —— 单点判据（直接钉纯函数，避免自测互相掩护）', () => {
  it('pattern 匹配要求占位名逐段同名（C4 / P2-1；C9 起 `{id}` 与 `:id` 同义）', () => {
    // contract 侧 `{}` ↔ Nest 侧 `:`：语法不同、名字相同 ⇒ 匹配
    expect(matchesRoutePattern('/system/device/{id}/lock', '/system/device/:id/lock')).toBe(true)
    expect(matchesRoutePattern('/system/device/{id}/lock', '/system/device/:idd/lock')).toBe(false)
    // 反向：contract 占位名写错，路由侧正确 ⇒ 也必须不匹配
    expect(matchesRoutePattern('/system/device/{idd}/lock', '/system/device/:id/lock')).toBe(false)
    // 同语法仍是逐段同名
    expect(matchesRoutePattern('/system/device/:id/lock', '/system/device/:idd/lock')).toBe(false)
    // 字面量段 ↔ 模板段仍然允许（方法常量 ↔ 带参路由的既有口径）
    expect(matchesRoutePattern('/app/key/current/AES_KEY_URL', '/app/key/current/:type')).toBe(true)
    // `:id(\\d+)` 的正则体只当通配，但名字仍要一致
    expect(matchesRoutePattern('/x/{id}', '/x/:id(\\d+)')).toBe(true)
    expect(matchesRoutePattern('/x/{idd}', '/x/:id(\\d+)')).toBe(false)
  })

  it('isContractValueAnchored：占位名不同不算锚定', () => {
    expect(isContractValueAnchored('/x/{id}/lock', new Set(), ['/x/:id/lock'])).toBe(true)
    expect(isContractValueAnchored('/x/{id}/lock', new Set(), ['/x/:idd/lock'])).toBe(false)
    expect(isContractValueAnchored('/x/{idd}/lock', new Set(), ['/x/:id/lock'])).toBe(false)
  })

  it('parseContractGroups：只认 KEY: 字面量单行形态（计算值直接 fail）', () => {
    expect(() => parseContractGroups(`export const X = { A: '/' + 'x' } as const\n`)).toThrow(
      RouteScanError,
    )
  })

  it('parseCompositeBindings：import 别名直接 fail（按名字识别，别名会让路由静默消失）', () => {
    expect(() =>
      parseCompositeBindings(
        `import { WalnutAdminDecoratorList as List } from '@walnut-server/crud'\n`,
        'fixture.controller.ts',
      ),
    ).toThrow(RouteScanError)
  })
})

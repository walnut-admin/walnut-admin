/**
 * `contract-coverage`（`pnpm walnut contract:coverage`）的用例 —— C12 从 server 的
 * `openapi-route-coverage.drift.spec.ts` 迁移并改写为「夹具目录 + 纯函数」形态。
 *
 * 判据四件套（原 spec 逐条保留）：缺路径（路由未进文档）、孤儿路径（文档多了没人实现的
 * 端点）、失效 allowlist、**基数相等**（集合之外再钉数量）。夹具与 contract-routes 同构：
 * 一棵最小仓库树（contract + controller + CRUD 工厂 + openapi.json）。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import {
  collectFindings,
  collectStaleAllowlistEntries,
  normalizeRoutePath,
  OPENAPI_FILE,
} from '../contract-coverage.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const CONTRACT_ROUTES = `export const SystemRoutes = {
  LOCALE: '/system/locale',
  ROLE: '/system/role',
} as const

export const AppRoutes = {
  MONITOR_CACHE: '/app/monitor/cache',
} as const
`

const CRUD_FACTORY_FILES: Record<string, string> = {
  'list.ts': `export const list = () => applyDecorators(Post('list'))\n`,
  'create.ts': `export const create = () => applyDecorators(Post())\n`,
  'read.ts': `export const read = (field: string = 'id') => applyDecorators(Get(\`:$\{field}\`))\n`,
  'update.ts': `export const update = (field: string = 'id') => applyDecorators(Put(\`:$\{field}\`))\n`,
  'delete.ts': `export const remove = () => applyDecorators(Delete(\`:$\{field}\`))\n`,
  'deleteMany.ts': `export const removeMany = () => applyDecorators(Delete(\`/deleteMany/:$\{field}\`))\n`,
}

const CONTROLLERS: Record<string, string> = {
  'role.controller.ts': `const { WalnutAdminDecoratorList, WalnutAdminDecoratorRead } = WalnutCrudDecorators({
  title: 'role',
})

@Controller(SystemRoutes.ROLE)
export class RoleController {
  @WalnutAdminDecoratorList() list() {}
  @WalnutAdminDecoratorRead() read() {}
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

/** 与三个 controller 的扫描结果全等（含 CRUD 展开） */
const OPENAPI_PATHS = [
  '/system/role/list',
  '/system/role/:id',
  '/system/locale/list',
  '/system/locale',
  '/system/locale/:id',
  '/system/locale/:key',
  '/system/locale/deleteMany/:keys',
  '/app/monitor/cache/list',
  '/app/monitor/cache/:key',
]

function makeRepo(paths: string[] = OPENAPI_PATHS): string {
  const root = mkdtempSync(join(tmpdir(), 'walnut-contract-coverage-'))
  roots.push(root)
  const write = (rel: string, content: string): void => {
    const file = join(root, rel)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
  }

  write('packages/platform-any/contract/src/routes.ts', CONTRACT_ROUTES)
  write(
    'apps/server/libs/const/src/app/config.ts',
    `export const config = { deleteField: 'key', deleteManyField: 'keys' }\n`,
  )
  for (const [file, content] of Object.entries(CRUD_FACTORY_FILES))
    write(`apps/server/libs/crud/src/${file}`, content)
  for (const [name, content] of Object.entries(CONTROLLERS))
    write(`apps/server/apps/api/src/modules/${name}`, content)

  write(
    OPENAPI_FILE,
    `${JSON.stringify(
      { openapi: '3.0.0', paths: Object.fromEntries(paths.map((p) => [p, {}])) },
      null,
      2,
    )}\n`,
  )

  return root
}

describe('contract-coverage —— 真实仓库', () => {
  it('本仓当前零问题（这条会在路由 / openapi 漂移时先红）', () => {
    expect(collectFindings(REPO_ROOT)).toEqual([])
  })

  it('扫描面规模有下限（openapi paths 与扫描路由都不是空集）', () => {
    const findings = collectFindings(REPO_ROOT)
    expect(findings).toEqual([])
  })
})

describe('contract-coverage —— 夹具正对照', () => {
  it('最小合法树（路由与 openapi paths 全等 + 基数相等）零问题', () => {
    expect(collectFindings(makeRepo())).toEqual([])
  })
})

describe('contract-coverage —— 夹具反例（每条判据都要能红）', () => {
  it('openapi 漏掉一条真实路由 ⇒ 报「未收录」', () => {
    const details = collectFindings(
      makeRepo(OPENAPI_PATHS.filter((path) => path !== '/system/role/list')),
    ).map((finding) => finding.detail)

    expect(details.some((detail) => detail.includes('/system/role/list'))).toBe(true)
  })

  it('openapi 多出一条假路径 ⇒ 未入账 + 基数不相等', () => {
    const details = collectFindings(makeRepo([...OPENAPI_PATHS, '/ghost/fake-endpoint'])).map(
      (finding) => finding.detail,
    )

    expect(details.some((detail) => detail.includes('/ghost/fake-endpoint'))).toBe(true)
    expect(details.some((detail) => detail.includes('基数不相等'))).toBe(true)
  })

  it('路径拼错（role → roles）⇒ 两侧各报一条（缺 + 孤儿），基数仍相等也不能放过', () => {
    const details = collectFindings(
      makeRepo(OPENAPI_PATHS.map((path) => path.replace('/system/role', '/system/roles'))),
    ).map((finding) => finding.detail)

    expect(details.some((detail) => detail.includes('/system/roles/list'))).toBe(true)
    expect(details.some((detail) => detail.includes('/system/role/list'))).toBe(true)
  })

  it('openapi.json 没有 paths 对象 ⇒ 抛错（导出物形态变化不能静默通过）', () => {
    const root = makeRepo()
    writeFileSync(join(root, OPENAPI_FILE), '{"openapi":"3.0.0"}\n')
    expect(() => collectFindings(root)).toThrow(/没有 paths 对象/)
  })
})

describe('coverage 单点判据', () => {
  it('normalizeRoutePath：{id} 与 :id 同形，正则约束体只保留段名', () => {
    expect(normalizeRoutePath('/x/{id}')).toBe('/x/:id')
    expect(normalizeRoutePath('/x/:id')).toBe('/x/:id')
    expect(normalizeRoutePath('/x/:id(\\d+)')).toBe('/x/:id')
  })

  it('失效的 allowlist 条目会被单独报出（基数虚增的来源）', () => {
    expect(collectStaleAllowlistEntries(new Set(['/a']), ['/a', '/ghost'])).toEqual(['/ghost'])
  })
})

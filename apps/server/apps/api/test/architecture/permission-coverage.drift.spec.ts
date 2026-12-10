import type { IRouteCoverageExemption } from './permission-coverage.registry'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { ROUTE_COVERAGE_EXEMPTIONS } from './permission-coverage.registry'

/**
 * P0-3（2026-12-10）：**授权覆盖门禁** —— 机械版。
 *
 * 背景：`permission.guard` 在 handler 没有权限元数据时直接放行（只打 warn），所以
 * 「新增 controller 忘了挂 `@HasPermission`」不会红、默认对所有登录用户开放。
 * `/auth/keys` 就是这样把 vendor key 暴露给了任意登录用户（AUTHZ-11）。
 *
 * 判据：
 * 1. 扫描 `apps/api/src/**\/*.controller.ts` 里的全部 HTTP handler（`@Get/@Post/...`）；
 * 2. `@WalnutAdminGuardJwtFree()` / `@WalnutAdminGuardJwtOptional()` 视为公开端点，
 *    不要求授权元数据（匿名可达是显式声明，不是漏挂）；
 * 3. 其余 handler 必须在**类级或方法级**挂 `WalnutAdminDecoratorHasPermission` 或
 *    `WalnutAdminDecoratorHasRole`（权限点 / 角色限制都算授权元数据）；
 * 4. 没有授权元数据的，必须命中 `permission-coverage.registry.ts` 的豁免登记
 *    （owner + reason + expiresAt）。
 *
 * 反假绿（同样三条）：
 * - 豁免表里的 handler 必须真实存在（删端点不删登记 → 红）；
 * - 豁免不能过期（expiresAt < 今天 → 红）；
 * - 豁免不得重复登记（同一 handler 两条 → 红）。
 *
 * 手段：纯源码 + TypeScript 解析器（不 import 应用代码、不需要 DB / Redis）。
 */

const SERVER_ROOT = process.cwd()
const CONTROLLER_ROOTS = [join(SERVER_ROOT, 'apps/api/src'), join(SERVER_ROOT, 'libs')]

/** 公开端点的显式声明（匿名可达） */
const PUBLIC_DECORATORS = new Set(['WalnutAdminGuardJwtFree', 'WalnutAdminGuardJwtOptional'])

/** 授权元数据（权限点或角色限制；类级/方法级均可） */
const AUTHORIZATION_DECORATORS = new Set([
  'WalnutAdminDecoratorHasPermission',
  'WalnutAdminDecoratorHasRole',
])

/** Nest HTTP 方法装饰器（P1-2 复审：@Sse / @All 也必须纳入扫描） */
const HTTP_DECORATORS = new Set([
  'Get',
  'Post',
  'Put',
  'Patch',
  'Delete',
  'Head',
  'Options',
  'All',
  'Sse',
])

/** 权限元数据的 SetMetadata 直写形态（`app:key:read` 同源；当前无 controller 使用） */
const PERMISSION_METADATA_MARKER = 'WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION'

interface IHandlerInfo {
  key: string
  route: string
  isPublic: boolean
  hasAuthorization: boolean
}

function walkControllerFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue
      walkControllerFiles(full, out)
      continue
    }
    if (entry.isFile() && full.endsWith('.controller.ts')) {
      out.push(full)
    }
  }
  return out
}

/** 装饰器表达式的「名字」：`@Foo(...)` → Foo，`@ns.Foo(...)` → ns.Foo */
function decoratorName(decorator: ts.Decorator): string {
  const expr = decorator.expression
  if (ts.isCallExpression(expr)) {
    return expr.expression.getText()
  }
  return expr.getText()
}

function firstStringArg(decorator: ts.Decorator): string {
  const expr = decorator.expression
  if (!ts.isCallExpression(expr)) return ''
  const [arg] = expr.arguments
  if (arg === undefined) return ''
  if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
    return arg.text
  }
  // 常量引用（SystemRoutes.USER 等）保留源码文本，便于定位
  return arg.getText().replaceAll("'", '').replaceAll('"', '')
}

function collectHandlers(file: string): IHandlerInfo[] {
  const source = readFileSync(file, 'utf8')
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const handlers: IHandlerInfo[] = []

  const visit = (node: ts.Node) => {
    if (ts.isClassDeclaration(node) && node.name) {
      const classDecorators = ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : []
      const classPublic = classDecorators.some((d) => PUBLIC_DECORATORS.has(decoratorName(d)))
      const classAuthorized = classDecorators.some(
        (d) =>
          AUTHORIZATION_DECORATORS.has(decoratorName(d)) ||
          d.getText(sf).includes(PERMISSION_METADATA_MARKER),
      )
      const controllerDecorator = classDecorators.find((d) => decoratorName(d) === 'Controller')
      const controllerPath =
        controllerDecorator === undefined ? '' : firstStringArg(controllerDecorator)

      for (const member of node.members) {
        if (!ts.isMethodDeclaration(member)) continue
        const decorators = ts.canHaveDecorators(member) ? (ts.getDecorators(member) ?? []) : []
        const httpDecorator = decorators.find((d) => HTTP_DECORATORS.has(decoratorName(d)))
        if (httpDecorator === undefined) continue

        const methodName = member.name.getText(sf)
        const methodPath = firstStringArg(httpDecorator)
        const methodPublic = decorators.some((d) => PUBLIC_DECORATORS.has(decoratorName(d)))
        const methodAuthorized = decorators.some(
          (d) =>
            AUTHORIZATION_DECORATORS.has(decoratorName(d)) ||
            d.getText(sf).includes(PERMISSION_METADATA_MARKER),
        )

        handlers.push({
          key: `${node.name.text}.${methodName}`,
          route: `[${decoratorName(httpDecorator)}] ${controllerPath}${methodPath === '' ? '' : `/${methodPath}`}`,
          isPublic: classPublic || methodPublic,
          hasAuthorization: classAuthorized || methodAuthorized,
        })
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sf)
  return handlers
}

/** 文件里带 `@Controller(...)` 的类名（用于「存在未扫描 controller」自检） */
function collectControllerClassNames(file: string): string[] {
  const source = readFileSync(file, 'utf8')
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const names: string[] = []

  const visit = (node: ts.Node) => {
    if (ts.isClassDeclaration(node) && node.name !== undefined) {
      const decorators = ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : []
      if (decorators.some((d) => decoratorName(d) === 'Controller')) {
        names.push(node.name.text)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return names
}

const controllerFiles = CONTROLLER_ROOTS.flatMap((root) => walkControllerFiles(root))
const allHandlers = controllerFiles.flatMap((file) => collectHandlers(file))
const uncovered = allHandlers.filter((h) => !h.isPublic && !h.hasAuthorization)

const exemptionByHandler = new Map<string, IRouteCoverageExemption>()
const duplicateExemptions: string[] = []
const duplicateHandler = new Map<string, number>()
for (const entry of ROUTE_COVERAGE_EXEMPTIONS) {
  duplicateHandler.set(entry.handler, (duplicateHandler.get(entry.handler) ?? 0) + 1)
  if (duplicateHandler.get(entry.handler) === 2) {
    duplicateExemptions.push(entry.handler)
  }
  exemptionByHandler.set(entry.handler, entry)
}

const handlerKeys = new Set(allHandlers.map((h) => h.key))

describe('p0-3 · 授权覆盖门禁（非公开 handler 必须有权限/角色元数据或登记豁免）', () => {
  it('扫描面本身是有牙的（不是空文件集合）', () => {
    expect(controllerFiles.length).toBeGreaterThan(30)
    expect(allHandlers.length).toBeGreaterThan(80)
    // 公开端点必须被识别出来（否则 JwtFree 判据失效）
    expect(allHandlers.some((h) => h.isPublic)).toBe(true)
  })

  it('每个非公开 handler 都有授权元数据，或在豁免表登记', () => {
    const offenders = uncovered.filter((h) => !exemptionByHandler.has(h.key))

    expect(
      offenders,
      [
        '以下非公开 handler 既没有 @WalnutAdminDecoratorHasPermission / @HasRole，',
        '也没有在 apps/api/test/architecture/permission-coverage.registry.ts 登记豁免：',
        ...offenders.map((h) => `  - ${h.key}  ${h.route}`),
        '修法：挂权限点/角色限制；自助端点登记 owner/reason/expiresAt。',
      ].join('\n'),
    ).toEqual([])
  })

  it('豁免登记不悬空：登在表里的 handler 必须真实存在', () => {
    const stale = ROUTE_COVERAGE_EXEMPTIONS.filter((e) => !handlerKeys.has(e.handler)).map(
      (e) => e.handler,
    )

    expect(
      stale,
      `以下豁免登记指向不存在的 handler（删端点时请同步删登记）：\n${stale.join('\n')}`,
    ).toEqual([])
  })

  it('豁免登记不重复', () => {
    expect(duplicateExemptions).toEqual([])
  })

  it('豁免登记未过期（expiresAt 是硬期限，过期必须回看）', () => {
    const today = new Date()
    const expired = ROUTE_COVERAGE_EXEMPTIONS.filter(
      (e) => Number.isNaN(new Date(e.expiresAt).getTime()) || new Date(e.expiresAt) < today,
    ).map((e) => `${e.handler} (expiresAt=${e.expiresAt})`)

    expect(expired, `以下豁免已过期，请续期或改挂权限点：\n${expired.join('\n')}`).toEqual([])
  })

  it('豁免项必须是「未授权且非公开」的 handler（已挂权限/角色的登记必须删掉）', () => {
    const handlerByKey = new Map(allHandlers.map((h) => [h.key, h]))
    const redundant = ROUTE_COVERAGE_EXEMPTIONS.filter((e) => {
      const handler = handlerByKey.get(e.handler)
      return handler !== undefined && (handler.isPublic || handler.hasAuthorization)
    }).map((e) => e.handler)

    expect(
      redundant,
      `以下豁免已冗余（handler 已公开或已有授权元数据）：\n${redundant.join('\n')}`,
    ).toEqual([])
  })

  it('不存在「写了 @Controller 却未被解析」的文件（扫描面自检）', () => {
    const unparsed = controllerFiles.filter((file) => {
      const source = readFileSync(file, 'utf8')
      return source.includes('@Controller(') && collectControllerClassNames(file).length === 0
    })

    expect(unparsed, `以下 controller 文件未被扫描器解析：\n${unparsed.join('\n')}`).toEqual([])
  })

  it('相对路径可打印（失败时可直接定位文件）', () => {
    expect(relative(SERVER_ROOT, CONTROLLER_ROOTS[0]!)).toContain('apps')
  })
})

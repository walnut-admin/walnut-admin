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
 * 1. 扫描 `apps/api/src/**` 与 `libs/**` 下**全部 `.ts` 源文件**（排除 `__tests__` /
 *    `*.spec.ts` / `*.test.ts` / `*.d.ts`），解析出所有带 `@Controller(...)` 的类 ——
 *    **不按文件名过滤**：`foo.routes.ts` / `foo.module.ts` 里的 controller 同样必须被扫到；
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

function isTestFileName(name: string): boolean {
  return name.endsWith('.spec.ts') || name.endsWith('.test.ts') || name.endsWith('.d.ts')
}

/**
 * 全量源文件遍历（**不**按 `.controller.ts` 后缀过滤）。
 *
 * 只排除测试 / 构建产物：`__tests__` / `node_modules` / `dist`，以及
 * `*.spec.ts` / `*.test.ts` / `*.d.ts`。controller 放在 `*.routes.ts` / `*.module.ts`
 * 里也必须进入扫描集 —— 旧实现按后缀收文件，这类文件会整份逃逸。
 */
function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '__tests__')
        continue
      walkSourceFiles(full, out)
      continue
    }
    if (entry.isFile() && entry.name.endsWith('.ts') && !isTestFileName(entry.name)) {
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

/** 源码里带 `@Controller(...)` 的类名（与文件名无关；注释里的文本不会被误认） */
function controllerClassNamesFromSource(source: string, fileName = 'inline.ts'): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true)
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

function collectControllerClassNames(file: string): string[] {
  return controllerClassNamesFromSource(readFileSync(file, 'utf8'), file)
}

const sourceFiles = CONTROLLER_ROOTS.flatMap((root) => walkSourceFiles(root))
const controllerFiles = sourceFiles.filter((file) => collectControllerClassNames(file).length > 0)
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

  it('扫描面覆盖所有含 @Controller 的 .ts 源文件（不按文件名过滤）', () => {
    const expected = CONTROLLER_ROOTS.flatMap((root) => walkSourceFiles(root)).filter(
      (file) => collectControllerClassNames(file).length > 0,
    )
    const actual = new Set(controllerFiles)
    const missing = expected.filter((file) => !actual.has(file))

    expect(missing, `以下含 @Controller 的源文件未被扫描集覆盖：\n${missing.join('\n')}`).toEqual(
      [],
    )

    // 对照组：文件名不是 *.controller.ts 时也必须识别（旧实现的后缀过滤会漏掉）
    expect(
      controllerClassNamesFromSource(
        "import { Controller, Get } from '@nestjs/common'\n@Controller('demo')\nexport class FooRoutes {\n  @Get()\n  x() {}\n}",
        'foo.routes.ts',
      ),
    ).toEqual(['FooRoutes'])
    // 注释里的 @Controller( 文本不能被当成 controller
    expect(
      controllerClassNamesFromSource("// @Controller('fake')\nexport class NotAController {}"),
    ).toEqual([])
  })

  it('相对路径可打印（失败时可直接定位文件）', () => {
    expect(relative(SERVER_ROOT, CONTROLLER_ROOTS[0]!)).toContain('apps')
  })
})

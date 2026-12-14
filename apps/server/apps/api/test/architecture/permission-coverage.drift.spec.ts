import type { IRouteCoverageExemption } from './permission-coverage.registry'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { AUTH_COVERAGE_REGISTRY, ROUTE_COVERAGE_EXEMPTIONS } from './permission-coverage.registry'

/**
 * **授权覆盖门禁**：`/auth/keys` 曾把 vendor key 暴露给任意登录用户。guard 已 fail-closed，
 * 但 CRUD 复合装饰器（`@WalnutAdminDecoratorList()` 等）不挂权限守卫，漏挂 `@HasPermission`
 * 时端点对登录用户裸奔 —— 本 spec 在源码级兜底。
 * 判据：`@Controller` 下每个非 private/protected 方法必须在类级/方法级挂 `@HasPermission`
 * 或 `@HasRole`，或命中 registry 豁免（owner/reason/expiresAt 非空）；CRUD / 未识别 route
 * 装饰器不得靠扫描器不认识逃逸。豁免表里的 handler 必须真实存在（删端点不删登记 → 红）。
 * 手段：纯源码 + TypeScript 解析器（不 import 应用代码、不需要 DB / Redis）。
 */

const SERVER_ROOT = process.cwd()
const CONTROLLER_ROOTS = [join(SERVER_ROOT, 'apps/api/src'), join(SERVER_ROOT, 'libs')]

/**
 * 公开端点的显式声明（匿名可达）。
 * K2：`@Public` 内部组合 JwtFree/JwtOptional，源码里不再要求同时写旧装饰器；
 * 扫描器必须把它当同义公开声明，否则登录入口会被误报成「非公开且无授权元数据」。
 */
const PUBLIC_DECORATORS = new Set([
  'WalnutAdminGuardJwtFree',
  'WalnutAdminGuardJwtOptional',
  'Public',
])

/** 授权元数据（权限点或角色限制；类级/方法级均可） */
const AUTHORIZATION_DECORATORS = new Set([
  'WalnutAdminDecoratorHasPermission',
  'WalnutAdminDecoratorHasRole',
])

/** 仅权限点装饰器（动态授权校验要区分「有权限元数据」与「只有角色」） */
const PERMISSION_DECORATORS = new Set(['WalnutAdminDecoratorHasPermission'])

/**
 * Nest HTTP 方法装饰器（复审：@Sse / @All 也必须纳入扫描）。
 * CRUD 复合装饰器（`WalnutCrudDecorators({...})` 解构出的同名单例）必须在内：
 * 它们由 `applyDecorators(Post('list'), ...)` 组成，源码里看不到 `@Post`，
 * 旧实现直接 `continue` —— 只挂 CRUD 装饰器的 handler 会整片逃出覆盖门禁。
 */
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
  'WalnutAdminDecoratorList',
  'WalnutAdminDecoratorCreate',
  'WalnutAdminDecoratorRead',
  'WalnutAdminDecoratorUpdate',
  'WalnutAdminDecoratorDelete',
  'WalnutAdminDecoratorDeleteMany',
])

/** 私有/保护方法不能被 Nest 路由，不要求授权元数据 */
const NON_HANDLER_MODIFIERS = new Set(['private', 'protected'])

/** 权限元数据的 SetMetadata 直写形态（`app:key:read` 同源；当前仅 AppKeyController 使用） */
const PERMISSION_METADATA_MARKER = 'WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION'

/** 能消费权限元数据的 guard 基类（`@WalnutAdminDecoratorHasPermission` 内部也挂它） */
const PERMISSION_GUARD_BASE = 'WalnutAdminGuardPermission'

/**
 * 显式自定义 guard 白名单：**没有**继承 `WalnutAdminGuardPermission`、但语义等价地
 * 消费权限元数据的 guard。继承基类的 guard（如 `AppKeyCurrentGuard`）由源码自动识别，
 * 不需要登记。新增条目必须能说清「读了什么元数据、在哪个 guard 里判定」。
 */
const PERMISSION_GUARD_WHITELIST = new Set<string>()

interface IHandlerInfo {
  key: string
  route: string
  isPublic: boolean
  hasAuthorization: boolean
  /** 权限元数据（@HasPermission 或裸 SetMetadata(PERMISSION)） */
  hasPermissionMetadata: boolean
  /** 能消费权限元数据的显式 guard（动态授权入口 / 旧式 UseGuards） */
  hasPermissionGuard: boolean
  /** `@DynamicAuthorization`（K5：全局 Authorization 跳过静态权限） */
  hasDynamicAuthorization: boolean
}

function isTestFileName(name: string): boolean {
  return name.endsWith('.spec.ts') || name.endsWith('.test.ts') || name.endsWith('.d.ts')
}

/**
 * 全量源文件遍历（**不**按 `.controller.ts` 后缀过滤）。
 * 只排除测试 / 构建产物：`__tests__` / `node_modules` / `dist`，以及 `*.spec.ts` / `*.test.ts` / `*.d.ts`。controller 放在 `*.routes.ts` / `*.module.ts` 里也必须进入扫描集 —— 旧实现按后缀收文件，这类文件会整份逃逸。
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

/** 装饰器实参里出现的标识符名（`UseGuards(A)` / `UseGuards(ns.A, B)` → A / A,B） */
function decoratorArgumentNames(decorator: ts.Decorator): string[] {
  const expr = decorator.expression
  if (!ts.isCallExpression(expr)) return []
  return expr.arguments.map((arg) => {
    const text = arg.getText()
    return text.split('.').pop() ?? text
  })
}

/** 权限元数据直写照（SetMetadata 或任何把 PERMISSION key 当实参的装饰器） */
function hasPermissionMetadata(decorator: ts.Decorator, sf: ts.SourceFile): boolean {
  return decorator.getText(sf).includes(PERMISSION_METADATA_MARKER)
}

/** 是否挂了「会消费权限元数据」的 guard（类级/方法级 UseGuards 均可） */
function hasPermissionGuard(
  decorators: readonly ts.Decorator[],
  guardNames: ReadonlySet<string>,
): boolean {
  return decorators.some(
    (decorator) =>
      decoratorName(decorator) === 'UseGuards' &&
      decoratorArgumentNames(decorator).some((name) => guardNames.has(name)),
  )
}

/** 类的 `extends` 类型名（去命名空间前缀） */
function extendedTypeNames(node: ts.ClassDeclaration): string[] {
  const extendsClause = node.heritageClauses?.find(
    (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
  )
  if (extendsClause === undefined) return []
  return extendsClause.types.map((type) => {
    const text = type.expression.getText()
    return text.split('.').pop() ?? text
  })
}

/**
 * 收集「能消费权限元数据」的 guard 类名：基类 + 显式白名单 + 源码里**传递继承**
 * 基类的类（`AppKeyCurrentGuard extends WalnutAdminGuardPermission` 属于这一类）。
 * 逐文件解析，闭包展开，避免手写 guard 名单随代码演进而腐烂。
 */
function collectPermissionGuardNames(
  sources: ReadonlyArray<{ source: string; fileName: string }>,
): Set<string> {
  const parents = new Map<string, string[]>()

  for (const { source, fileName } of sources) {
    const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true)
    const visit = (node: ts.Node) => {
      if (ts.isClassDeclaration(node) && node.name !== undefined) {
        const bases = extendedTypeNames(node)
        if (bases.length > 0) parents.set(node.name.text, bases)
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  const guards = new Set<string>([PERMISSION_GUARD_BASE, ...PERMISSION_GUARD_WHITELIST])
  let grew = true
  while (grew) {
    grew = false
    for (const [name, bases] of parents) {
      if (!guards.has(name) && bases.some((base) => guards.has(base))) {
        guards.add(name)
        grew = true
      }
    }
  }
  return guards
}

/**
 * 解析源码里的 handler。**所有非 private/protected 方法**都进入结果集（不要求带已识别的
 * route 装饰器）—— 新路由装饰器拼装方式再多，也不能靠「门禁不认识」逃逸；没有 route
 * 装饰器的方法在失败信息里标 `[none]`，逼着补齐元数据或登记豁免。
 */
function collectHandlersFromSource(
  source: string,
  fileName = 'inline.ts',
  extraGuardNames: ReadonlySet<string> = new Set(),
): IHandlerInfo[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true)
  const handlers: IHandlerInfo[] = []
  // 本文件内声明的 guard 也要能被识别（单测 fixture 常把 guard 与 controller 放一起）
  const permissionGuardNames = new Set<string>([
    ...collectPermissionGuardNames([{ source, fileName }]),
    ...extraGuardNames,
  ])

  const visit = (node: ts.Node) => {
    if (ts.isClassDeclaration(node) && node.name) {
      const classDecorators = ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : []
      const classPublic = classDecorators.some((d) => PUBLIC_DECORATORS.has(decoratorName(d)))
      const classHasAuthorizationDecorator = classDecorators.some((d) =>
        AUTHORIZATION_DECORATORS.has(decoratorName(d)),
      )
      const classHasPermissionDecorator = classDecorators.some((d) =>
        PERMISSION_DECORATORS.has(decoratorName(d)),
      )
      const classHasPermissionMetadata = classDecorators.some((d) => hasPermissionMetadata(d, sf))
      const classHasPermissionGuard = hasPermissionGuard(classDecorators, permissionGuardNames)
      const classHasDynamicAuthorization = classDecorators.some(
        (d) => decoratorName(d) === 'DynamicAuthorization',
      )
      const controllerDecorator = classDecorators.find((d) => decoratorName(d) === 'Controller')
      const controllerPath =
        controllerDecorator === undefined ? '' : firstStringArg(controllerDecorator)

      for (const member of node.members) {
        if (!ts.isMethodDeclaration(member)) continue

        const modifiers = member.modifiers?.map((modifier) => modifier.getText()) ?? []
        if (modifiers.some((modifier) => NON_HANDLER_MODIFIERS.has(modifier))) continue

        const decorators = ts.canHaveDecorators(member) ? (ts.getDecorators(member) ?? []) : []
        const httpDecorator = decorators.find((d) => HTTP_DECORATORS.has(decoratorName(d)))
        const methodName = member.name.getText(sf)
        const route =
          httpDecorator === undefined
            ? `[none] ${controllerPath}/${methodName}`
            : `[${decoratorName(httpDecorator)}] ${controllerPath}${firstStringArg(httpDecorator) === '' ? '' : `/${firstStringArg(httpDecorator)}`}`
        const methodPublic = decorators.some((d) => PUBLIC_DECORATORS.has(decoratorName(d)))
        const methodHasAuthorizationDecorator = decorators.some((d) =>
          AUTHORIZATION_DECORATORS.has(decoratorName(d)),
        )
        const methodHasPermissionDecorator = decorators.some((d) =>
          PERMISSION_DECORATORS.has(decoratorName(d)),
        )
        const methodHasPermissionMetadata = decorators.some((d) => hasPermissionMetadata(d, sf))
        const methodHasDynamicAuthorization = decorators.some(
          (d) => decoratorName(d) === 'DynamicAuthorization',
        )

        // K5：@HasPermission / @HasRole / 裸 SetMetadata(PERMISSION) 都由全局
        // WalnutAdminGuardAuthorization 消费，因此「有元数据」本身即构成覆盖；
        // 动态授权入口另外要求显式 guard（见 dynamic-authorization 校验）。
        const hasPermissionMetadataAnywhere =
          classHasPermissionMetadata || methodHasPermissionMetadata
        const hasPermissionDecoratorAnywhere =
          classHasPermissionDecorator || methodHasPermissionDecorator
        const hasPermissionAnywhere =
          hasPermissionMetadataAnywhere || hasPermissionDecoratorAnywhere
        const hasPermissionGuardAnywhere =
          classHasPermissionGuard || hasPermissionGuard(decorators, permissionGuardNames)
        const hasDynamicAuthorization =
          classHasDynamicAuthorization || methodHasDynamicAuthorization

        handlers.push({
          key: `${node.name.text}.${methodName}`,
          route,
          isPublic: classPublic || methodPublic,
          hasAuthorization:
            classHasAuthorizationDecorator ||
            methodHasAuthorizationDecorator ||
            hasPermissionAnywhere,
          hasPermissionMetadata: hasPermissionAnywhere,
          hasPermissionGuard: hasPermissionGuardAnywhere,
          hasDynamicAuthorization,
        })
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sf)
  return handlers
}

function collectHandlers(
  file: string,
  extraGuardNames: ReadonlySet<string> = new Set(),
): IHandlerInfo[] {
  return collectHandlersFromSource(readFileSync(file, 'utf8'), file, extraGuardNames)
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
/** 全仓源码里的权限 guard 类名（基类 + 显式白名单 + 传递继承基类的自定义 guard） */
const permissionGuardNames = collectPermissionGuardNames(
  sourceFiles.map((file) => ({ source: readFileSync(file, 'utf8'), fileName: file })),
)
const allHandlers = controllerFiles.flatMap((file) => collectHandlers(file, permissionGuardNames))
const uncovered = allHandlers.filter((h) => !h.isPublic && !h.hasAuthorization)

const exemptionByHandler = new Map<string, IRouteCoverageExemption>()
const duplicateExemptions: string[] = []
const duplicateHandler = new Map<string, number>()
for (const entry of ROUTE_COVERAGE_EXEMPTIONS) {
  // 同一 handler 可以同时有 permission-exemption / authenticated-only 两条账本；
  // 重复只按 (kind, handler) 判，避免把合法的双账本误报成重复登记。
  const key = `${entry.kind}:${entry.handler}`
  duplicateHandler.set(key, (duplicateHandler.get(key) ?? 0) + 1)
  if (duplicateHandler.get(key) === 2) {
    duplicateExemptions.push(key)
  }
  exemptionByHandler.set(entry.handler, entry)
}

const handlerKeys = new Set(allHandlers.map((h) => h.key))

/**
 * K5：全局 Authorization 是 `@HasPermission` / `@HasRole` 的唯一执行点。
 * 门禁必须同时确认它真的注册在组合根 —— 否则「有元数据」只是死数据。
 */
const APP_MODULE_FILE = join(SERVER_ROOT, 'apps/api/src/app/app.module.ts')
const appModuleSource = readFileSync(APP_MODULE_FILE, 'utf8')
const GLOBAL_AUTHORIZATION_REGISTERED = appModuleSource.includes(
  'useClass: WalnutAdminGuardAuthorization',
)

const handlerByKey = new Map(allHandlers.map((h) => [h.key, h]))
const dynamicEntries = AUTH_COVERAGE_REGISTRY.filter(
  (entry) => entry.kind === 'dynamic-authorization',
)
const dynamicEntryByHandler = new Map(dynamicEntries.map((entry) => [entry.handler, entry]))
/** 源码里的 `@DynamicAuthorization` 必须与 registry 的 dynamic-authorization 账本一一对应 */
const unregisteredDynamicAuthorization = allHandlers
  .filter((h) => h.hasDynamicAuthorization && !dynamicEntryByHandler.has(h.key))
  .map((h) => `${h.key}  ${h.route}`)

describe('p0-3 · 授权覆盖门禁（非公开 handler 必须有权限/角色元数据或登记豁免）', () => {
  it('扫描面本身是有牙的（不是空文件集合）', () => {
    expect(controllerFiles.length).toBeGreaterThan(30)
    expect(allHandlers.length).toBeGreaterThan(80)
    // 公开端点必须被识别出来（否则 JwtFree 判据失效）
    expect(allHandlers.some((h) => h.isPublic)).toBe(true)
    expect(allHandlers.some((h) => h.hasAuthorization)).toBe(true)
    expect(dynamicEntries.length).toBeGreaterThan(0)
  })

  it('k5：全局 WalnutAdminGuardAuthorization 注册在组合根（metadata 才有执行点）', () => {
    expect(
      GLOBAL_AUTHORIZATION_REGISTERED,
      'apps/api/src/app/app.module.ts 缺少 APP_GUARD useClass: WalnutAdminGuardAuthorization —— @HasPermission / @HasRole 只写 metadata 后不会被执行',
    ).toBe(true)
  })

  it('dynamic-authorization：源码 @DynamicAuthorization 与账本一一对应，且显式动态 guard + 权限元数据齐备', () => {
    expect(
      unregisteredDynamicAuthorization,
      `以下 handler 挂了 @DynamicAuthorization 但未在 permission-coverage.registry.ts 登记：\n${unregisteredDynamicAuthorization.join('\n')}`,
    ).toEqual([])

    const offenders = dynamicEntries
      .filter((entry) => {
        const handler = handlerByKey.get(entry.handler)
        return (
          handler === undefined ||
          handler.isPublic ||
          !handler.hasDynamicAuthorization ||
          !handler.hasPermissionMetadata ||
          !handler.hasPermissionGuard
        )
      })
      .map((entry) => `${entry.handler} (${entry.kind})`)

    expect(
      offenders,
      [
        '以下 dynamic-authorization 登记不成立（需要：真实 handler + 非 Public +',
        '@DynamicAuthorization + 权限元数据 + 显式消费权限的 guard）：',
        ...offenders,
      ].join('\n'),
    ).toEqual([])
  })

  it('动态授权装饰器形态可被扫描识别（动态 guard + 静态权限元数据）', () => {
    const handlers = collectHandlersFromSource(`
import { Controller, Get, SetMetadata, UseGuards } from '@nestjs/common'
import { WalnutAdminConstDecoratorPermissionMetadataKey } from '@walnut-server/const/decorator/permissions'
import { WalnutAdminGuardPermission } from '@walnut-server/guards'

class DynamicGuard extends WalnutAdminGuardPermission {}

@Controller('dynamic')
export class DynamicController {
  @Get()
  @UseGuards(DynamicGuard)
  @DynamicAuthorization({ owner: 'x', reason: 'y', expiresAt: '2027-06-30' })
  @SetMetadata(WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION, 'app:key:read')
  read() {}
}
`)

    expect(handlers[0]).toMatchObject({
      key: 'DynamicController.read',
      hasDynamicAuthorization: true,
      hasPermissionMetadata: true,
      hasPermissionGuard: true,
      hasAuthorization: true,
    })
  })

  it('crud 复合装饰器不能绕过覆盖门禁（只挂 @WalnutAdminDecoratorList 的方法必须被扫到）', () => {
    const handlers = collectHandlersFromSource(`
import { Controller } from '@nestjs/common'
import { WalnutAdminDecoratorList } from '@walnut-server/crud'

@Controller('crud-bypass')
export class CrudBypassController {
  @WalnutAdminDecoratorList()
  list() {}
}
`)

    expect(handlers).toEqual([
      {
        key: 'CrudBypassController.list',
        route: '[WalnutAdminDecoratorList] crud-bypass',
        isPublic: false,
        hasAuthorization: false,
        hasPermissionMetadata: false,
        hasPermissionGuard: false,
        hasDynamicAuthorization: false,
      },
    ])
  })

  it('k5：裸 SetMetadata(PERMISSION) 由全局 Authorization 消费 → 构成覆盖', () => {
    // 与 AppKeyController 同形态：metadata 是唯一执行输入，不再要求方法级 UseGuards。
    const handlers = collectHandlersFromSource(`
import { Controller, Get, SetMetadata } from '@nestjs/common'
import { WalnutAdminConstDecoratorPermissionMetadataKey } from '@walnut-server/const/decorator/permissions'

@Controller('bare-metadata')
export class BareMetadataController {
  @Get()
  @SetMetadata(WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION, 'app:key:read')
  read() {}
}
`)

    expect(handlers).toEqual([
      {
        key: 'BareMetadataController.read',
        route: '[Get] bare-metadata',
        isPublic: false,
        hasAuthorization: true,
        hasPermissionMetadata: true,
        hasPermissionGuard: false,
        hasDynamicAuthorization: false,
      },
    ])
  })

  it('k5：@HasPermission / @HasRole 不再是「元数据 + UseGuards」双条件', () => {
    const handlers = collectHandlersFromSource(`
import { Controller, Get } from '@nestjs/common'
import { WalnutAdminDecoratorHasPermission, WalnutAdminDecoratorHasRole } from '@walnut-server/guards'

@Controller('pure-metadata')
export class PureMetadataController {
  @Get()
  @WalnutAdminDecoratorHasPermission('app:key:read')
  @WalnutAdminDecoratorHasRole('admin')
  read() {}
}
`)

    expect(handlers[0]).toMatchObject({
      key: 'PureMetadataController.read',
      isPublic: false,
      hasAuthorization: true,
      hasPermissionMetadata: true,
      hasPermissionGuard: false,
    })
  })

  it('方法级 SetMetadata + UseGuards(WalnutAdminGuardPermission) → 覆盖（显式 guard 仍被识别）', () => {
    const handlers = collectHandlersFromSource(`
import { Controller, Get, SetMetadata, UseGuards } from '@nestjs/common'
import { WalnutAdminConstDecoratorPermissionMetadataKey } from '@walnut-server/const/decorator/permissions'
import { WalnutAdminGuardPermission } from '@walnut-server/guards'

@Controller('guarded-metadata')
export class GuardedMetadataController {
  @Get()
  @UseGuards(WalnutAdminGuardPermission)
  @SetMetadata(WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION, 'app:key:read')
  read() {}
}
`)

    expect(handlers[0]?.hasAuthorization).toBe(true)
    expect(handlers[0]?.hasPermissionGuard).toBe(true)
  })

  it('继承权限基类的自定义 guard + SetMetadata（AppKeyCurrentGuard 形态）→ 识别为动态执行点', () => {
    const handlers = collectHandlersFromSource(`
import { Controller, Get, SetMetadata, UseGuards } from '@nestjs/common'
import { WalnutAdminConstDecoratorPermissionMetadataKey } from '@walnut-server/const/decorator/permissions'
import { WalnutAdminGuardPermission } from '@walnut-server/guards'

class AppKeyCurrentGuard extends WalnutAdminGuardPermission {}

@Controller('custom-guard')
export class CustomGuardController {
  @Get()
  @UseGuards(AppKeyCurrentGuard)
  @SetMetadata(WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION, 'app:key:read')
  read() {}
}
`)

    expect(handlers[0]?.hasAuthorization).toBe(true)
    expect(handlers[0]?.hasPermissionGuard).toBe(true)
  })

  it('无关 guard + SetMetadata → 仍覆盖：全局 Authorization 才是执行点，不被 guard 名单掩盖', () => {
    const handlers = collectHandlersFromSource(`
import { Controller, Get, SetMetadata, UseGuards } from '@nestjs/common'
import { WalnutAdminConstDecoratorPermissionMetadataKey } from '@walnut-server/const/decorator/permissions'

class UnrelatedGuard {}

@Controller('wrong-guard')
export class WrongGuardController {
  @Get()
  @UseGuards(UnrelatedGuard)
  @SetMetadata(WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION, 'app:key:read')
  read() {}
}
`)

    expect(handlers[0]?.hasAuthorization).toBe(true)
    // 无关 guard 不被误认成权限 guard —— 动态授权校验仍会要求显式执行点
    expect(handlers[0]?.hasPermissionGuard).toBe(false)
  })

  it('类级 UseGuards(WalnutAdminGuardPermission) 也能覆盖方法级 SetMetadata', () => {
    const handlers = collectHandlersFromSource(`
import { Controller, Get, SetMetadata, UseGuards } from '@nestjs/common'
import { WalnutAdminConstDecoratorPermissionMetadataKey } from '@walnut-server/const/decorator/permissions'
import { WalnutAdminGuardPermission } from '@walnut-server/guards'

@Controller('class-guard')
@UseGuards(WalnutAdminGuardPermission)
export class ClassGuardController {
  @Get()
  @SetMetadata(WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION, 'app:key:read')
  read() {}
}
`)

    expect(handlers[0]?.hasAuthorization).toBe(true)
    expect(handlers[0]?.hasPermissionGuard).toBe(true)
  })

  it('@Controller 下没有路由装饰器的方法同样要授权元数据或豁免（未知装饰器逃逸面）', () => {
    const handlers = collectHandlersFromSource(`
import { Controller } from '@nestjs/common'

@Controller('mystery')
export class MysteryController {
  doSomething() {}

  private helper() {}
}
`)

    expect(handlers.map((handler) => handler.key)).toEqual(['MysteryController.doSomething'])
    expect(handlers[0]?.hasAuthorization).toBe(false)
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

  it('豁免登记带非空 owner/reason（不能只留一个 handler 名）', () => {
    const incomplete = ROUTE_COVERAGE_EXEMPTIONS.filter(
      (e) => e.owner.trim() === '' || e.reason.trim() === '',
    ).map((e) => e.handler)

    expect(incomplete, `以下豁免登记缺 owner/reason：\n${incomplete.join('\n')}`).toEqual([])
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

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import {
  AppRoutes,
  AuthRoutes,
  SecurityRoutes,
  SharedRoutes,
  SystemEndpointRoutes,
  SystemRoutes,
} from '@walnut/contract'
import ts from 'typescript'

/**
 * 授权矩阵扫描器：从源码生成「每个 @HasPermission handler → 真实 HTTP 请求形状」。
 * 扫 apps/api/src + libs 的 controller；路由认显式谓词、@Sse（isStream）与 CRUD 复合
 * 装饰器；权限元数据认 @HasPermission（**类级 + 方法级**）与直写 SetMetadata。
 * R2-B2：scope 按模块族拆分；JwtFree/JwtOptional 标 isPublic。公开/SSE 不执行。
 */
export type AuthorizationMatrixVerb = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface IAuthorizationMatrixCase {
  /** `<ControllerClassName>.<handlerName>` */
  handler: string
  verb: AuthorizationMatrixVerb
  /** 完整路由（无 API 前缀），`:param` 占位保留，运行时替换成 concrete 值 */
  path: string
  /** 装饰器实参原文（`SystemPermissions.USER.LIST` 这类常量引用也保留） */
  permission: string[]
  /** 同 handler 是否还挂了 `@HasRole`（least-privilege actor 可能先被 40106 拦下） */
  hasRole: boolean
  /** 额外路由级 guard（`FunctionalGuard` 等），排障时用 */
  extraGuards: string[]
  /**
   * 匿名可达（类/方法级 `WalnutAdminGuardJwtFree` / `WalnutAdminGuardJwtOptional`）。
   * 公开 handler 不进入执行集 —— 用零权限 actor 断言 40105 会得到假红。
   */
  isPublic: boolean
  /**
   * 流式端点（`@Sse` 等无法用普通 HTTP JSON 断言的面）。同理不进执行集，
   * 但仍在元数据扫描/覆盖门禁里。
   */
  isStream: boolean
  /**
   * 模块族：
   * - `auth-system`：`apps/api/src/modules/{auth,system}/**`（本批执行）
   * - `app-domain`：`libs/app-domain/**` + `apps/api/src/modules/app/**`（本批执行）
   * - `security`：`apps/api/src/modules/security/**`
   * - `techniques`：`apps/api/src/modules/techniques/**`
   * - `shared`：其余（shared / 未归类）
   */
  scope: AuthorizationMatrixScope
  /** 源文件（相对 apps/server，出错时定位） */
  file: string
}

export type AuthorizationMatrixScope =
  | 'auth-system'
  | 'app-domain'
  | 'security'
  | 'techniques'
  | 'shared'

interface IRouteSpec {
  verb: AuthorizationMatrixVerb
  methodPath: string
  isStream: boolean
}

const HTTP_ROUTE_DECORATORS = new Set(['Get', 'Post', 'Put', 'Patch', 'Delete'])
/** 流式端点：`@Sse` 的 HTTP 面是 `text/event-stream`，不能按普通 JSON 响应断言 */
const STREAM_ROUTE_DECORATORS = new Set(['Sse'])
/** 匿名可达的显式声明（与 permission-coverage 门禁同一份判据） */
const PUBLIC_DECORATORS = new Set(['WalnutAdminGuardJwtFree', 'WalnutAdminGuardJwtOptional'])
const CRUD_ROUTE_DECORATORS = new Set([
  'WalnutAdminDecoratorCreate',
  'WalnutAdminDecoratorRead',
  'WalnutAdminDecoratorUpdate',
  'WalnutAdminDecoratorList',
  'WalnutAdminDecoratorDelete',
  'WalnutAdminDecoratorDeleteMany',
])
const ROUTE_NAMESPACES: Record<string, Record<string, string>> = {
  AppRoutes,
  AuthRoutes,
  SecurityRoutes,
  SharedRoutes,
  SystemEndpointRoutes,
  SystemRoutes,
}

const MODULES_ROOTS = ['apps/api/src', 'libs'] as const

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (['node_modules', 'dist', '__tests__'].includes(entry.name)) continue
      walkSourceFiles(full, out)
      continue
    }
    if (
      entry.isFile() &&
      entry.name.endsWith('.ts') &&
      !/\.(?:spec|test|d)\.ts$/.test(entry.name)
    ) {
      out.push(full)
    }
  }
  return out
}

function decoratorName(decorator: ts.Decorator): string {
  const expression = decorator.expression
  return ts.isCallExpression(expression) ? expression.expression.getText() : expression.getText()
}

function decoratorArguments(decorator: ts.Decorator): readonly ts.Expression[] {
  return ts.isCallExpression(decorator.expression) ? decorator.expression.arguments : []
}

function literalText(expression: ts.Expression): string | null {
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
    return expression.text
  }
  return null
}

/** 路由实参：字符串字面量或 `Ns.KEY` 常量引用；解析不了就让扫描器显式失败 */
function resolveRouteExpression(expression: ts.Expression, label: string): string {
  const literal = literalText(expression)
  if (literal !== null) return literal

  const text = expression.getText()
  const [namespace, key, ...rest] = text.split('.')
  if (namespace !== undefined && key !== undefined && rest.length === 0) {
    const value = ROUTE_NAMESPACES[namespace]?.[key]
    if (value !== undefined) return value
  }

  throw new Error(`[authorization-matrix] 无法解析路由实参 ${text}（${label}）`)
}

function joinRoute(prefix: string, methodPath: string): string {
  const left = prefix.replace(/^\/+|\/+$/g, '')
  const right = methodPath.replace(/^\/+/g, '')
  const joined = [left, right].filter((part) => part.length > 0).join('/')
  return joined.length === 0 ? '/' : `/${joined}`
}

function crudRoute(name: string, decorator: ts.Decorator): IRouteSpec {
  const [first] = decoratorArguments(decorator)
  const field = first === undefined ? null : literalText(first)

  switch (name) {
    case 'WalnutAdminDecoratorCreate':
      return { verb: 'POST', methodPath: '', isStream: false }
    case 'WalnutAdminDecoratorList':
      return { verb: 'POST', methodPath: 'list', isStream: false }
    case 'WalnutAdminDecoratorRead':
      return { verb: 'GET', methodPath: `:${field ?? 'id'}`, isStream: false }
    case 'WalnutAdminDecoratorUpdate':
      return { verb: 'PUT', methodPath: `:${field ?? 'id'}`, isStream: false }
    case 'WalnutAdminDecoratorDelete':
      return { verb: 'DELETE', methodPath: `:${field ?? 'id'}`, isStream: false }
    case 'WalnutAdminDecoratorDeleteMany':
      return {
        verb: 'DELETE',
        methodPath: `deleteMany/:${field ?? 'ids'}`,
        isStream: false,
      }
    default:
      throw new Error(`[authorization-matrix] 未支持的 CRUD 路由装饰器 ${name}`)
  }
}

function routeSpecOf(decorators: readonly ts.Decorator[]): IRouteSpec | null {
  for (const decorator of decorators) {
    const name = decoratorName(decorator)
    if (HTTP_ROUTE_DECORATORS.has(name)) {
      const [first] = decoratorArguments(decorator)
      return {
        verb: name.toUpperCase() as AuthorizationMatrixVerb,
        methodPath: first === undefined ? '' : resolveRouteExpression(first, name),
        isStream: false,
      }
    }
    if (STREAM_ROUTE_DECORATORS.has(name)) {
      const [first] = decoratorArguments(decorator)
      return {
        // `@Sse(path)` 的 HTTP 谓词是 GET（Nest 的 EventSource 语义）
        verb: 'GET',
        methodPath: first === undefined ? '' : resolveRouteExpression(first, name),
        isStream: true,
      }
    }
    if (CRUD_ROUTE_DECORATORS.has(name)) {
      return crudRoute(name, decorator)
    }
  }
  return null
}

function permissionExpressions(decorators: readonly ts.Decorator[]): string[] {
  const expressions: string[] = []

  for (const decorator of decorators) {
    const name = decoratorName(decorator)
    const args = decoratorArguments(decorator)

    if (name === 'WalnutAdminDecoratorHasPermission') {
      const [first] = args
      if (first === undefined) continue
      if (ts.isArrayLiteralExpression(first)) {
        expressions.push(...first.elements.map((element) => element.getText()))
      } else {
        expressions.push(first.getText())
      }
      continue
    }

    // 直写 SetMetadata(PermissionMetadataKey.PERMISSION, AppPermissions.KEY.READ)
    if (
      name === 'SetMetadata' &&
      decorator.getText().includes('PermissionMetadataKey.PERMISSION')
    ) {
      const [, value] = args
      if (value !== undefined) expressions.push(value.getText())
    }
  }

  return expressions
}

function hasRoleMetadata(decorators: readonly ts.Decorator[]): boolean {
  return decorators.some(
    (decorator) =>
      decoratorName(decorator) === 'WalnutAdminDecoratorHasRole' ||
      decorator.getText().includes('RoleMetadataKey.ROLE'),
  )
}

function extraGuardsOf(decorators: readonly ts.Decorator[]): string[] {
  const guards: string[] = []
  for (const decorator of decorators) {
    const name = decoratorName(decorator)
    if (name === 'WalnutAdminDecoratorFunctionalGuard') guards.push(name)
    if (name === 'WalnutAdminDecoratorDevOnly') guards.push(name)
    if (name === 'UseGuards') {
      for (const argument of decoratorArguments(decorator)) {
        guards.push(argument.getText())
      }
    }
  }
  return guards
}

/**
 * 模块族判据（路径前缀，不按文件名猜）：
 * 与 `authorization-matrix.expectations.ts` 的 `EXECUTED_SCOPES` 对齐 —— 未执行的族
 * 必须在 `DEFERRED_HANDLERS` 逐 handler 登记（drift spec 强制）。
 */
function scopeOf(file: string): AuthorizationMatrixScope {
  const normalized = file.replaceAll('\\', '/')

  if (
    normalized.startsWith('apps/api/src/modules/auth/') ||
    normalized.startsWith('apps/api/src/modules/system/')
  ) {
    return 'auth-system'
  }

  if (
    normalized.startsWith('libs/app-domain/') ||
    normalized.startsWith('apps/api/src/modules/app/')
  ) {
    return 'app-domain'
  }

  if (normalized.startsWith('apps/api/src/modules/security/')) {
    return 'security'
  }

  if (normalized.startsWith('apps/api/src/modules/techniques/')) {
    return 'techniques'
  }

  return 'shared'
}

function isPublicDecorated(decorators: readonly ts.Decorator[]): boolean {
  return decorators.some((decorator) => PUBLIC_DECORATORS.has(decoratorName(decorator)))
}

/**
 * 生成授权矩阵。返回按 `handler` 稳定排序的用例；同一个 handler 多谓词时各成一条。
 */
export function scanAuthorizationMatrix(cwd: string = process.cwd()): IAuthorizationMatrixCase[] {
  const cases: IAuthorizationMatrixCase[] = []

  for (const root of MODULES_ROOTS) {
    for (const absolute of walkSourceFiles(join(cwd, root))) {
      const file = absolute.replaceAll('\\', '/').replace(`${cwd.replaceAll('\\', '/')}/`, '')
      const source = readFileSync(absolute, 'utf8')
      const sf = ts.createSourceFile(absolute, source, ts.ScriptTarget.Latest, true)

      const visit = (node: ts.Node) => {
        if (ts.isClassDeclaration(node) && node.name !== undefined) {
          const classDecorators = ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : []
          const controller = classDecorators.find((d) => decoratorName(d) === 'Controller')

          if (controller !== undefined) {
            const [prefixExpression] = decoratorArguments(controller)
            const prefix =
              prefixExpression === undefined
                ? ''
                : resolveRouteExpression(prefixExpression, `${node.name.text} @Controller`)
            // 类级 @HasPermission 对每个 handler 生效（Nest 的 getAllAndOverride 语义）——
            // 不展开会让 AppErrorController 这类「类级权限 + 方法无权限」的端点从矩阵消失。
            const classPermissions = permissionExpressions(classDecorators)

            for (const member of node.members) {
              if (!ts.isMethodDeclaration(member)) continue
              const modifiers = member.modifiers?.map((modifier) => modifier.getText()) ?? []
              if (modifiers.includes('private') || modifiers.includes('protected')) continue
              const decorators = ts.canHaveDecorators(member)
                ? (ts.getDecorators(member) ?? [])
                : []
              // 与 Nest `getAllAndOverride([handler, class])` 同语义：方法级元数据
              // 覆盖类级；方法没挂时才展开类级权限（AppErrorController 属于后者）。
              const methodPermissions = permissionExpressions(decorators)
              const permissions =
                methodPermissions.length > 0 ? methodPermissions : classPermissions
              if (permissions.length === 0) continue

              const route = routeSpecOf(decorators)
              if (route === null) {
                throw new Error(
                  `[authorization-matrix] ${node.name.text}.${member.name.getText(sf)} 有权限元数据但扫描器认不出路由装饰器`,
                )
              }

              cases.push({
                handler: `${node.name.text}.${member.name.getText(sf)}`,
                verb: route.verb,
                path: joinRoute(prefix, route.methodPath),
                permission: permissions,
                hasRole: hasRoleMetadata(decorators) || hasRoleMetadata(classDecorators),
                extraGuards: extraGuardsOf(decorators),
                isPublic: isPublicDecorated(classDecorators) || isPublicDecorated(decorators),
                isStream: route.isStream,
                scope: scopeOf(file),
                file,
              })
            }
          }
        }
        ts.forEachChild(node, visit)
      }

      visit(sf)
    }
  }

  const seen = new Set<string>()
  for (const item of cases) {
    const key = `${item.verb} ${item.path} ${item.handler}`
    if (seen.has(key)) {
      throw new Error(`[authorization-matrix] 重复扫描到同一 handler/路由：${key}`)
    }
    seen.add(key)
  }

  return cases.sort((a, b) =>
    `${a.scope}|${a.handler}|${a.verb}|${a.path}`.localeCompare(
      `${b.scope}|${b.handler}|${b.verb}|${b.path}`,
    ),
  )
}

/** 把路由里的 `:param` 换成 concrete 值；guards 在 pipes 之前执行，值本身不参与鉴权 */
export function concreteAuthorizationPath(
  path: string,
  replace: (param: string) => string = (param) => `it-${param}`,
): string {
  return path.replace(/:(\w+)/g, (_match, param: string) => replace(param))
}

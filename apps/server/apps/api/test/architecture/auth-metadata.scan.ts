import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import ts from 'typescript'

import {
  AppRoutes,
  AuthRoutes,
  ClientType,
  Realm,
  SecurityRoutes,
  SystemRoutes,
} from '@walnut/contract'

/**
 * K2 · 准入元数据的源码扫描器（纯源码 + TypeScript 解析，不 import 应用代码）。
 *
 * 用途：
 * - `auth-entry.drift.spec.ts`：`@AuthFlow` handler 清单与 `auth-entry.registry.ts` 逐项对账；
 * - `auth-metadata-coverage.drift.spec.ts`：K2 warning 覆盖报告（K3.5 才硬失败）。
 *
 * 判据按 Nest 的 metadata 语义复算：方法级覆盖类级（`Reflector.getAllAndOverride`），
 * 数组类元数据同样方法级优先。`@Public` / JwtFree / JwtOptional 任一都算 anonymous。
 */

export type IAuthMetadataFlow = 'login' | 'refresh'

export type IAuthMetadataEntryKind = 'http' | 'sse' | 'ws'

export interface IAuthMetadataHandler {
  /** repo 相对路径（posix） */
  file: string
  /** `ControllerClass.method` —— 与 registry / 豁免表的 handler key 同源 */
  handler: string
  controller: string
  method: string
  route: string
  /** 入口形态：HTTP / SSE / WebSocket 消息 handler（K3.5 覆盖报告按入口类型分组） */
  entryKind: IAuthMetadataEntryKind
  isPublic: boolean
  publicReason: string | null
  /** `@Public` 的来源：none / 类级 / 方法级（类级 Public 必须逐 handler 收窄 clientType） */
  publicSource: 'none' | 'class' | 'method'
  realms: readonly string[]
  clientTypes: readonly string[]
  authenticatedOnly: boolean
  authFlow: IAuthMetadataFlow | null
}

/** `@WebSocketGateway` 类：消息 handler 逐个进入覆盖报告，生命周期钩子不算入口 */
export interface IAuthMetadataGateway {
  file: string
  gateway: string
  realms: readonly string[]
  clientTypes: readonly string[]
  authenticatedOnly: boolean
  messageHandlers: readonly IAuthMetadataHandler[]
}

const CONTROLLER_ROOTS = ['apps/api/src', 'libs']

const PUBLIC_DECORATORS = new Set([
  'WalnutAdminGuardJwtFree',
  'WalnutAdminGuardJwtOptional',
  'Public',
])

/**
 * CRUD 复合装饰器：源码里看不到 `@Post` / `@Get`，但 `applyDecorators` 会生成真实路由。
 * 必须按固定路径解析，否则只挂 CRUD 的 handler 会以 `method=NONE` 逃出「只扫已识别
 * route」的覆盖报告（permission-coverage.drift.spec 早已把同一批名字纳入扫描）。
 */
const CRUD_ROUTE_DECORATORS: Record<string, { method: string; path: string }> = {
  WalnutAdminDecoratorList: { method: 'POST', path: 'list' },
  WalnutAdminDecoratorCreate: { method: 'POST', path: '' },
  WalnutAdminDecoratorRead: { method: 'GET', path: ':id' },
  WalnutAdminDecoratorUpdate: { method: 'PUT', path: ':id' },
  WalnutAdminDecoratorDelete: { method: 'DELETE', path: ':id' },
  WalnutAdminDecoratorDeleteMany: { method: 'DELETE', path: 'deleteMany/:id' },
}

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
  ...Object.keys(CRUD_ROUTE_DECORATORS),
])

/** WebSocket 消息 handler；`afterInit` / `handleConnection` / `handleDisconnect` 是生命周期钩子 */
const WS_MESSAGE_DECORATOR = 'SubscribeMessage'

const NON_HANDLER_MODIFIERS = new Set(['private', 'protected'])

const ROUTE_NAMESPACES: Record<string, Record<string, string>> = {
  AppRoutes,
  AuthRoutes,
  SecurityRoutes,
  SystemRoutes,
}

function isTestFileName(name: string): boolean {
  return name.endsWith('.spec.ts') || name.endsWith('.test.ts') || name.endsWith('.d.ts')
}

/** 全量源文件遍历（不按 `.controller.ts` 后缀过滤，避免新拼装方式逃逸） */
function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue

    const full = join(dir, entry.name)

    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '__tests__') {
        continue
      }
      walkSourceFiles(full, out)
      continue
    }

    if (entry.isFile() && entry.name.endsWith('.ts') && !isTestFileName(entry.name)) {
      out.push(full)
    }
  }

  return out
}

function toRepoRelative(abs: string, serverRoot: string): string {
  return abs.slice(resolve(serverRoot).length + 1).replaceAll('\\', '/')
}

/** 装饰器表达式的「名字」：`@Foo(...)` → Foo，`@ns.Foo(...)` → ns.Foo */
function decoratorName(decorator: ts.Decorator): string {
  const expr = decorator.expression
  if (ts.isCallExpression(expr)) {
    return expr.expression.getText()
  }
  return expr.getText()
}

function decoratorArgs(decorator: ts.Decorator): readonly ts.Expression[] {
  const expr = decorator.expression
  return ts.isCallExpression(expr) ? expr.arguments : []
}

/** 常量 / 字符串字面量 → 值；识别 AuthRoutes.* / SecurityRoutes.* / SystemRoutes.* / ClientType.* / Realm.*/
export function resolveConstantText(text: string): string | undefined {
  const trimmed = text.trim()

  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1)
  }

  const dot = trimmed.lastIndexOf('.')
  if (dot <= 0) return undefined

  const namespace = trimmed.slice(0, dot)
  const key = trimmed.slice(dot + 1)

  if (namespace === 'ClientType') {
    return key in ClientType ? (ClientType as Record<string, string>)[key] : undefined
  }

  if (namespace === 'Realm') {
    return key in Realm ? (Realm as Record<string, string>)[key] : undefined
  }

  const routes = ROUTE_NAMESPACES[namespace]
  return routes !== undefined && key in routes ? routes[key] : undefined
}

function decoratorStringArgs(decorator: ts.Decorator): string[] {
  return decoratorArgs(decorator)
    .map((arg) => resolveConstantText(arg.getText()))
    .filter((value): value is string => value !== undefined)
}

function firstHttpMethod(decorator: ts.Decorator): string {
  const name = decoratorName(decorator)
  return name === 'Sse' ? 'SSE' : name.toUpperCase()
}

function readPublicReason(decorator: ts.Decorator): string | null {
  const [arg] = decoratorArgs(decorator)
  if (arg === undefined || !ts.isObjectLiteralExpression(arg)) return null

  for (const property of arg.properties) {
    if (!ts.isPropertyAssignment(property)) continue
    const name = property.name.getText()
    if (name !== 'reason') continue
    return resolveConstantText(property.initializer.getText()) ?? null
  }

  return null
}

function findMethodRoute(
  decorators: readonly ts.Decorator[],
  entryKind: IAuthMetadataEntryKind,
): {
  method: string
  path: string
  entryKind: IAuthMetadataEntryKind
} {
  if (entryKind === 'ws') {
    const message = decorators.find(
      (decorator) => decoratorName(decorator) === WS_MESSAGE_DECORATOR,
    )
    const [arg] = message === undefined ? [] : decoratorArgs(message)
    return {
      method: 'WS',
      path: arg === undefined ? '' : (resolveConstantText(arg.getText()) ?? ''),
      entryKind,
    }
  }

  const http = decorators.find((decorator) => HTTP_DECORATORS.has(decoratorName(decorator)))
  if (http === undefined) {
    return { method: 'NONE', path: '', entryKind: 'http' }
  }

  const name = decoratorName(http)
  const crud = CRUD_ROUTE_DECORATORS[name]
  if (crud !== undefined) {
    return { ...crud, entryKind: 'http' }
  }

  const [arg] = decoratorArgs(http)
  return {
    method: firstHttpMethod(http),
    path: arg === undefined ? '' : (resolveConstantText(arg.getText()) ?? ''),
    entryKind: name === 'Sse' ? 'sse' : 'http',
  }
}

function joinRoute(controllerPath: string, methodPath: string): string {
  const segments = [controllerPath, methodPath]
    .flatMap((segment) => segment.split('/'))
    .filter((segment) => segment !== '')

  return `/${segments.join('/')}`
}

function pickMethodValue<T>(
  methodDecorators: readonly ts.Decorator[],
  classDecorators: readonly ts.Decorator[],
  name: string,
  read: (decorator: ts.Decorator) => T | undefined,
): T | undefined {
  const methodDecorator = methodDecorators.find((decorator) => decoratorName(decorator) === name)
  if (methodDecorator !== undefined) {
    return read(methodDecorator)
  }

  const classDecorator = classDecorators.find((decorator) => decoratorName(decorator) === name)
  return classDecorator === undefined ? undefined : read(classDecorator)
}

function collectFromSource(
  source: string,
  file: string,
): { handlers: IAuthMetadataHandler[]; gateways: IAuthMetadataGateway[] } {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const handlers: IAuthMetadataHandler[] = []
  const gateways: IAuthMetadataGateway[] = []

  const visit = (node: ts.Node): void => {
    if (!ts.isClassDeclaration(node) || node.name === undefined) {
      ts.forEachChild(node, visit)
      return
    }

    const classDecorators = ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : []
    const controllerDecorator = classDecorators.find(
      (decorator) => decoratorName(decorator) === 'Controller',
    )
    const gatewayDecorator = classDecorators.find(
      (decorator) => decoratorName(decorator) === 'WebSocketGateway',
    )

    // 只收请求入口类（`@Controller` / `@WebSocketGateway`）：service / middleware 的方法
    // 不是 HTTP/WS 入口，混进覆盖报告会把 K3.5 清单淹掉（也不是本门禁的判据）。
    if (controllerDecorator === undefined && gatewayDecorator === undefined) {
      ts.forEachChild(node, visit)
      return
    }

    const isGateway = gatewayDecorator !== undefined
    const controllerPath = isGateway
      ? '[gateway]'
      : (decoratorStringArgs(controllerDecorator!)[0] ?? '')

    const classPublic = classDecorators.some((decorator) =>
      PUBLIC_DECORATORS.has(decoratorName(decorator)),
    )
    const classPublicReason =
      classDecorators
        .filter((decorator) => decoratorName(decorator) === 'Public')
        .map((decorator) => readPublicReason(decorator))
        .find((reason): reason is string => reason !== null) ?? null
    const classRealms = pickMethodValue([], classDecorators, 'RequireRealm', decoratorStringArgs)
    const classClientTypes = pickMethodValue(
      [],
      classDecorators,
      'RequireClientType',
      decoratorStringArgs,
    )
    const classAuthFlow = pickMethodValue([], classDecorators, 'AuthFlow', (decorator) => {
      const [flow] = decoratorStringArgs(decorator)
      return flow === 'login' || flow === 'refresh' ? flow : undefined
    })
    const classAuthenticatedOnly = classDecorators.some(
      (decorator) => decoratorName(decorator) === 'AuthenticatedOnly',
    )

    const classHandlers: IAuthMetadataHandler[] = []

    for (const member of node.members) {
      if (!ts.isMethodDeclaration(member)) continue

      const modifiers = member.modifiers?.map((modifier) => modifier.getText()) ?? []
      if (modifiers.some((modifier) => NON_HANDLER_MODIFIERS.has(modifier))) continue

      const decorators = ts.canHaveDecorators(member) ? (ts.getDecorators(member) ?? []) : []

      // WS 只收消息 handler：afterInit / handleConnection / handleDisconnect 是生命周期钩子，
      // 不是客户端可调的入口（它们的准入由握手 middleware 负责）。
      if (
        isGateway &&
        !decorators.some((decorator) => decoratorName(decorator) === WS_MESSAGE_DECORATOR)
      ) {
        continue
      }

      const methodName = member.name.getText(sourceFile)
      const {
        method,
        path: methodPath,
        entryKind,
      } = findMethodRoute(decorators, isGateway ? 'ws' : 'http')

      const methodPublic = decorators.some((decorator) =>
        PUBLIC_DECORATORS.has(decoratorName(decorator)),
      )
      const methodPublicReason =
        decorators
          .filter((decorator) => decoratorName(decorator) === 'Public')
          .map((decorator) => readPublicReason(decorator))
          .find((reason): reason is string => reason !== null) ?? null

      const realms =
        pickMethodValue(decorators, classDecorators, 'RequireRealm', decoratorStringArgs) ??
        classRealms ??
        []
      const clientTypes =
        pickMethodValue(decorators, classDecorators, 'RequireClientType', decoratorStringArgs) ??
        classClientTypes ??
        []
      const authFlow =
        pickMethodValue(decorators, classDecorators, 'AuthFlow', (decorator) => {
          const [flow] = decoratorStringArgs(decorator)
          return flow === 'login' || flow === 'refresh' ? flow : undefined
        }) ??
        classAuthFlow ??
        null
      const authenticatedOnly =
        classAuthenticatedOnly ||
        decorators.some((decorator) => decoratorName(decorator) === 'AuthenticatedOnly')

      const methodHasPublicDecorator = decorators.some(
        (decorator) => decoratorName(decorator) === 'Public',
      )
      const classHasPublicDecorator = classDecorators.some(
        (decorator) => decoratorName(decorator) === 'Public',
      )

      classHandlers.push({
        file,
        handler: `${node.name.text}.${methodName}`,
        controller: node.name.text,
        method,
        route: joinRoute(controllerPath, methodPath),
        entryKind,
        isPublic: classPublic || methodPublic,
        publicReason: methodPublicReason ?? classPublicReason,
        publicSource: methodHasPublicDecorator
          ? 'method'
          : classHasPublicDecorator
            ? 'class'
            : 'none',
        realms,
        clientTypes,
        authenticatedOnly,
        authFlow,
      })
    }

    if (isGateway) {
      gateways.push({
        file,
        gateway: node.name.text,
        realms: classRealms ?? [],
        clientTypes: classClientTypes ?? [],
        authenticatedOnly: classAuthenticatedOnly,
        messageHandlers: classHandlers,
      })
    }

    handlers.push(...classHandlers)
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return { handlers, gateways }
}

/** 扫描整个 server（apps/api/src + libs）；cwd 必须是 `apps/server` */
export function scanAuthMetadataHandlers(serverRoot = process.cwd()): IAuthMetadataHandler[] {
  const files = CONTROLLER_ROOTS.flatMap((root) => walkSourceFiles(resolve(serverRoot, root)))

  return files.flatMap(
    (abs) => collectFromSource(readFileSync(abs, 'utf8'), toRepoRelative(abs, serverRoot)).handlers,
  )
}

/** `@WebSocketGateway` 类清单（含类级准入元数据与消息 handler），供覆盖报告 / 门禁使用 */
export function scanAuthMetadataGateways(serverRoot = process.cwd()): IAuthMetadataGateway[] {
  const files = CONTROLLER_ROOTS.flatMap((root) => walkSourceFiles(resolve(serverRoot, root)))

  return files.flatMap(
    (abs) => collectFromSource(readFileSync(abs, 'utf8'), toRepoRelative(abs, serverRoot)).gateways,
  )
}

/** 单段源码解析（门禁自测 fixture 用；不读文件系统） */
export function scanAuthMetadataSource(
  source: string,
  file = 'inline.ts',
): { handlers: IAuthMetadataHandler[]; gateways: IAuthMetadataGateway[] } {
  return collectFromSource(source, file)
}

/** 仅带 `@AuthFlow` 的 handler（entry 账本的扫描侧） */
export function scanAuthFlowHandlers(serverRoot = process.cwd()): IAuthMetadataHandler[] {
  return scanAuthMetadataHandlers(serverRoot).filter((handler) => handler.authFlow !== null)
}

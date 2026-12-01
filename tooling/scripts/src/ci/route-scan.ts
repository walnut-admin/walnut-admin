import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { REPO_ROOT } from '../lib/repo-root.ts'

/**
 * 扫描器自身的输入不可解析 / 不在支持形态内 —— **不是**「检出违规」而是「扫描器需要扩展」。
 *
 * C12 迁移前这是 spec 里的 `expect.fail`；迁到 check 脚本后由 `contract-routes` / `contract-coverage`
 * 的 `main()` 统一转成 `ViolationError`（改代码就能过：扩展扫描器或改回支持形态）。
 */
export class RouteScanError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RouteScanError'
  }
}

/** `expect.fail` 的等价物（迁移自 server spec；失败口径见 {@link RouteScanError}） */
function fail(message: string): never {
  throw new RouteScanError(message)
}

/**
 * 路由目录扫描器（**只给 `contract:routes` / `contract:coverage` 用**，纯 fs + 正则、零装载）。
 *
 * `contract-routes.ts`（路由 ↔ contract 常量）与 `contract-coverage.ts`（路由 ↔ openapi paths）
 * 共用这一份扫描结果 —— 两边各抄一份扫描器迟早会分叉，
 * 而分叉后的两条门禁会给出互相矛盾的结论。
 *
 * ## 扫描面
 *
 * - `apps/server/apps/api/src/**` 与 `apps/server/libs/<lib>/src/**` 下的全部 `*.controller.ts`（新增 lib 自动纳入）。
 * - 类级 `@Controller(...)`：支持无参（前缀 = ''）、单字面量（`'x'` / `"x"`）、
 *   `Group.KEY` 常量引用（按 contract/routes.ts 解析成值）、`'x', { ...options }`
 *   （options 与路径无关，本守卫只取路径，options 原文留在 catalog 里供报告）；
 *   **options-only（`@Controller({ path: 'x' })`）与数组路径不支持**。
 * - 方法级 `@Get/@Post/@Put/@Patch/@Delete/@Options/@Head/@All/@Sse`：支持无参（path = ''）、
 *   单字面量、`Group.KEY` 常量引用、`'x', { ...options }`（如 `{ version }`）；
 *   数组路径 / 计算路径 / 模板串 / 拼接路径不支持 —— 这些形态**不静默跳过**，直接
 *   `fail`（`RouteScanError`）并提示扩展扫描器。
 * - **复合 CRUD 装饰器**（C4 补面）：`WalnutCrudDecorators(...)` 返回的
 *   `WalnutAdminDecoratorList / Create / Read / Update / Delete / DeleteMany` 在库里用
 *   `applyDecorators(Post('list'), …)` 挂方法元数据，controller 源文件里没有 `@Post(...)`
 *   字面量。本扫描器按「工厂绑定 + 调用点实参」展开它们：
 *     · 工厂绑定：同一文件里的 `const { … } = WalnutCrudDecorators({ … })` —— 解构名决定
 *       「这些名字来自工厂」，**不维护 controller 清单**；
 *     · 直接导入：`import { WalnutAdminDecoratorList } from '@walnut-server/crud'`（logger
 *       的 list 就是这种形态）—— 实参口径不同，见下；
 *     · 展开规则（verb + path 模板）在 `CRUD_DECORATOR_RULES`，每条都带**工厂源码锚**
 *       （`CRUD_FACTORY_FILES` 里必须还能找到那行 `Post('list')` / `Get(\`:${field}\`)`），
 *       库里的路由形态一改，这里立刻红（提示同步规则），而不是静默按旧规则放行。
 *     · 字段名实参：工厂绑定的 Read/Update/Delete/DeleteMany 第一参是 field
 *       （`@WalnutAdminDecoratorDelete('key')`）；直接导入的原装饰器第一参是 options、第二参
 *       才是 field。缺省 field 从库侧源码解析（`libs/const/src/app/config.ts` 的
 *       `deleteField` / `deleteManyField`，read/update 的 `= 'id'`），不手抄第二份。
 *     · import 别名（`import { X as Y }`）目前直接 fail —— 仓内无此形态，与其静默漏不如红。
 *
 * 常量引用（U2b 起 controller 前缀全部改引用）必须能在 contract/routes.ts 里解析到
 * 同名 `export const Group = { KEY: '值' }`；引用不存在的 `Group.KEY` 直接 fail（防拼错）。
 *
 * ## fullPath 的拼接规则
 *
 * 与 Nest 实际行为一致（`@nestjs/core/router/route-path-factory.js` 的
 * `concatPaths = stripEndSlash(a) + addLeadingSlash(b)`）：
 * `fullPath = addLeadingSlash(stripEndSlash(addLeadingSlash(prefix)) + addLeadingSlash(path))`，
 * 两段都为空时是 `/`。全局前缀（`setGlobalPrefix`）当前为 0 处，不在对账内；若将来引入，
 * 契约值与扫描器要同步。
 *
 * ## 已知边界（扫描器刻意不覆盖的形态，兜底不是本守卫）
 *
 * - 多行装饰器 / 换行拼接：本实现允许括号内换行与空白，但要求路径仍是单字面量或
 *   `Group.KEY` 常量引用；计算路径、其它变量、模板串、跨装饰器拼接一律 fail（不静默漏）。
 * - Nest 的路由数组形态（`@Get(['a', 'b'])`）与 options-only 的 `@Controller` 不支持。
 * - 复合装饰器的 options（title / DTO / responseIsArray）不参与解析：路由只由成员名与
 *   field 实参决定。
 * - 路由真源的最终兜底仍是 `pnpm openapi:export`（CI 有零 diff 门禁）：
 *   `contract-coverage.ts` 负责「扫描出的每条路由都被文档收录」。
 *
 * 解析前先剥注释（字符串里的 `//` / `/*` 原样保留）—— 注释掉的旧路由不能参与对账。
 */

// ─── HTTP 谓词与路径形态 ─────────────────────────────────────────────────────────

export const HTTP_VERB_DECORATORS = [
  'Get',
  'Post',
  'Put',
  'Patch',
  'Delete',
  'Options',
  'Head',
  'All',
  // `@Sse('sse/:fp')` 与 HTTP 谓词一样是方法级路由（OAuth 登录 token 通道）；漏扫会让
  // 该类路由既不受覆盖断言约束、也无法锚定 `AuthRoutes.OAUTH_*_SSE` 常量。
  'Sse',
] as const

export type HttpVerbDecorator = (typeof HTTP_VERB_DECORATORS)[number]

export interface IRouteEntry {
  verb: HttpVerbDecorator
  /** 处理函数名（仅用于报错定位） */
  handler: string
  /** 方法装饰器的原始 path（可为空串） */
  path: string
  /** Nest 归一化后的完整路径（恒以 `/` 开头，除根 `/` 外无尾斜杠） */
  fullPath: string
  /** 复合装饰器展开的路由会标记来源（报错时能看出「这条不是字面量」） */
  generatedBy?: string
}

export interface IControllerCatalogEntry {
  file: string
  className: string
  /** 类级前缀（`@Controller()` = ''）；对账时归一化成 `/` 根 */
  prefix: string
  /** `@Controller('x', { ... })` 的第二参原文；无则 undefined */
  prefixOptions?: string
  /** 该 controller 里检测到的复合路由装饰器名（含工厂绑定与直接导入） */
  compositeDecorators: string[]
  routes: IRouteEntry[]
}

export interface IContractEntry {
  group: string
  key: string
  value: string
}

export interface IContractGroup {
  name: string
  entries: IContractEntry[]
}

// ─── 文本工具（纯文本、零装载；与 lib-registration.drift.spec 同款剥注释）──────────

/**
 * 剥离 `//` 行注释与块注释（字符串 / 模板串内部的 `//` 与 `/*` 原样保留）。
 * 注释里的旧 `@Controller` / 路由字面量不能参与对账。
 */
export function stripComments(text: string): string {
  let stripped = ''
  let quote: string | null = null

  for (let i = 0; i < text.length; i++) {
    const char = text[i]

    if (quote !== null) {
      stripped += char
      if (char === '\\') {
        stripped += text[++i] ?? ''
        continue
      }
      if (char === quote) quote = null
      continue
    }

    if (char === "'" || char === '"' || char === '`') {
      quote = char
      stripped += char
      continue
    }

    if (char === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      stripped += '\n'
      continue
    }

    if (char === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++
      stripped += ' '
      continue
    }

    stripped += char
  }

  return stripped
}

/** 读取从 start 起的字符串字面量（单/双引号，处理反斜杠转义） */
export function readStringLiteral(
  text: string,
  start: number,
): { value: string; endIndex: number } {
  const quote = text[start]
  if (quote !== "'" && quote !== '"')
    fail(`期望字符串字面量，实际字符：${JSON.stringify(text[start])}`)

  let value = ''
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '\\') {
      value += text[i + 1] ?? ''
      i++
      continue
    }
    if (text[i] === quote) return { value, endIndex: i + 1 }
    value += text[i]
  }

  fail('字符串字面量没有闭合')
}

/** 从 `(` 位置起找到配对的 `)`（跳过字符串内部；支持嵌套括号 / 对象 / 数组） */
export function findMatchingParen(text: string, openParenIndex: number): number {
  let depth = 0
  let quote: string | null = null

  for (let i = openParenIndex; i < text.length; i++) {
    const char = text[i]

    if (quote !== null) {
      if (char === '\\') i++
      else if (char === quote) quote = null
      continue
    }

    if (char === "'" || char === '"' || char === '`') {
      quote = char
      continue
    }

    if (char === '(') {
      depth++
      continue
    }

    if (char === ')') {
      depth--
      if (depth === 0) return i
    }
  }

  fail('装饰器括号不配对（扫描器输入被截断？）')
}

/**
 * 按顶层逗号切分调用实参（跳过字符串与嵌套括号 / 对象 / 数组）。
 * 只切分、不解释 —— 解释留给调用方（路径 / options / field 三种口径）。
 */
export function splitCallArguments(
  text: string,
  openParenIndex: number,
): { args: string[]; endIndex: number } {
  const closeIndex = findMatchingParen(text, openParenIndex)
  const args: string[] = []
  let depth = 0
  let quote: string | null = null
  let current = ''

  for (let i = openParenIndex + 1; i < closeIndex; i++) {
    const char = text[i] ?? ''

    if (quote !== null) {
      current += char
      if (char === '\\') {
        current += text[++i] ?? ''
        continue
      }
      if (char === quote) quote = null
      continue
    }

    if (char === "'" || char === '"' || char === '`') {
      quote = char
      current += char
      continue
    }

    if (char === '(' || char === '[' || char === '{') {
      depth++
      current += char
      continue
    }

    if (char === ')' || char === ']' || char === '}') {
      depth--
      current += char
      continue
    }

    if (char === ',' && depth === 0) {
      const argument = current.trim()
      if (argument !== '') args.push(argument)
      current = ''
      continue
    }

    current += char
  }

  const argument = current.trim()
  if (argument !== '') args.push(argument)

  return { args, endIndex: closeIndex + 1 }
}

/** 实参是否是单个字符串字面量；是则返回其值 */
export function stringLiteralValue(argument: string): string | null {
  const match = /^(?:'([^'\\]*)'|"([^"\\]*)")$/.exec(argument)
  if (match === null) return null
  return match[1] ?? match[2] ?? ''
}

/**
 * 读取路径参数：字符串字面量，或 `Group.KEY` 形式的 contract 常量引用。
 * 常量引用必须能在 contract/routes.ts 里解析到 —— 否则 fail（拼错不能静默漏）。
 * 数组 / 计算表达式 / 模板串 / 其它变量一律 fail。
 */
export function readPathArgument(
  text: string,
  start: number,
  label: string,
  contractRefs: ReadonlyMap<string, string>,
): { value: string; endIndex: number } {
  if (text[start] === "'" || text[start] === '"') return readStringLiteral(text, start)

  const reference = /^([A-Za-z_$][\w$]*)\.([A-Z][A-Z0-9_]*)\b/.exec(text.slice(start))
  if (reference === null) {
    fail(
      `${label} 的路径既不是字符串字面量也不是 Group.KEY 常量引用` +
        '（模板串 / 变量 / 计算路径不在覆盖内；请扩展扫描器）',
    )
  }

  const refName = `${reference[1]}.${reference[2]}`
  const resolved = contractRefs.get(refName)
  if (resolved === undefined) {
    fail(`${label} 引用了 contract/routes.ts 中不存在的常量 ${refName}（拼错 / 分组名写错？）`)
  }

  return { value: resolved, endIndex: start + reference[0].length }
}

export interface IParsedCallArguments {
  /** 第一参：路径字面量（无参形态为 undefined） */
  firstArgument?: string
  /** 第二参起原文（Nest 的 options 形态）；无则为 undefined */
  trailingOptions?: string
  /** 闭 `)` 之后的下标 */
  endIndex: number
}

/**
 * 解析装饰器参数：只接受「空参 / 单字面量或 Group.KEY 引用 / 前者 + options」三种形态。
 * 数组、计算表达式、模板串、拼接一律 fail —— 不允许静默漏路由。
 */
export function parseCallArguments(
  text: string,
  openParenIndex: number,
  label: string,
  contractRefs: ReadonlyMap<string, string>,
): IParsedCallArguments {
  const closeIndex = findMatchingParen(text, openParenIndex)
  let i = openParenIndex + 1

  while (i < text.length && /\s/.test(text.charAt(i))) i++

  if (i === closeIndex) return { endIndex: closeIndex + 1 }

  if (text[i] === '[') {
    fail(`${label} 用了数组路径形态（本守卫不支持；请扩展扫描器而不是绕过）`)
  }

  const argument = readPathArgument(text, i, label, contractRefs)
  i = argument.endIndex

  while (i < text.length && /\s/.test(text.charAt(i))) i++

  if (i === closeIndex) return { firstArgument: argument.value, endIndex: closeIndex + 1 }

  if (text[i] !== ',') {
    fail(`${label} 的路径表达式无法解析（只支持单字面量或字面量 + options）`)
  }

  const trailingOptions = text.slice(i + 1, closeIndex).trim()
  return { firstArgument: argument.value, trailingOptions, endIndex: closeIndex + 1 }
}

/** 装饰器里的路径只允许字面量段；内部双斜杠会让 Nest 原样保留，对账口径会失真 */
export function normalizeDecoratorPath(raw: string, label: string): string {
  if (raw.includes('//')) fail(`${label} 的路径出现连续斜杠：${JSON.stringify(raw)}`)
  if (raw.includes('?') || raw.includes('#'))
    fail(`${label} 的路径带 query / hash：${JSON.stringify(raw)}（路由定义不应包含它们）`)
  return raw
}

/**
 * Nest `RoutePathFactory` 的拼接：
 * `concatPaths(a, b) = stripEndSlash(a) + addLeadingSlash(b)`，
 * 任一段为空则跳过（`@Controller()` = ''；`@Get()` = ''），最后 `addLeadingSlash(path || '/')`
 * 并去掉非根路径的尾斜杠。
 */
export function nestJoinPath(prefix: string, methodPath: string): string {
  const stripEndSlash = (path: string): string => (path.endsWith('/') ? path.slice(0, -1) : path)
  const addLeadingSlash = (path: string): string => {
    if (path === '') return ''
    return path.startsWith('/') ? path : `/${path}`
  }
  const concatPaths = (left: string, right: string): string =>
    stripEndSlash(left) + addLeadingSlash(right)

  let joined = ''
  if (prefix !== '') joined = concatPaths(joined, prefix)
  if (methodPath !== '') joined = concatPaths(joined, methodPath)

  const withLeading = addLeadingSlash(joined === '' ? '/' : joined)
  return withLeading === '/' ? withLeading : stripEndSlash(withLeading)
}

// ─── 复合 CRUD 装饰器展开规则（工厂源码锚）─────────────────────────────────────

export const CRUD_LIB_ROOT = 'apps/server/libs/crud/src'
export const APP_CONST_CONFIG_FILE = 'apps/server/libs/const/src/app/config.ts'

/**
 * 一条 CRUD 装饰器的展开规则。**规则与 libs/crud/src 的工厂实现一一对应**：
 * 每个条目都带 `factoryFile` + `anchor`，运行前逐条核对 —— 库里改路由形态（例如
 * `Post('list')` 改成 `Post('query')`）时这里要求同步，而不是按旧规则静默放行。
 *
 * `fieldPosition` 说明 field 实参来自哪里：
 * - `'none'`：List / Create 没有 field（工厂箭头也不接收实参）；
 * - `'first'`：工厂绑定的 Read/Update/Delete/DeleteMany —— 第一参就是 field；
 * - `'second'`：直接导入的原装饰器（`from '@walnut-server/crud'`）—— 第一参是 options，
 *   第二参才是 field。
 */
interface ICrudDecoratorRule {
  name: string
  verb: HttpVerbDecorator
  /** path 模板：`{field}` 处替换 field；无占位符时原样使用 */
  pathTemplate: string
  fieldPosition: 'none' | 'first' | 'second'
  /** 缺省 field 从哪个工厂文件解析（`field: string = 'id'`） */
  defaultFieldSource?: 'read' | 'update' | 'config'
  /** 工厂源码文件（相对 libs/crud/src 或 libs/const/src） */
  factoryFile: string
  /** 工厂文件里必须出现的字面形态（空白归一后比较） */
  anchor: string
}

export const CRUD_DECORATOR_RULES: ReadonlyArray<ICrudDecoratorRule> = [
  {
    name: 'WalnutAdminDecoratorList',
    verb: 'Post',
    pathTemplate: 'list',
    fieldPosition: 'none',
    factoryFile: 'list.ts',
    anchor: "Post('list')",
  },
  {
    name: 'WalnutAdminDecoratorCreate',
    verb: 'Post',
    pathTemplate: '',
    fieldPosition: 'none',
    factoryFile: 'create.ts',
    anchor: 'Post()',
  },
  {
    name: 'WalnutAdminDecoratorRead',
    verb: 'Get',
    pathTemplate: ':{field}',
    fieldPosition: 'first',
    defaultFieldSource: 'read',
    factoryFile: 'read.ts',
    // eslint-disable-next-line no-template-curly-in-string -- 锚点是工厂源码里的模板串原文
    anchor: 'Get(`:${field}`)',
  },
  {
    name: 'WalnutAdminDecoratorUpdate',
    verb: 'Put',
    pathTemplate: ':{field}',
    fieldPosition: 'first',
    defaultFieldSource: 'update',
    factoryFile: 'update.ts',
    // eslint-disable-next-line no-template-curly-in-string -- 锚点是工厂源码里的模板串原文
    anchor: 'Put(`:${field}`)',
  },
  {
    name: 'WalnutAdminDecoratorDelete',
    verb: 'Delete',
    pathTemplate: ':{field}',
    fieldPosition: 'first',
    defaultFieldSource: 'config',
    factoryFile: 'delete.ts',
    // eslint-disable-next-line no-template-curly-in-string -- 锚点是工厂源码里的模板串原文
    anchor: 'Delete(`:${field}`)',
  },
  {
    name: 'WalnutAdminDecoratorDeleteMany',
    verb: 'Delete',
    pathTemplate: '/deleteMany/:{field}',
    fieldPosition: 'first',
    defaultFieldSource: 'config',
    factoryFile: 'deleteMany.ts',
    // eslint-disable-next-line no-template-curly-in-string -- 锚点是工厂源码里的模板串原文
    anchor: 'Delete(`/deleteMany/:${field}`)',
  },
] as const

const CRUD_DECORATOR_NAMES = new Set(CRUD_DECORATOR_RULES.map((rule) => rule.name))

export interface ICrudFieldDefaults {
  read: string
  update: string
  delete: string
  deleteMany: string
}

function normalizeInline(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * 校验展开规则仍与工厂源码一致，并解析缺省 field。
 *
 * 任一条锚点找不到 ⇒ fail（库里的路由形态变了，必须同步规则）；
 * 默认 field 解析不到 ⇒ 也 fail（`Partial` 会让残缺规则静默漏路由）。
 */
export function loadCrudRules(repoRoot = REPO_ROOT): {
  defaults: ICrudFieldDefaults
  /** name → 规则（含已解析的缺省 field） */
  rules: ReadonlyMap<string, { rule: ICrudDecoratorRule; defaultField: string | null }>
} {
  const configPath = join(repoRoot, APP_CONST_CONFIG_FILE)
  const configText = readFileSync(configPath, 'utf8')

  const readFile = (file: string): string => {
    const path = file === 'config.ts' ? configPath : join(repoRoot, CRUD_LIB_ROOT, file)
    if (!existsSync(path)) fail(`CRUD 展开规则引用的工厂文件不存在：${relative(repoRoot, path)}`)
    return normalizeInline(stripComments(readFileSync(path, 'utf8')))
  }

  const configDeleteField = /deleteField:\s*'([^']+)'/.exec(configText)?.[1]
  const configDeleteManyField = /deleteManyField:\s*'([^']+)'/.exec(configText)?.[1]
  if (configDeleteField === undefined || configDeleteManyField === undefined) {
    fail(
      `${relative(repoRoot, configPath)} 里解析不到 deleteField / deleteManyField` +
        '（CRUD 的缺省 field 真源）—— 工厂形态变了，请同步 route-scan.ts',
    )
  }

  const readFieldDefault = (file: string): string => {
    const text = readFile(file)
    const parsed = /field: string = '([^']+)'/.exec(text)?.[1]
    if (parsed === undefined)
      fail(
        `libs/crud/src/${file} 里解析不到 \`field: string = '…'\` 缺省值` +
          '（Read/Update 的路径段真源）—— 工厂形态变了，请同步 route-scan.ts',
      )
    return parsed
  }

  const defaults: ICrudFieldDefaults = {
    read: readFieldDefault('read.ts'),
    update: readFieldDefault('update.ts'),
    delete: configDeleteField,
    deleteMany: configDeleteManyField,
  }

  const rules = new Map<string, { rule: ICrudDecoratorRule; defaultField: string | null }>()
  for (const rule of CRUD_DECORATOR_RULES) {
    const factoryText = readFile(rule.factoryFile)
    if (!factoryText.includes(normalizeInline(rule.anchor))) {
      fail(
        `libs/crud/src/${rule.factoryFile} 里找不到展开规则锚点 ${JSON.stringify(rule.anchor)}` +
          `（${rule.name} 的路由形态变了）—— 更新 route-scan.ts 的 CRUD_DECORATOR_RULES 与 ` +
          'openapi 覆盖率口径，别让两条门禁按旧规则空转',
      )
    }

    let defaultField: string | null = null
    if (rule.defaultFieldSource === 'read') defaultField = defaults.read
    if (rule.defaultFieldSource === 'update') defaultField = defaults.update
    if (rule.defaultFieldSource === 'config') {
      defaultField =
        rule.name === 'WalnutAdminDecoratorDeleteMany' ? defaults.deleteMany : defaults.delete
    }
    if (rule.fieldPosition !== 'none' && defaultField === null)
      fail(`CRUD 规则 ${rule.name} 缺少缺省 field 解析（规则表不完整）`)

    rules.set(rule.name, { rule, defaultField })
  }

  return { rules, defaults }
}

/** 复合装饰器的两种来源：工厂解构绑定 / 直接从 crud 导入 */
export interface ICompositeBindings {
  factoryBound: Set<string>
  directImported: Set<string>
}

/**
 * 解析 controller 文件里的复合装饰器绑定。
 *
 * - `const { A, B } = WalnutCrudDecorators({ … })`（工厂绑定）；
 * - `import { A, B } from '@walnut-server/crud'`（直接导入）。
 *
 * 出现 `WalnutCrudDecorators(` 调用却解析不出解构 → fail（扫描器不支持该形态，
 * 静默跳过会让整组 CRUD 路由消失）；import 别名（`X as Y`）→ fail。
 */
export function parseCompositeBindings(text: string, label: string): ICompositeBindings {
  const factoryBound = new Set<string>()
  const directImported = new Set<string>()

  const factoryCalls = [...text.matchAll(/WalnutCrudDecorators\s*\(/g)]
  if (factoryCalls.length > 0) {
    const destructured = [
      ...text.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*WalnutCrudDecorators\s*\(/g),
    ]
    if (destructured.length !== factoryCalls.length) {
      fail(
        `${label}: 检测到 ${factoryCalls.length} 处 WalnutCrudDecorators( 调用，` +
          `但只解析到 ${destructured.length} 处 \`const { … } = WalnutCrudDecorators(…)\` 解构。` +
          '本扫描器只支持解构形态（别名 / 对象转发会让 CRUD 路由静默消失），请扩展扫描器。',
      )
    }

    for (const match of destructured) {
      const names = (match[1] ?? '')
        .split(',')
        .map((name) => name.trim())
        .filter((name) => name !== '')

      for (const name of names) {
        if (!/^[A-Z_$][\w$]*$/i.test(name))
          fail(`${label}: CRUD 工厂解构里出现无法解析的成员 ${JSON.stringify(name)}`)
        if (!CRUD_DECORATOR_NAMES.has(name))
          fail(
            `${label}: CRUD 工厂解构了未知成员 ${name}（已知：${[...CRUD_DECORATOR_NAMES].join(', ')}）。` +
              '工厂新增成员时同步 CRUD_DECORATOR_RULES。',
          )
        factoryBound.add(name)
      }
    }
  }

  for (const match of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'@walnut-server\/crud'/g)) {
    const names = (match[1] ?? '')
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name !== '')

    for (const name of names) {
      if (name.startsWith('type ')) continue
      const alias = /^([A-Za-z_$][\w$]*)\s+as\s+/.exec(name)
      if (alias !== null) {
        fail(
          `${label}: 从 @walnut-server/crud 的 import 用了别名（${name}）—— ` +
            '本扫描器按名字识别复合装饰器，别名会让路由静默消失；请改回原名或扩展扫描器。',
        )
      }
      if (!/^[A-Z_$][\w$]*$/i.test(name))
        fail(`${label}: crud import 里出现无法解析的成员 ${JSON.stringify(name)}`)
      if (CRUD_DECORATOR_NAMES.has(name)) directImported.add(name)
    }
  }

  return { factoryBound, directImported }
}

// ─── controller 扫描 ─────────────────────────────────────────────────────────────

export function listControllerFiles(dir: string): string[] {
  const found: string[] = []
  if (!existsSync(dir)) return found

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      found.push(...listControllerFiles(full))
    } else if (entry.isFile() && entry.name.endsWith('.controller.ts')) {
      found.push(full)
    }
  }
  return found
}

/** 扫描面：app 侧 modules + 全部 lib 的 `src`（新增 lib 自动纳入，不维护清单） */
export function listAllControllerFiles(repoRoot = REPO_ROOT): string[] {
  const appFiles = listControllerFiles(join(repoRoot, 'apps/server/apps/api/src'))
  const libsRoot = join(repoRoot, 'apps/server/libs')
  const libFiles = readdirSync(libsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => listControllerFiles(join(libsRoot, entry.name, 'src')))

  return [...appFiles, ...libFiles].sort()
}

/** 跳过 route 装饰器之后的其它装饰器（`@HttpCode` / `@UseGuards` ...），读到方法名 */
export function readHandlerName(text: string, fromIndex: number): string {
  let index = fromIndex

  for (;;) {
    while (index < text.length && /\s/.test(text.charAt(index))) index++

    if (text[index] !== '@') break

    const nameMatch = /^@[$_a-z][\w$]*/i.exec(text.slice(index))
    if (nameMatch === null) break
    index += nameMatch[0].length

    while (index < text.length && /\s/.test(text.charAt(index))) index++

    if (text[index] === '(') index = findMatchingParen(text, index) + 1
  }

  const match =
    /^(?:(?:public|private|protected|static|async|readonly|override)\s+)*([A-Za-z_$][\w$]*)\s*\(/.exec(
      text.slice(index),
    )
  if (match === null) return '<unknown>'
  const [, matchedName = ''] = match
  return matchedName
}

export function readClassName(text: string, fromIndex: number): string {
  const rest = text.slice(fromIndex)
  const match = /class\s+([A-Za-z_$][\w$]*)/.exec(rest)
  if (match === null) return '<unknown>'
  const [, matchedName = ''] = match
  return matchedName
}

/**
 * 展开一条复合装饰器的调用：产出 0..1 条路由（六个装饰器都只挂一条）。
 *
 * - List / Create：实参是 options（无所谓），有字符串字面量实参反而说明用错了 —— fail；
 * - 工厂绑定 Read/Update/Delete/DeleteMany：第一参若是字面量就是 field；
 * - 直接导入：第一参是 options，第二参才是 field。
 */
function expandCompositeDecorator(
  text: string,
  name: string,
  openParen: number,
  binding: 'factory' | 'direct',
  rules: ReadonlyMap<string, { rule: ICrudDecoratorRule; defaultField: string | null }>,
  label: string,
): { entry: IRouteEntry; endIndex: number } {
  const ruleEntry = rules.get(name)
  if (ruleEntry === undefined)
    fail(`${label}: 未登记的复合装饰器 ${name}（CRUD_DECORATOR_RULES 缺失）`)

  const { rule, defaultField } = ruleEntry
  const { args, endIndex } = splitCallArguments(text, openParen)

  let field: string | null = defaultField

  if (rule.fieldPosition === 'first') {
    // 工厂绑定：第一参（若有）就是 field
    if (binding === 'factory') {
      const [first] = args
      if (first !== undefined) {
        const literal = stringLiteralValue(first)
        if (literal === null)
          fail(
            `${label}: @${name}(${first}) 的 field 实参必须是字符串字面量` +
              '（变量 / 模板串不在覆盖内；请扩展扫描器）',
          )
        field = literal
      }
    } else {
      // 直接导入的原装饰器：第一参是 options，第二参才是 field
      if (args.length > 2)
        fail(`${label}: @${name} 收到 ${args.length} 个实参（原装饰器只接收 options, field）`)
      const [first, second] = args
      if (first !== undefined && !first.trim().startsWith('{'))
        fail(
          `${label}: 直接导入的 @${name} 第一参必须是 options 对象` +
            `（收到 ${JSON.stringify(first)}）—— 是不是想用工厂绑定形态？`,
        )
      if (second !== undefined) {
        const literal = stringLiteralValue(second)
        if (literal === null) fail(`${label}: @${name} 的 field 实参必须是字符串字面量`)
        field = literal
      }
    }
  } else {
    // List / Create：实参是 options。字符串字面量说明把 field 传给了不接收 field 的装饰器
    const suspicious = args.find((argument) => stringLiteralValue(argument) !== null)
    if (suspicious !== undefined)
      fail(
        `${label}: @${name}(${suspicious}) 不接受路径 / field 实参` +
          '（路由由工厂固定生成；把参数传错装饰器时会在这里红）',
      )
  }

  if (rule.pathTemplate.includes('{field}') && (field === null || field === ''))
    fail(`${label}: @${name} 的展开规则需要 field，但没有解析到值`)

  const path = rule.pathTemplate.replace('{field}', field ?? '')

  return {
    entry: {
      verb: rule.verb,
      handler: readHandlerName(text, endIndex),
      path,
      fullPath: '',
      generatedBy: name,
    },
    endIndex,
  }
}

export function parseControllerFile(
  file: string,
  contractRefs: ReadonlyMap<string, string>,
  repoRoot = REPO_ROOT,
): IControllerCatalogEntry {
  const label = relative(repoRoot, file).split(sep).join('/')
  const text = stripComments(readFileSync(file, 'utf8'))

  const controllerMatches = [...text.matchAll(/@Controller\s*\(/g)]
  if (controllerMatches.length !== 1) {
    fail(
      `${label}: 应恰有 1 个 @Controller（实际 ${controllerMatches.length} 个）。` +
        '多 controller 文件 / 注释残留会让本守卫失效，请拆分或扩展扫描器',
    )
  }

  const [controllerMatch] = controllerMatches
  if (!controllerMatch) fail(`${label}: 应恰有 1 个 @Controller`)
  const controllerOpenParen = (controllerMatch.index ?? 0) + controllerMatch[0].length - 1
  const controllerArgs = parseCallArguments(
    text,
    controllerOpenParen,
    `${label} 的 @Controller`,
    contractRefs,
  )
  const prefix = normalizeDecoratorPath(
    controllerArgs.firstArgument ?? '',
    `${label} 的 @Controller`,
  )

  const bindings = parseCompositeBindings(text, label)
  const compositeDecorators = [...new Set([...bindings.factoryBound, ...bindings.directImported])]

  const routes: IRouteEntry[] = []
  const routePattern = new RegExp(`@(${HTTP_VERB_DECORATORS.join('|')})\\s*\\(`, 'g')
  for (const routeMatch of text.matchAll(routePattern)) {
    const verb = routeMatch[1] as HttpVerbDecorator
    const openParen = (routeMatch.index ?? 0) + routeMatch[0].length - 1
    const args = parseCallArguments(text, openParen, `${label} 的 @${verb}`, contractRefs)
    const methodPath = normalizeDecoratorPath(args.firstArgument ?? '', `${label} 的 @${verb}`)

    routes.push({
      verb,
      handler: readHandlerName(text, args.endIndex),
      path: methodPath,
      fullPath: nestJoinPath(prefix, methodPath),
    })
  }

  if (compositeDecorators.length > 0) {
    const { rules } = loadCrudRules(repoRoot)

    for (const name of compositeDecorators) {
      const binding = bindings.factoryBound.has(name) ? 'factory' : 'direct'
      const usagePattern = new RegExp(`@${name}\\s*\\(`, 'g')

      for (const usage of text.matchAll(usagePattern)) {
        const openParen = (usage.index ?? 0) + usage[0].length - 1
        const { entry } = expandCompositeDecorator(text, name, openParen, binding, rules, label)

        routes.push({ ...entry, fullPath: nestJoinPath(prefix, entry.path) })
      }
    }
  }

  return {
    file: label,
    className: readClassName(text, (controllerMatch.index ?? 0) + controllerMatch[0].length),
    prefix,
    prefixOptions: controllerArgs.trailingOptions,
    compositeDecorators,
    routes,
  }
}

// ─── contract/routes.ts 解析 ────────────────────────────────────────────────────

export const CONTRACT_ROUTES_FILE = 'packages/platform-any/contract/src/routes.ts'

/** 契约值必须是单字面量绝对路径：前面无 query/hash、无连续斜杠、非根无尾斜杠 */
export function normalizeContractPath(raw: string, label: string): string {
  if (!raw.startsWith('/')) fail(`${label} 的值必须以 / 开头（实际 ${JSON.stringify(raw)}）`)
  if (raw.includes('//')) fail(`${label} 的值出现连续斜杠：${JSON.stringify(raw)}`)
  if (raw.includes('?') || raw.includes('#'))
    fail(`${label} 的值带 query / hash：${JSON.stringify(raw)}`)
  if (raw.length > 1 && raw.endsWith('/'))
    fail(`${label} 的值不应以 / 结尾：${JSON.stringify(raw)}`)
  return raw
}

/**
 * 只支持现有文件形态：`export const XxxRoutes = { KEY: 'literal', ... } as const`。
 * 分组体的每一非空行必须是 `KEY: '字面量'` —— 计算值 / spread / 模板串直接 fail，
 * 不给「解析半截」留静默通道。
 */
export function parseContractGroups(text: string): IContractGroup[] {
  const stripped = stripComments(text)
  const groups: IContractGroup[] = []

  for (const groupMatch of stripped.matchAll(/export const (\w+) = \{([\s\S]*?)\} as const/g)) {
    const [, name = '', body = ''] = groupMatch
    const entries: IContractEntry[] = []

    for (const line of body.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (trimmed === '' || trimmed === ',') continue

      const entry = /^([A-Z][A-Z0-9_]*)\s*:\s*'([^']*)'\s*,?$/.exec(trimmed)
      if (entry === null) {
        fail(
          `contract/routes.ts 的 ${name} 分组里出现无法解析的条目：${trimmed}` +
            "（本守卫只支持 KEY: '字面量' 单行形态；计算值 / spread 请扩展扫描器）",
        )
      }

      const [, key = '', value = ''] = entry
      entries.push({
        group: name,
        key,
        value: normalizeContractPath(value, `${name}.${key}`),
      })
    }

    groups.push({ name, entries })
  }

  if (groups.length === 0)
    fail('contract/routes.ts 里没有解析到任何 `export const XxxRoutes = { ... } as const` 分组')

  return groups
}

// ─── 对账判定（纯函数，供篡改自测复用）──────────────────────────────────────────

export function controllerPrefixOf(entry: IControllerCatalogEntry): string {
  if (entry.prefix === '') return '/'
  // Nest 的 addLeadingSlash：`@Controller('auth')` 的路由前缀是 `/auth`
  return entry.prefix.startsWith('/') ? entry.prefix : `/${entry.prefix}`
}

/** 路径段拆分；根 `/` 是空段集 */
export function pathSegments(path: string): string[] {
  return path === '/' ? [] : path.split('/').filter(Boolean)
}

/**
 * 占位段识别：Nest 源的 `:id` / `:id(\d+)` 与 OpenAPI（以及 C9 起的 contract 值）的
 * `{id}` 是同一语义的两种语法。controller 侧永远是 `:`，contract 侧自 C9 / D10 起是
 * `{}` —— 比对时归一到同一占位名，而不是要求两侧逐字相同。
 */
export function isPlaceholderSegment(segment: string): boolean {
  return segment.startsWith(':') || /^\{[^}]*\}$/.test(segment)
}

/**
 * 占位段的名字：`:id` → `id`，`:id(\d+)` → `id`，`{id}` → `id`
 * （正则约束体只当通配，不校验内容；两侧语法统一后名字才是消费面的锚）。
 */
export function placeholderName(segment: string): string {
  if (segment.startsWith('{')) return segment.slice(1, -1)

  const name = segment.slice(1)
  const parenIndex = name.indexOf('(')
  return parenIndex === -1 ? name : name.slice(0, parenIndex)
}

/**
 * 带参路由 pattern 与具体路径匹配（`:name` / `:name(regex)` / `{name}` 都按单段通配）。
 *
 * C4（C8 review P2-1）：**两侧都是模板段时必须逐段同名**。`:id` 与 `:idd` 段形相同、
 * 名字不同，旧实现会认为匹配 —— 于是契约里的占位名写错（或路由改名）在反孤儿断言里
 * 静默通过。名字是消费面填参（`fillRoute(…, { id })`）的锚，必须一致；C9 起 contract
 * 侧写 `{id}`、controller 侧写 `:id`，比对前按名字归一。
 */
export function matchesRoutePattern(concrete: string, pattern: string): boolean {
  const concreteSegments = pathSegments(concrete)
  const patternSegments = pathSegments(pattern)
  if (concreteSegments.length !== patternSegments.length) return false

  return patternSegments.every((segment, index) => {
    const concreteSegment = concreteSegments[index]

    if (!isPlaceholderSegment(segment)) return segment === concreteSegment
    if (concreteSegment === '' || concreteSegment === undefined) return false

    // 占位名一致性：contract `{id}` vs 路由 `:idd`（以及反向 `{idd}` vs `:id`）必须红
    if (isPlaceholderSegment(concreteSegment))
      return placeholderName(concreteSegment) === placeholderName(segment)

    return true
  })
}

/** a) 路由覆盖：精确相等，或某常量值为其段前缀（根 `/` 只做精确匹配，避免它覆盖全部路由） */
export function isRouteCovered(fullPath: string, contractValues: ReadonlySet<string>): boolean {
  if (fullPath === '/') return contractValues.has('/')

  for (const value of contractValues) {
    if (value === '/') continue
    if (fullPath === value || fullPath.startsWith(`${value}/`)) return true
  }
  return false
}

/** b) 契约锚定：controller 前缀 / 路由精确值 / 路由段前缀 / 带参路由 pattern */
export function isContractValueAnchored(
  value: string,
  controllerPrefixes: ReadonlySet<string>,
  routeFullPaths: readonly string[],
): boolean {
  if (controllerPrefixes.has(value)) return true

  if (value === '/') return false

  return routeFullPaths.some(
    (route) =>
      route === value || route.startsWith(`${value}/`) || matchesRoutePattern(value, route),
  )
}

export function collectPrefixProblems(
  catalog: IControllerCatalogEntry[],
  contractEntries: IContractEntry[],
): string[] {
  const contractValues = new Set(contractEntries.map((entry) => entry.value))
  const problems: string[] = []

  for (const entry of catalog) {
    const prefix = controllerPrefixOf(entry)
    if (!contractValues.has(prefix)) {
      problems.push(
        `controller 前缀 ${prefix}（${entry.file}#${entry.className}）在 contract/routes.ts 中没有精确相等的常量；` +
          '补一个前缀常量（U2a 只做前缀级，方法级命名端点按需再加）',
      )
    }
  }

  return problems
}

export function collectRouteCoverageProblems(
  catalog: IControllerCatalogEntry[],
  contractEntries: IContractEntry[],
): string[] {
  const contractValues = new Set(contractEntries.map((entry) => entry.value))
  const problems: string[] = []

  for (const entry of catalog) {
    for (const route of entry.routes) {
      if (!isRouteCovered(route.fullPath, contractValues)) {
        problems.push(
          `路由 ${route.verb} ${route.fullPath}（${entry.file}#${route.handler}` +
            `${route.generatedBy === undefined ? '' : `，${route.generatedBy} 展开`}）` +
            '没有任何 contract 常量覆盖；补 controller 前缀常量或该方法的命名端点',
        )
      }
    }
  }

  return problems
}

export function collectContractOrphanProblems(
  catalog: IControllerCatalogEntry[],
  contractEntries: IContractEntry[],
): string[] {
  const controllerPrefixes = new Set(catalog.map(controllerPrefixOf))
  const routeFullPaths = catalog.flatMap((entry) => entry.routes.map((route) => route.fullPath))
  const problems: string[] = []

  for (const entry of contractEntries) {
    if (isContractValueAnchored(entry.value, controllerPrefixes, routeFullPaths)) continue

    problems.push(
      `contract 常量 ${entry.group}.${entry.key}=${entry.value} 不对应任何 controller 前缀 / 控制器字面量路由` +
        '（反孤儿：先确认路由是否真的不存在，再决定改契约还是补路由）',
    )

    // 诊断增强：同形但占位名不同时给出精确原因（否则上面那条读起来像「路由不存在」）
    if (entry.value.includes(':') || entry.value.includes('{')) {
      const valueSegments = pathSegments(entry.value)
      const shapeMatch = routeFullPaths.find(
        (route) =>
          pathSegments(route).length === valueSegments.length &&
          pathSegments(route).every((segment, index) => {
            const valueSegment = valueSegments[index]
            if (isPlaceholderSegment(segment) && valueSegment !== undefined)
              return isPlaceholderSegment(valueSegment)
            return segment === valueSegment
          }),
      )
      if (shapeMatch !== undefined)
        problems.push(
          `contract 常量 ${entry.group}.${entry.key}=${entry.value} 与路由 ${shapeMatch} 段形相同但` +
            '占位名不一致（contract `{id}` vs 路由 `:idd`，或反向）—— 消费面按名字填参，名字必须逐段同名',
        )
    }
  }

  return problems
}

/**
 * 分组结构抽查（弱断言）：已知分组的值落在各自域名下；新分组必须在这里登记域名。
 * 不校验「每个域恰好一个分组」—— 分组粒度是命名决策，不是机械事实。
 */
export const ROUTE_GROUP_DOMAINS: Record<string, readonly string[]> = {
  AuthRoutes: ['/auth'],
  SystemRoutes: ['/system'],
  SystemEndpointRoutes: ['/system'],
  // AppRoutes 历史上混装了跨域端点：/deps 是根级依赖清单，/ 是 AppController 根
  AppRoutes: ['/app', '/deps', '/'],
  SecurityRoutes: ['/security'],
  SharedRoutes: ['/shared'],
}

export function collectGroupStructureProblems(groups: IContractGroup[]): string[] {
  const problems: string[] = []
  const seenValues = new Map<string, string>()

  for (const group of groups) {
    if (group.entries.length === 0) problems.push(`contract 分组 ${group.name} 是空分组`)

    const domains = ROUTE_GROUP_DOMAINS[group.name]
    if (domains === undefined) {
      problems.push(
        `contract 分组 ${group.name} 未在 ROUTE_GROUP_DOMAINS 登记所属域名（分组结构抽查）`,
      )
    }

    for (const entry of group.entries) {
      if (domains !== undefined) {
        const inDomain = domains.some((domain) =>
          domain === '/'
            ? entry.value === '/'
            : entry.value === domain || entry.value.startsWith(`${domain}/`),
        )
        if (!inDomain) {
          problems.push(
            `contract 常量 ${entry.group}.${entry.key}=${entry.value} 不在该分组域名 [${domains.join(', ')}] 下`,
          )
        }
      }

      const previous = seenValues.get(entry.value)
      if (previous !== undefined) {
        problems.push(`contract 值 ${entry.value} 重复：${previous} 与 ${entry.group}.${entry.key}`)
      } else {
        seenValues.set(entry.value, `${entry.group}.${entry.key}`)
      }
    }
  }

  return problems
}

export interface ILoadedRouteCatalog {
  groups: IContractGroup[]
  entries: IContractEntry[]
  contractRefs: ReadonlyMap<string, string>
  catalog: IControllerCatalogEntry[]
}

/**
 * 一次性加载扫描结果：contract 分组 + 全部 controller（含 CRUD 展开）。
 * 两条命令（routes / coverage）共用，避免各自扫描导致「同一路由在一条门禁里存在、在另一条里不存在」。
 */
export function loadRouteCatalog(repoRoot = REPO_ROOT): ILoadedRouteCatalog {
  const contractText = readFileSync(join(repoRoot, CONTRACT_ROUTES_FILE), 'utf8')
  const groups = parseContractGroups(contractText)
  const entries = groups.flatMap((group) => group.entries)
  // `Group.KEY` → 值：controller 装饰器现在允许直接引用契约常量（U2b），解析后再对账
  const contractRefs = new Map(entries.map((entry) => [`${entry.group}.${entry.key}`, entry.value]))
  const catalog = listAllControllerFiles(repoRoot).map((file) =>
    parseControllerFile(file, contractRefs, repoRoot),
  )

  return { groups, entries, contractRefs, catalog }
}

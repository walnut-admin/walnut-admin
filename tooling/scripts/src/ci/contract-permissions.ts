/**
 * `pnpm walnut contract:permissions` —— 权限码 parity 门禁（controller 权限点 ↔ `@walnut/contract`
 * 权限码），C12 从 server 的 `apps/api/test/architecture/permissions-parity.drift.spec.ts` 迁入。
 *
 * 迁入判据（D11）：扫描面只读源码文本（fs + 正则、零装载）；唯一原来的运行时依赖是
 * `import { SystemPermissions … } from '@walnut/contract'` —— 迁到 tooling 后改为**源码解析**
 * （与 check-seed 的 `parseContractConstValues` 同一口径：读 `permissions.ts` 的
 * `export const X = { … } as const` 对象字面量，不 import 构建产物 / dist）。
 *
 * 判据（与原 spec 一一对应）：
 * ① 扫描面（纯 fs + 正则，零装载）：
 *    - `apps/server/apps/api/src/**` 与 `apps/server/libs/<lib>/src/**` 下的全部 `*.ts`
 *      （排除 `*.spec.ts` / `__tests__` / `*.d.ts`；新增 lib 自动纳入，不维护清单）；
 *    - `@WalnutAdminDecoratorHasPermission(...)`：支持单字面量、`A.B` / `A.B.C` 常量引用、
 *      数组（AND 组合），第二参 mode 忽略；
 *    - `@SetMetadata(WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION, X)`：与
 *      HasPermission 同源的权限元数据（`app:key:read` 走这一形态）。
 *
 *    常量引用按**同一文件**里的 `const X = { ... }` 对象字面量解析（`opaque.admin` /
 *    demo / error 这类仍用本地 const 的地方）；contract 分组名（`SystemPermissions` /
 *    `AppPermissions` / `MePermissions`）按**源码解析出的对象树**解析。无法解析的引用、
 *    非权限形态的字面量、模板串、变量：一律 fail（`PermissionScanError`），不静默跳过。
 *
 * ② 对账（双向锚定 + 唯一）：
 *    a) 每个装饰器实参都被 contract 覆盖（**排除** `app:demo:*` / `app:error:*`：仅服务端
 *       演练端点，无跨端消费；排除项只允许出现在 demo / error 两个 controller 里）；
 *    b) 反孤儿：每个 contract 值都被真实装饰器（或权限 SetMetadata）锚定；
 *    c) contract 值全仓唯一、形态合法、不含排除前缀。
 *
 * ③ 已知边界（如实记录，不是静默豁免）：
 *    - **复合路由装饰器不携带权限**：`WalnutCrudDecorators(...)` 只负责 HTTP 谓词 / swagger /
 *      操作日志，**不接收也不生成权限**；controller 里 CRUD 装饰器旁都显式挂着
 *      `@WalnutAdminDecoratorHasPermission(...)`，因此权限扫描面没有「库内生成的隐藏权限实参」。
 *      若将来把权限塞进工厂 options，本守卫扫不到 —— 届时必须扩展扫描器。
 *    - controller 之外的权限字符串（api-spec / e2e / seed）不在本守卫面内：seed 侧由
 *      `tooling/scripts/src/ci/check-seed.ts` 做单侧包含（`sys_menu.permission ⊆ 全集`）。
 *    - **import 别名盲区（C4 记录）**：`import { WalnutAdminDecoratorHasPermission as HP }`
 *      之后再 `@HP(...)` 的执行点当前**扫不到**（扫描器按装饰器原名匹配，不解析 import
 *      别名表）。全仓目前 0 处此形态，因此风险低；一旦出现，要么改回原名，要么在扫描前
 *      解析 import 别名表 —— 那时本守卫的覆盖面才算完整。
 *    - `permission.guard.ts` 的 visitor 白名单已直接引用 contract（`AppPermissions.SHARED.ALI.STS`），
 *      不再是裸串；它不属于装饰器实参，不参与锚定。
 *
 * 解析前先剥注释（字符串里的 `//` / `/*` 原样保留）—— 注释掉的旧权限串不能参与对账。
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { ViolationError } from '../lib/errors.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

/** contract 权限码的源码路径（不 import dist：tooling 要的是随仓库提交的源码文本） */
export const CONTRACT_PERMISSIONS_FILE = 'packages/platform-any/contract/src/permissions.ts'
/** contract 的三个权限分组（与 `permissions.ts` 的导出名一致） */
export const CONTRACT_PERMISSION_GROUPS = [
  'SystemPermissions',
  'AppPermissions',
  'MePermissions',
] as const

/** 扫描器遇到「不支持的形态 / 无法解析的输入」时抛这个（改代码就能过，不是脚本崩了） */
export class PermissionScanError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PermissionScanError'
  }
}

function fail(message: string): never {
  throw new PermissionScanError(message)
}

// ─── 文本工具（纯文本、零装载；与 route-scan 同款剥注释）──────────────────────

/** 剥离 `//` 行注释与块注释（字符串 / 模板串内部的 `//` 与 `/*` 原样保留）。 */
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

/** 从 `(` / `[` / `{` 位置起找到配对的闭符号（跳过字符串内部；支持嵌套与混合括号） */
function findMatching(text: string, openIndex: number): number {
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' }
  const stack: string[] = []
  let quote: string | null = null

  for (let i = openIndex; i < text.length; i++) {
    const char = text[i]
    if (char === undefined) break

    if (quote !== null) {
      if (char === '\\') i++
      else if (char === quote) quote = null
      continue
    }

    if (char === "'" || char === '"' || char === '`') {
      quote = char
      continue
    }

    const closer = pairs[char]
    if (closer !== undefined) {
      stack.push(closer)
      continue
    }

    if (char === ')' || char === ']' || char === '}') {
      if (stack.pop() !== char) fail('括号不配对（扫描器输入被截断？）')
      if (stack.length === 0) return i
    }
  }

  fail('括号不配对（扫描器输入被截断？）')
}

/** 读取单/双引号字符串字面量（处理反斜杠转义） */
function readString(
  text: string,
  start: number,
  label: string,
): { value: string; endIndex: number } {
  const quote = text[start]
  if (quote !== "'" && quote !== '"') fail(`${label}: 期望字符串字面量`)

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

  fail(`${label}: 字符串字面量没有闭合`)
}

/** 按顶层逗号切分参数表（忽略括号 / 方括号 / 花括号与字符串内部的逗号） */
function splitTopLevel(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let quote: string | null = null
  let start = 0

  for (let i = 0; i < text.length; i++) {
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

    if (char === '(' || char === '[' || char === '{') depth++
    else if (char === ')' || char === ']' || char === '}') depth--
    else if (char === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim())
      start = i + 1
    }
  }

  const tail = text.slice(start).trim()
  if (tail !== '') parts.push(tail)
  return parts
}

// ─── 对象字面量解析（contract 分组与同文件 const 共用）──────────────────────────

type ObjectTree = Record<string, unknown>

export function isObjectTree(value: unknown): value is ObjectTree {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function skipWhitespace(text: string, index: number): number {
  let i = index
  while (i < text.length && /\s/.test(text.charAt(i))) i++
  return i
}

/** 跳过非字符串 / 非对象的表达式（数组、数字、函数调用…）到顶层逗号或闭括号 */
function skipExpression(text: string, index: number): number {
  let depth = 0
  let quote: string | null = null

  for (let i = index; i < text.length; i++) {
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

    if (char === '(' || char === '[' || char === '{') depth++
    else if (char === ')' || char === ']' || char === '}') {
      if (depth === 0) return i
      depth--
    } else if (char === ',' && depth === 0) return i
  }

  return text.length
}

function readObjectKey(
  text: string,
  index: number,
  label: string,
): { name: string; endIndex: number } {
  const char = text[index]
  if (char === "'" || char === '"') {
    const literal = readString(text, index, label)
    return { name: literal.value, endIndex: literal.endIndex }
  }

  const match = /^[a-z_$][\w$]*/i.exec(text.slice(index))
  if (match === null) fail(`${label}: 对象键无法解析（位置 ${index}）`)
  return { name: match[0], endIndex: index + match[0].length }
}

export function parseObjectLiteral(text: string, openBrace: number, label: string): ObjectTree {
  const value: ObjectTree = {}
  let i = openBrace + 1

  for (;;) {
    i = skipWhitespace(text, i)
    const char = text[i]
    if (char === undefined) fail(`${label}: 对象字面量没有闭合`)
    if (char === '}') return value
    if (char === ',') {
      i++
      continue
    }

    const key = readObjectKey(text, i, label)
    i = skipWhitespace(text, key.endIndex)
    if (text[i] !== ':') fail(`${label}: 对象键 ${key.name} 后缺少冒号`)
    i = skipWhitespace(text, i + 1)

    const valueStart = text[i]
    if (valueStart === "'" || valueStart === '"') {
      const literal = readString(text, i, label)
      value[key.name] = literal.value
      i = literal.endIndex
      continue
    }

    if (valueStart === '{') {
      const nestedStart = i
      const nested = parseObjectLiteral(text, nestedStart, `${label}.${key.name}`)
      value[key.name] = nested
      // 找到该嵌套对象的闭括号（parser 已消费完，重算一次避免把值混进外层）
      i = findMatching(text, nestedStart) + 1
      continue
    }

    i = skipExpression(text, i)
  }
}

/** 同一文件内的全部对象常量（解析失败的条目留给引用解析阶段报红） */
function parseLocalObjects(text: string): Map<string, ObjectTree> {
  const map = new Map<string, ObjectTree>()
  for (const match of text.matchAll(/(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*\{/g)) {
    const name = match[1]
    if (name === undefined) continue
    const openBrace = (match.index ?? 0) + match[0].length - 1
    try {
      map.set(name, parseObjectLiteral(text, openBrace, `const ${name}`))
    } catch {
      // 非权限常量（含不可解析表达式）：不登记；若被权限装饰器引用，解析阶段会 fail loudly。
    }
  }
  return map
}

// ─── contract 对象树（源码解析，不 import 运行时）───────────────────────────────

export interface IContractObject {
  /** contract 导出的分组名 → 解析出的对象树 */
  name: string
  value: ObjectTree
}

/**
 * 从 contract 源码解析三个权限分组的对象树。
 *
 * 找不到分组块 / 块里解析不到字符串叶子 —— 直接抛：空树会让「反孤儿」永远通过。
 */
export function loadContractPermissionTrees(repoRoot = REPO_ROOT): IContractObject[] {
  const source = join(repoRoot, CONTRACT_PERMISSIONS_FILE)
  if (!existsSync(source))
    throw new PermissionScanError(`contract 权限码源文件不存在：${CONTRACT_PERMISSIONS_FILE}`)
  const text = stripComments(readFileSync(source, 'utf8'))

  return CONTRACT_PERMISSION_GROUPS.map((name) => {
    const match = new RegExp(`export const ${name}\\s*=\\s*\\{`).exec(text)
    if (match === null)
      throw new PermissionScanError(
        `${CONTRACT_PERMISSIONS_FILE} 里找不到 \`export const ${name} = { … } as const\``,
      )
    const openBrace = (match.index ?? 0) + match[0].length - 1
    const value = parseObjectLiteral(text, openBrace, `${CONTRACT_PERMISSIONS_FILE}#${name}`)
    const leaves = Object.keys(value).length
    if (leaves === 0)
      throw new PermissionScanError(
        `${CONTRACT_PERMISSIONS_FILE} 的 ${name} 解析到 0 个成员 —— 空值集会让权限 parity 静默通过`,
      )
    return { name, value }
  })
}

// ─── 装饰器实参解析 ─────────────────────────────────────────────────────────────

function resolveChain(
  expression: string,
  label: string,
  localObjects: ReadonlyMap<string, ObjectTree>,
  contractObjects: readonly IContractObject[],
): string {
  const segments = expression.split('.')
  const [root = '', ...keys] = segments
  if (keys.length === 0) fail(`${label}: 权限实参不是常量引用（${expression}）`)

  const contractObject = contractObjects.find((entry) => entry.name === root)
  const localObject = localObjects.get(root)
  if (contractObject === undefined && localObject === undefined) {
    fail(`${label}: 权限常量 ${root} 无法解析（既不是 contract 分组，也不是同文件对象常量）`)
  }

  let node: unknown = contractObject?.value ?? localObject
  for (const key of keys) {
    if (!isObjectTree(node) || !Object.hasOwn(node, key)) {
      fail(`${label}: 权限常量路径 ${expression} 在 ${key} 处解析失败（拼错？）`)
    }
    node = node[key]
  }

  if (typeof node !== 'string') {
    fail(`${label}: 权限常量路径 ${expression} 的叶子不是字符串`)
  }
  return node
}

function parsePermissionExpression(
  expression: string,
  label: string,
  localObjects: ReadonlyMap<string, ObjectTree>,
  contractObjects: readonly IContractObject[],
): string[] {
  const trimmed = expression.trim()
  if (trimmed === '') fail(`${label}: 权限实参为空`)

  if (trimmed.startsWith('[')) {
    const close = findMatching(trimmed, 0)
    if (trimmed.slice(close + 1).trim() !== '') fail(`${label}: 数组权限实参后有多余内容`)
    const elements = splitTopLevel(trimmed.slice(1, close))
    if (elements.length === 0) fail(`${label}: 数组权限实参为空`)
    return elements.map((element) => {
      if (element.startsWith("'") || element.startsWith('"')) {
        const literal = readString(element, 0, label)
        if (element.slice(literal.endIndex).trim() !== '') fail(`${label}: 权限字面量后有多余内容`)
        return literal.value
      }
      return resolveChain(element, label, localObjects, contractObjects)
    })
  }

  if (trimmed.startsWith("'") || trimmed.startsWith('"')) {
    const literal = readString(trimmed, 0, label)
    if (trimmed.slice(literal.endIndex).trim() !== '')
      fail(`${label}: 权限字面量后有多余内容（只支持单个字面量）`)
    return [literal.value]
  }

  if (trimmed.includes('`')) fail(`${label}: 权限实参用了模板串（不允许动态拼接）`)

  return [resolveChain(trimmed, label, localObjects, contractObjects)]
}

// ─── 扫描 ───────────────────────────────────────────────────────────────────────

export interface IPermissionEntry {
  file: string
  line: number
  /** 装饰器里的原始实参（报错定位用） */
  raw: string
  value: string
  form: 'has-permission' | 'set-metadata'
}

const HAS_PERMISSION_MARKER = 'WalnutAdminDecoratorHasPermission('
const HAS_PERMISSION_DEFINITION_FILE =
  'apps/server/libs/guards/src/decorators/hasPermission.decorator.ts'
const SET_METADATA_MARKER = 'SetMetadata('

/** 不进 contract 的前缀：仅服务端演练端点，无跨端消费（C3 计划范围） */
export const EXCLUDED_PREFIXES = ['app:demo:', 'app:error:'] as const
/** 排除前缀只允许出现在这两处；出现在别处照样报红 */
export const EXCLUDED_FILE_SUFFIXES = [
  'libs/app-domain/src/demo/demo.controller.ts',
  'libs/app-domain/src/error/error.controller.ts',
] as const

function listTsFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '__tests__')
      continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      listTsFiles(full, out)
      continue
    }
    if (!entry.isFile() || !entry.name.endsWith('.ts')) continue
    if (entry.name.endsWith('.spec.ts') || entry.name.endsWith('.d.ts')) continue
    out.push(full)
  }
  return out
}

/** 扫描面：apps/server/apps/api/src + 每个 lib 的 src（新增 lib 自动纳入） */
export function listScanFiles(repoRoot = REPO_ROOT): string[] {
  const appFiles = listTsFiles(join(repoRoot, 'apps/server/apps/api/src'))
  const libsRoot = join(repoRoot, 'apps/server/libs')
  const libFiles = readdirSync(libsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => listTsFiles(join(libsRoot, entry.name, 'src')))

  return [...appFiles, ...libFiles].sort()
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length
}

function scanFile(
  file: string,
  repoRoot: string,
  contractObjects: readonly IContractObject[],
): { entries: IPermissionEntry[]; callCount: number } {
  const rel = relative(repoRoot, file).split(sep).join('/')
  if (rel === HAS_PERMISSION_DEFINITION_FILE) return { entries: [], callCount: 0 }

  const text = stripComments(readFileSync(file, 'utf8'))
  const localObjects = parseLocalObjects(text)
  const entries: IPermissionEntry[] = []
  let callCount = 0

  for (let index = text.indexOf(HAS_PERMISSION_MARKER); index >= 0;) {
    callCount++
    const openParen = index + HAS_PERMISSION_MARKER.length - 1
    const closeParen = findMatching(text, openParen)
    const args = splitTopLevel(text.slice(openParen + 1, closeParen))
    const firstArg = args[0]
    if (firstArg === undefined) fail(`${rel}:${lineOf(text, index)} HasPermission 没有实参`)
    for (const value of parsePermissionExpression(
      firstArg,
      `${rel}:${lineOf(text, index)} HasPermission`,
      localObjects,
      contractObjects,
    )) {
      entries.push({
        file: rel,
        line: lineOf(text, index),
        raw: firstArg,
        value,
        form: 'has-permission',
      })
    }
    index = text.indexOf(HAS_PERMISSION_MARKER, closeParen)
  }

  for (let index = text.indexOf(SET_METADATA_MARKER); index >= 0;) {
    const openParen = index + SET_METADATA_MARKER.length - 1
    const closeParen = findMatching(text, openParen)
    const args = splitTopLevel(text.slice(openParen + 1, closeParen))
    const [keyArg = '', valueArg] = args
    if (
      keyArg.endsWith('.PERMISSION') &&
      keyArg.includes('WalnutAdminConstDecoratorPermissionMetadataKey')
    ) {
      callCount++
      if (valueArg === undefined) fail(`${rel}:${lineOf(text, index)} 权限 SetMetadata 没有值实参`)
      for (const value of parsePermissionExpression(
        valueArg,
        `${rel}:${lineOf(text, index)} SetMetadata(PERMISSION)`,
        localObjects,
        contractObjects,
      )) {
        entries.push({
          file: rel,
          line: lineOf(text, index),
          raw: valueArg,
          value,
          form: 'set-metadata',
        })
      }
    }
    index = text.indexOf(SET_METADATA_MARKER, closeParen)
  }

  return { entries, callCount }
}

export interface IPermissionScanResult {
  fileCount: number
  entries: IPermissionEntry[]
  /** 每个文件解析到的装饰器调用点数（数组实参算 1 个调用点、多个权限值） */
  callCounts: Map<string, number>
}

export function scanAll(
  repoRoot = REPO_ROOT,
  contractObjects: readonly IContractObject[] = loadContractPermissionTrees(repoRoot),
): IPermissionScanResult {
  const files = listScanFiles(repoRoot)
  const callCounts = new Map<string, number>()
  const entries: IPermissionEntry[] = []

  for (const file of files) {
    const rel = relative(repoRoot, file).split(sep).join('/')
    const result = scanFile(file, repoRoot, contractObjects)
    entries.push(...result.entries)
    if (result.callCount > 0) callCounts.set(rel, result.callCount)
  }

  return { fileCount: files.length, entries, callCounts }
}

// ─── contract 叶子 ──────────────────────────────────────────────────────────────

export interface IContractLeaf {
  path: string
  value: string
}

function collectLeaves(node: unknown, path: string, out: IContractLeaf[]): void {
  if (typeof node === 'string') {
    out.push({ path, value: node })
    return
  }
  if (!isObjectTree(node)) return
  for (const [key, child] of Object.entries(node)) collectLeaves(child, `${path}.${key}`, out)
}

export function contractLeaves(contractObjects: readonly IContractObject[]): IContractLeaf[] {
  const leaves: IContractLeaf[] = []
  for (const object of contractObjects) collectLeaves(object.value, object.name, leaves)
  return leaves
}

// ─── 对账判定（纯函数，供篡改自测复用）──────────────────────────────────────────

// 段字符集覆盖 `app:health:memory-heap` 这类带连字符的值；不允许空格 / 大写前缀外的形态
const PERMISSION_PATTERN = /^(?:system|app|me):[\w-]+(?::[\w-]+)*$/

function isExcludedFile(file: string): boolean {
  return EXCLUDED_FILE_SUFFIXES.some((suffix) => file.endsWith(suffix))
}

export interface IParityInput {
  entries: readonly IPermissionEntry[]
  contractValues: readonly string[]
}

/** a) 装饰器实参 → contract 覆盖（排除前缀只允许出现在 demo / error） */
export function collectCoverageProblems(input: IParityInput): string[] {
  const contractSet = new Set(input.contractValues)
  const problems: string[] = []

  for (const entry of input.entries) {
    const excluded = EXCLUDED_PREFIXES.some((prefix) => entry.value.startsWith(prefix))
    if (excluded) {
      if (!isExcludedFile(entry.file)) {
        problems.push(
          `${entry.file}:${entry.line} 的 ${entry.value} 命中了排除前缀，但文件不是 demo / error controller` +
            `（排除只给服务端演练端点的 ${EXCLUDED_FILE_SUFFIXES.join(' / ')}）`,
        )
      }
      continue
    }

    if (!contractSet.has(entry.value)) {
      problems.push(
        `${entry.file}:${entry.line} 的权限点 ${entry.value}（实参 ${entry.raw}）不在 @walnut/contract 的权限全集里` +
          '（上收：在 permissions.ts 登记，或确认它该不该存在）',
      )
    }
  }

  return problems
}

/** b) 反孤儿：每个 contract 值都被装饰器 / 权限 SetMetadata 锚定 */
export function collectReverseProblems(input: IParityInput): string[] {
  const anchored = new Set(input.entries.map((entry) => entry.value))
  const problems: string[] = []

  for (const value of input.contractValues) {
    if (!anchored.has(value)) {
      problems.push(
        `contract 权限码 ${value} 没有任何 HasPermission / SetMetadata(PERMISSION) 执行点` +
          '（反孤儿：没有端点的死权限不许进 contract；该删契约值或补端点）',
      )
    }
  }

  return problems
}

/** c) contract 值唯一 + 形态合法；排除前缀不进 contract */
export function collectContractStructureProblems(contractValues: readonly string[]): string[] {
  const problems: string[] = []
  const seen = new Map<string, number>()

  for (const value of contractValues) {
    seen.set(value, (seen.get(value) ?? 0) + 1)
    if (!PERMISSION_PATTERN.test(value)) {
      problems.push(
        `contract 权限码 ${value} 形态不合法（期望 system: / app: / me: 前缀 + 非空段）`,
      )
    }
    for (const prefix of EXCLUDED_PREFIXES) {
      if (value.startsWith(prefix)) problems.push(`contract 里出现排除前缀的权限码 ${value}`)
    }
  }

  for (const [value, count] of seen) {
    if (count > 1) problems.push(`contract 权限码 ${value} 重复 ${count} 次（跨分组重复）`)
  }

  return problems
}

export function collectAllProblems(input: IParityInput): string[] {
  return [
    ...collectCoverageProblems(input),
    ...collectReverseProblems(input),
    ...collectContractStructureProblems(input.contractValues),
  ]
}

export interface IPermissionFinding {
  file: string
  detail: string
}

/**
 * 收集全部问题（纯函数式：给个仓库根就能跑，便于用例拿临时目录构造反例）。
 *
 * `contractObjects` / `scan` 缺省从 `repoRoot` 现取（夹具根目录里自带一份 permissions.ts
 * 与 controller 源码，判定来源不借用真实仓库 —— 与 check-seed 的夹具口径一致）。
 */
export function collectFindings(
  repoRoot = REPO_ROOT,
  contractObjects: readonly IContractObject[] = loadContractPermissionTrees(repoRoot),
  scan: IPermissionScanResult = scanAll(repoRoot, contractObjects),
): IPermissionFinding[] {
  const leaves = contractLeaves(contractObjects)
  const contractValues = leaves.map((leaf) => leaf.value)
  const findings: IPermissionFinding[] = []
  const add = (file: string, detail: string): void => {
    findings.push({ file, detail })
  }
  const scanRoot = 'apps/server/apps/api/src + apps/server/libs/*/src'

  // 基础面非空（扫描面为空 / 解析全漏时本守卫必须报警，而不是静默通过）
  if (scan.fileCount === 0) add(scanRoot, '扫描到的源码文件数为 0')
  if (scan.entries.length === 0) add(scanRoot, '扫描到的权限装饰器实参数为 0')
  if (scan.entries.length <= 100)
    add(scanRoot, `扫描到的权限装饰器实参数偏少（${scan.entries.length} ≤ 100）—— 扫描器退化了？`)
  if (contractValues.length === 0) add(CONTRACT_PERMISSIONS_FILE, 'contract 权限码数为 0')
  if (contractValues.length <= 100)
    add(
      CONTRACT_PERMISSIONS_FILE,
      `contract 权限码数偏少（${contractValues.length} ≤ 100）—— 源码解析器退化了？`,
    )
  if (!scan.entries.some((entry) => entry.form === 'has-permission'))
    add(scanRoot, '扫描面里没有 HasPermission 形态（只覆盖到 SetMetadata 是不完整的）')
  if (!scan.entries.some((entry) => entry.form === 'set-metadata'))
    add(scanRoot, '扫描面里没有 SetMetadata(PERMISSION) 形态（`app:key:read` 会变成孤儿）')

  for (const problem of collectCoverageProblems({ entries: scan.entries, contractValues }))
    add(scanRoot, problem)
  for (const problem of collectReverseProblems({ entries: scan.entries, contractValues }))
    add(CONTRACT_PERMISSIONS_FILE, problem)
  for (const problem of collectContractStructureProblems(contractValues))
    add(CONTRACT_PERMISSIONS_FILE, problem)

  // 扫描完整性：出现的每个装饰器标记都被解析（不允许有标记却没产出调用点）
  for (const file of listScanFiles(repoRoot)) {
    const rel = relative(repoRoot, file).split(sep).join('/')
    if (rel === HAS_PERMISSION_DEFINITION_FILE) continue
    const text = stripComments(readFileSync(file, 'utf8'))
    let markerCount = 0
    for (
      let index = text.indexOf(HAS_PERMISSION_MARKER);
      index >= 0;
      index = text.indexOf(HAS_PERMISSION_MARKER, index + HAS_PERMISSION_MARKER.length)
    ) {
      markerCount++
    }
    // SetMetadata(PERMISSION) 形态单独数：key.controller 一个文件
    const setMetadataCount = [
      ...text.matchAll(
        /SetMetadata\(\s*WalnutAdminConstDecoratorPermissionMetadataKey\.PERMISSION\s*,/g,
      ),
    ].length
    const expected = markerCount + setMetadataCount
    const actual = scan.callCounts.get(rel) ?? 0
    if (actual !== expected)
      add(
        rel,
        `装饰器调用点数与标记数不一致（标记 ${expected} 个 / 解析出 ${actual} 个）：` +
          'parser 因异常形态「读到一半停下」会让权限静默少算',
      )
  }

  // 排除前缀只出现在 demo / error controller（不许把真权限藏进排除名单）
  const excludedEntries = scan.entries.filter((entry) =>
    EXCLUDED_PREFIXES.some((prefix) => entry.value.startsWith(prefix)),
  )
  if (excludedEntries.length === 0)
    add(scanRoot, 'demo / error 的权限实参数为 0（演练端点的排除面失去了校验对象）')
  for (const entry of excludedEntries)
    if (!isExcludedFile(entry.file))
      add(
        entry.file,
        `${entry.file}:${entry.line} 的 ${entry.value} 命中排除前缀，但文件不是 demo / error controller`,
      )

  return findings
}

export function main(): void {
  const repoRoot = REPO_ROOT
  out('权限码 parity：controller 权限装饰器 ↔ @walnut/contract 权限码（纯 fs + 正则）')

  let findings: IPermissionFinding[]
  let scan: IPermissionScanResult
  let leaves: IContractLeaf[]
  try {
    const contractObjects = loadContractPermissionTrees(repoRoot)
    scan = scanAll(repoRoot, contractObjects)
    findings = collectFindings(repoRoot, contractObjects, scan)
    leaves = contractLeaves(contractObjects)
  } catch (error) {
    if (error instanceof PermissionScanError)
      throw new ViolationError(`权限扫描器无法解析输入（改代码 / 扩展扫描器）：${error.message}`)
    throw error
  }

  out(
    `  扫描 ${scan.fileCount} 个源码文件 / ${scan.entries.length} 个权限实参 / ` +
      `contract 权限码 ${leaves.length} 个`,
  )

  if (findings.length === 0) {
    line(
      'ok',
      '权限码双向对齐：每个装饰器实参都在 contract 全集、每个 contract 值都有真实执行点、值的唯一性 / 形态 / 排除前缀都正确',
    )
    return
  }

  for (const finding of findings) lineErr('violation', `${finding.file}\n    ${finding.detail}`)
  err(
    '\n权限码是跨端契约：新端点要登记 contract，contract 值必须有执行点；' +
      '排除前缀只给 demo / error 演练端点，不许把真权限藏进去。',
  )
  throw new ViolationError(`权限码 parity 有 ${findings.length} 处问题（明细见上）`)
}

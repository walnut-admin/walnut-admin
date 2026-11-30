import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { AppPermissions, MePermissions, SystemPermissions } from '@walnut/contract'
import { describe, expect, it } from 'vitest'

/**
 * 权限码 parity 守卫（C3）—— 防「controller 权限点 ↔ `@walnut/contract` 权限码」漂移。
 *
 * 背景：权限串此前散落在每个 controller 的本地 `const Permissions` 里，contract 没有任何
 * 权限码；拼错 / 改字母 / 新增端点忘了登记都没有机械判据。C3 把权限码上收为
 * `SystemPermissions` / `AppPermissions` / `MePermissions` 三组常量，本守卫是它的对账面。
 *
 * ① 扫描面（纯 fs + 正则，零装载）：
 *    - `apps/api/src/**` 与 `libs/<lib>/src/**` 下的全部 `*.ts`（排除 `*.spec.ts` /
 *      `__tests__` / `*.d.ts`；新增 lib 自动纳入，不维护清单）；
 *    - `@WalnutAdminDecoratorHasPermission(...)`：支持单字面量、`A.B` / `A.B.C` 常量引用、
 *      数组（`[Permissions.READ, Permissions.LOCK]`，AND 组合），第二参 mode 忽略；
 *    - `@SetMetadata(WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION, X)`：与
 *      HasPermission 同源的权限元数据（`AppKeyCurrentGuard` 的 `app:key:read` 走这一形态，
 *      只扫 HasPermission 会把它误判成孤儿）。`PERMISSION_MODE` 与其它 metadata key 不参与。
 *
 *    常量引用按**同一文件**里的 `const X = { ... }` 对象字面量解析（`opaque.admin` /
 *    demo / error 这类仍用本地 const 的地方）；contract 分组名（`SystemPermissions` /
 *    `AppPermissions` / `MePermissions`）直接按运行期导入的值解析。无法解析的引用、
 *    非权限形态的字面量、模板串、变量：一律 `expect.fail`，不静默跳过。
 *
 * ② 对账（双向锚定 + 唯一）：
 *    a) 每个装饰器实参都被 contract 覆盖（**排除** `app:demo:*` / `app:error:*`：仅服务端
 *       演练端点，无跨端消费，按计划不进 contract；排除项只允许出现在 demo / error 两个
 *       controller 里，出现在别处照样报红）；
 *    b) 反孤儿：每个 contract 值都被真实装饰器（或权限 SetMetadata）锚定 —— 没有执行点的
 *       权限码不许进 contract；
 *    c) contract 值全仓唯一（跨分组重复会让人误以为两个权限点等价）且形态合法
 *       （`system:` / `app:` / `me:` 前缀 + 非空段）。
 *
 * ③ 已知边界（如实记录，不是静默豁免）：
 *    - **复合路由装饰器不携带权限**：`WalnutCrudDecorators(...)` 只负责 HTTP 谓词 / swagger /
 *      操作日志，**不接收也不生成权限**；controller 里 CRUD 装饰器旁都显式挂着
 *      `@WalnutAdminDecoratorHasPermission(...)`，因此权限扫描面没有「库内生成的隐藏权限实参」。
 *      若将来把权限塞进工厂 options，本守卫扫不到 —— 届时必须扩展扫描器（route-catalog 的
 *      复合装饰器盲区是同型先例）。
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

// ─── 文本工具（与 route-catalog.drift.spec 同款：纯文本、零装载）───────────────

/** 剥离 `//` 行注释与块注释（字符串 / 模板串内部的 `//` 与 `/*` 原样保留）。 */
function stripComments(text: string): string {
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
      if (stack.pop() !== char) expect.fail('括号不配对（扫描器输入被截断？）')
      if (stack.length === 0) return i
    }
  }

  expect.fail('括号不配对（扫描器输入被截断？）')
}

/** 读取单/双引号字符串字面量（处理反斜杠转义） */
function readString(
  text: string,
  start: number,
  label: string,
): { value: string; endIndex: number } {
  const quote = text[start]
  if (quote !== "'" && quote !== '"') expect.fail(`${label}: 期望字符串字面量`)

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

  expect.fail(`${label}: 字符串字面量没有闭合`)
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

// ─── 本地常量对象解析（`const X = { KEY: 'value', NESTED: { ... } }`）────────────

type ObjectTree = Record<string, unknown>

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
  if (match === null) expect.fail(`${label}: 对象键无法解析（位置 ${index}）`)
  return { name: match[0], endIndex: index + match[0].length }
}

function parseObjectLiteral(text: string, openBrace: number, label: string): ObjectTree {
  const value: ObjectTree = {}
  let i = openBrace + 1

  for (;;) {
    i = skipWhitespace(text, i)
    const char = text[i]
    if (char === undefined) expect.fail(`${label}: 对象字面量没有闭合`)
    if (char === '}') return value
    if (char === ',') {
      i++
      continue
    }

    const key = readObjectKey(text, i, label)
    i = skipWhitespace(text, key.endIndex)
    if (text[i] !== ':') expect.fail(`${label}: 对象键 ${key.name} 后缺少冒号`)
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

// ─── 装饰器实参解析 ─────────────────────────────────────────────────────────────

interface IContractObject {
  /** contract 导出的分组名 → 运行期对象 */
  name: string
  value: ObjectTree
}

const CONTRACT_OBJECTS: IContractObject[] = [
  { name: 'SystemPermissions', value: SystemPermissions },
  { name: 'AppPermissions', value: AppPermissions },
  { name: 'MePermissions', value: MePermissions },
]

function isObjectTree(value: unknown): value is ObjectTree {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function resolveChain(
  expression: string,
  label: string,
  localObjects: ReadonlyMap<string, ObjectTree>,
): string {
  const segments = expression.split('.')
  const [root = '', ...keys] = segments
  if (keys.length === 0) expect.fail(`${label}: 权限实参不是常量引用（${expression}）`)

  const contractObject = CONTRACT_OBJECTS.find((entry) => entry.name === root)
  const localObject = localObjects.get(root)
  if (contractObject === undefined && localObject === undefined) {
    expect.fail(`${label}: 权限常量 ${root} 无法解析（既不是 contract 分组，也不是同文件对象常量）`)
  }

  let node: unknown = contractObject?.value ?? localObject
  for (const key of keys) {
    if (!isObjectTree(node) || !Object.hasOwn(node, key)) {
      expect.fail(`${label}: 权限常量路径 ${expression} 在 ${key} 处解析失败（拼错？）`)
    }
    node = node[key]
  }

  if (typeof node !== 'string') {
    expect.fail(`${label}: 权限常量路径 ${expression} 的叶子不是字符串`)
  }
  return node
}

function parsePermissionExpression(
  expression: string,
  label: string,
  localObjects: ReadonlyMap<string, ObjectTree>,
): string[] {
  const trimmed = expression.trim()
  if (trimmed === '') expect.fail(`${label}: 权限实参为空`)

  if (trimmed.startsWith('[')) {
    const close = findMatching(trimmed, 0)
    if (trimmed.slice(close + 1).trim() !== '') expect.fail(`${label}: 数组权限实参后有多余内容`)
    const elements = splitTopLevel(trimmed.slice(1, close))
    if (elements.length === 0) expect.fail(`${label}: 数组权限实参为空`)
    return elements.map((element) => {
      if (element.startsWith("'") || element.startsWith('"')) {
        const literal = readString(element, 0, label)
        if (element.slice(literal.endIndex).trim() !== '')
          expect.fail(`${label}: 权限字面量后有多余内容`)
        return literal.value
      }
      return resolveChain(element, label, localObjects)
    })
  }

  if (trimmed.startsWith("'") || trimmed.startsWith('"')) {
    const literal = readString(trimmed, 0, label)
    if (trimmed.slice(literal.endIndex).trim() !== '')
      expect.fail(`${label}: 权限字面量后有多余内容（只支持单个字面量）`)
    return [literal.value]
  }

  if (trimmed.includes('`')) expect.fail(`${label}: 权限实参用了模板串（不允许动态拼接）`)

  return [resolveChain(trimmed, label, localObjects)]
}

// ─── 扫描 ───────────────────────────────────────────────────────────────────────

interface IPermissionEntry {
  file: string
  line: number
  /** 装饰器里的原始实参（报错定位用） */
  raw: string
  value: string
  form: 'has-permission' | 'set-metadata'
}

const HAS_PERMISSION_MARKER = 'WalnutAdminDecoratorHasPermission('
const HAS_PERMISSION_DEFINITION_FILE = 'libs/guards/src/decorators/hasPermission.decorator.ts'
const SET_METADATA_MARKER = 'SetMetadata('

/** 不进 contract 的前缀：仅服务端演练端点，无跨端消费（C3 计划范围） */
const EXCLUDED_PREFIXES = ['app:demo:', 'app:error:'] as const
/** 排除前缀只允许出现在这两处；出现在别处照样报红 */
const EXCLUDED_FILE_SUFFIXES = [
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

/** 扫描面：apps/api/src + 每个 lib 的 src（新增 lib 自动纳入） */
function listScanFiles(): string[] {
  const appFiles = listTsFiles(resolve(process.cwd(), 'apps/api/src'))
  const libsRoot = resolve(process.cwd(), 'libs')
  const libFiles = readdirSync(libsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => listTsFiles(join(libsRoot, entry.name, 'src')))

  return [...appFiles, ...libFiles].sort()
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length
}

function scanFile(file: string): { entries: IPermissionEntry[]; callCount: number } {
  const rel = relative(process.cwd(), file).split(sep).join('/')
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
    if (firstArg === undefined) expect.fail(`${rel}:${lineOf(text, index)} HasPermission 没有实参`)
    for (const value of parsePermissionExpression(
      firstArg,
      `${rel}:${lineOf(text, index)} HasPermission`,
      localObjects,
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
      if (valueArg === undefined)
        expect.fail(`${rel}:${lineOf(text, index)} 权限 SetMetadata 没有值实参`)
      for (const value of parsePermissionExpression(
        valueArg,
        `${rel}:${lineOf(text, index)} SetMetadata(PERMISSION)`,
        localObjects,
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

interface IScanResult {
  fileCount: number
  entries: IPermissionEntry[]
  /** 每个文件解析到的装饰器调用点数（数组实参算 1 个调用点、多个权限值） */
  callCounts: Map<string, number>
}

function scanAll(): IScanResult {
  const files = listScanFiles()
  const callCounts = new Map<string, number>()
  const entries: IPermissionEntry[] = []

  for (const file of files) {
    const rel = relative(process.cwd(), file).split(sep).join('/')
    const result = scanFile(file)
    entries.push(...result.entries)
    if (result.callCount > 0) callCounts.set(rel, result.callCount)
  }

  return { fileCount: files.length, entries, callCounts }
}

// ─── contract 叶子 ──────────────────────────────────────────────────────────────

interface IContractLeaf {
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

function contractLeaves(): IContractLeaf[] {
  const leaves: IContractLeaf[] = []
  for (const object of CONTRACT_OBJECTS) collectLeaves(object.value, object.name, leaves)
  return leaves
}

// ─── 对账判定（纯函数，供篡改自测复用）──────────────────────────────────────────

// 段字符集覆盖 `app:health:memory-heap` 这类带连字符的值；不允许空格 / 大写前缀外的形态
const PERMISSION_PATTERN = /^(?:system|app|me):[\w-]+(?::[\w-]+)*$/

function isExcludedFile(file: string): boolean {
  return EXCLUDED_FILE_SUFFIXES.some((suffix) => file.endsWith(suffix))
}

interface IParityInput {
  entries: readonly IPermissionEntry[]
  contractValues: readonly string[]
}

/** a) 装饰器实参 → contract 覆盖（排除前缀只允许出现在 demo / error） */
function collectCoverageProblems(input: IParityInput): string[] {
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
function collectReverseProblems(input: IParityInput): string[] {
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
function collectContractStructureProblems(contractValues: readonly string[]): string[] {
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

function collectAllProblems(input: IParityInput): string[] {
  return [
    ...collectCoverageProblems(input),
    ...collectReverseProblems(input),
    ...collectContractStructureProblems(input.contractValues),
  ]
}

// ─── 用例 ────────────────────────────────────────────────────────────────────────

describe('权限码 parity 守卫（controller 权限点 ↔ contract 权限码，纯 fs + 正则）', () => {
  const scan = scanAll()
  const leaves = contractLeaves()
  const contractValues = leaves.map((leaf) => leaf.value)

  it('基础面非空（扫描面为空 / 解析全漏时本守卫必须报警，而不是静默通过）', () => {
    expect(scan.fileCount, '扫描到的源码文件数').toBeGreaterThan(0)
    expect(scan.entries.length, '扫描到的权限装饰器实参数').toBeGreaterThan(100)
    expect(contractValues.length, 'contract 权限码数').toBeGreaterThan(100)
    // 至少覆盖到 HasPermission 与 SetMetadata 两种形态（key.controller 只有后者）
    expect(scan.entries.filter((entry) => entry.form === 'has-permission').length).toBeGreaterThan(
      0,
    )
    expect(scan.entries.some((entry) => entry.form === 'set-metadata')).toBe(true)
  })

  it('a) 每个装饰器实参都被 contract 覆盖（demo / error 演练端点按计划排除）', () => {
    expect(collectCoverageProblems({ entries: scan.entries, contractValues })).toEqual([])
  })

  it('b) 反孤儿：每个 contract 权限码都有真实执行点锚定', () => {
    expect(collectReverseProblems({ entries: scan.entries, contractValues })).toEqual([])
  })

  it('c) contract 权限码全局唯一、形态合法、不含排除前缀', () => {
    expect(collectContractStructureProblems(contractValues)).toEqual([])
  })

  it('扫描完整性：出现的每个装饰器标记都被解析（不允许有标记却没产出调用点）', () => {
    // 逐文件复核标记数（HasPermission + 权限 SetMetadata）与 parser 产出的调用点数，
    // 防止 parser 因异常形态「读到一半停下」而静默少算（数组实参算 1 个调用点）。
    for (const file of listScanFiles()) {
      const rel = relative(process.cwd(), file).split(sep).join('/')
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
      expect(actual, `${rel} 的装饰器调用点数（标记 ${expected} 个）`).toBe(expected)
    }
  })

  it('排除前缀只出现在 demo / error controller（不许把真权限藏进排除名单）', () => {
    const excludedEntries = scan.entries.filter((entry) =>
      EXCLUDED_PREFIXES.some((prefix) => entry.value.startsWith(prefix)),
    )
    expect(excludedEntries.length, 'demo / error 的权限实参数').toBeGreaterThan(0)
    expect(excludedEntries.every((entry) => isExcludedFile(entry.file))).toBe(true)
  })

  it('对账自测：孤儿实参 / 死亡契约值 / 重复值都必须报红（证明对账不是空转）', () => {
    const injected: IPermissionEntry = {
      file: 'libs/app-domain/src/demo/demo.controller.ts',
      line: 1,
      raw: 'Permissions.CREATE',
      value: 'app:injected:orphan',
      form: 'has-permission',
    }
    const problems = collectAllProblems({
      entries: [...scan.entries, injected],
      contractValues: [...contractValues, contractValues[0]!, 'app:injected:dead'],
    })

    expect(
      problems.some((problem) => problem.includes('app:injected:orphan')),
      `注入的孤儿实参必须报红，实际：${problems.join(' | ')}`,
    ).toBe(true)
    expect(
      problems.some((problem) => problem.includes('app:injected:dead')),
      `注入的死亡契约值必须报红，实际：${problems.join(' | ')}`,
    ).toBe(true)
    expect(
      problems.some((problem) => problem.includes('重复')),
      `注入的重复契约值必须报红，实际：${problems.join(' | ')}`,
    ).toBe(true)
  })

  it('对账自测：真权限伪装成排除前缀（出现在非 demo 文件）必须报红', () => {
    const injected: IPermissionEntry = {
      file: 'apps/api/src/modules/system/role/role.controller.ts',
      line: 1,
      raw: "'app:demo:create'",
      value: 'app:demo:create',
      form: 'has-permission',
    }
    const problems = collectCoverageProblems({ entries: [injected], contractValues })
    expect(problems.some((problem) => problem.includes('排除前缀'))).toBe(true)
  })
})

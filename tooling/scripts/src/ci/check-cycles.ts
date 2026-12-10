/**
 * 前端循环依赖门禁：`apps/admin/src` + `packages/platform-web/{client,http}/src`。
 *
 * ## 为什么不用 madge
 *
 * 后端的 `madge:check` 只看 `apps/server` 的 apps + libs，前端这一面此前**没有任何闸**。
 * 直接把 madge 指过来是不行的（P4 审计实测过）：
 *
 * - 它按 tsconfig 的 `baseUrl` 解析 paths，而本仓的 `apps/admin/tsconfig.json` **没有 baseUrl**
 *   （TS7 判 TS5102 硬错误，见该文件的注释）⇒ `@/*` / `~/*` 全部解析失败，图会静默变空；
 * - 它不认 `.vue` 的 `<script>` 块，而 admin 的绝大多数节点是 SFC；
 * - 它也不展开 `import.meta.glob`，而 admin 的视图注册（`@/views/**\/*.vue`）正是靠它。
 *
 * 所以这里直接用 TypeScript 的解析器建图：认 `@/*` / `~/*`、认 SFC 的 script 块、认
 * `import.meta.glob` 的 eager 形态。
 *
 * ## 判据：只有「运行时环」判红
 *
 * 图的边分三类：
 *
 * - **value**：静态 `import` / `export … from` / eager `import.meta.glob` —— 运行时真的会把两个
 *   模块连起来，**构成环就是隐患**（初始化顺序、HMR、tree-shaking 都可能出问题）；
 * - **type-only**：`import type` / `export type` —— 编译后**整条边消失**，运行时不可能成环；
 * - **lazy**：动态 `import()` / 非 eager 的 `import.meta.glob` —— 执行到调用点才加载，不算首屏
 *   依赖，也不构成模块初始化环。
 *
 * 后两类**不参与判定**，但会打进输出（「哪一面对应什么数字」要让人看得见）。这是本仓
 * 一贯的取舍：宁可漏报，不可误报 —— 一个开始误报的门禁等于没有门禁。
 *
 * ## glob 展开的边：只标来源，不另立判据
 *
 * `import.meta.glob` 展开出来的边带 `viaGlob` 标记。eager glob 在运行时就是模块顶部的静态
 * import（Vite 把目录扫描编译成 `import`），所以它的 value 边**和手写 import 一样参与** SCC
 * 与互引判定；非 eager glob 返回加载器，与动态 `import()` 同归 lazy。glob 数组里的否定模式
 * （`'!./index.vue'`）按 Vite 语义做减法 —— 源码用排除模式收窄的边，这里也不该凭空多出来。
 *
 * 2026-11-29 前的口径是「glob 边进输出、不判红」，理由是目录扫描会让边随目录内容变化。那让
 * 两处真环长期躲在判定之外：`views/system/menu/utils.ts` 用 eager glob 扫全部视图（菜单配置页
 * → 全部视图 → 该模块），以及 `views/demo/*` 里 `glob('./*.vue')` 把包装页自己也算进去的 5 个
 * 自环。两处源码改成懒加载 / 排除自身之后，glob 边才纳入判定 —— **顺序反了会让门禁第一天就红**。
 *
 * ## 基线：已知架构债，禁止新增
 *
 * 当前仓库里有 **1 个运行时 SCC**（强连通分量）与 **1 对互引**。曾经有 2 个 SCC / 6 对互引
 * （含一个 60 节点、146 边的巨环：utils/axios ↔ interceptors ↔ api ↔ store），2026-11-29
 * 的懒解析重构已把它们消解到只剩下面这一对——新增任何环都直接红。
 *
 * 规则：
 *
 * - **新增任何 SCC 或互引对 → 红**；
 * - 数量**减少**（有人把环消掉了）→ 绿，但提示更新本文件的基线常量 —— 不提示的话基线会
 *   永远停在旧数上，以后就再也拦不住同类新增。
 *
 * ## 扫描面为什么是这三处
 *
 * `apps/admin/src` 是唯一的前端应用；`platform-web/client` 与 `platform-any/http` 是它直接
 * 消费的两个 workspace 包（源码直消费）。其它 `platform-any/*` 不在面内：分层由 turbo boundaries
 * 管（platform-any 不能反向 import platform-web），且实测残余的互引对全部落在 admin 内。
 * `http` 2026-12-10 搬到 platform-any 后（ADR 0041）**仍在扫描面内** —— 判据是「admin 源码
 * 直消费」，不是目录组。
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

/** 扫描面（仓库相对路径）。三处都是「源码直消费」的 ESM 源码树。 */
export const SCAN_ROOTS = [
  'apps/admin/src',
  'packages/platform-web/client/src',
  'packages/platform-any/http/src',
] as const

const ADMIN_DIR = 'apps/admin'

/** `@walnut/<pkg>` → 包内 `src` 目录。只收扫描面里的两个包，其余 `@walnut/*` 一律当外部依赖。 */
const WORKSPACE_SOURCES: Readonly<Record<string, string>> = {
  '@walnut/client': 'packages/platform-web/client/src',
  '@walnut/http': 'packages/platform-any/http/src',
}

/** 参与建图的源码扩展名 */
const SOURCE_EXTS = new Set(['.ts', '.tsx', '.mts', '.cts', '.vue', '.js'])

/** 这些目录不是「应用源码」：测试夹具、产物、依赖 */
const SKIP_DIRS = new Set(['node_modules', 'dist', '__tests__', '__snapshots__'])

/**
 * 已知架构债：运行时 SCC 的**数量**基线。
 *
 * 2026-11-29 把 eager glob 的 value 边纳入判定后按实测重钉：纳入前先修掉了源码侧的两处真环
 * （menu 工具模块的 eager glob、demo 包装页的 5 个自环），所以纳入 glob 边**不新增** SCC，
 * 基线维持 1。以后新增一个运行时 SCC 就红 —— 无论它有几个节点。数量减少时提示更新这里。
 */
export const BASELINE_RUNTIME_SCCS = 1

/**
 * 已知架构债：**互引对**清单（两个文件互相 value import，`a|b` 且 a < b）。
 *
 * 这 1 对是**真实的双向领域耦合**（getProfile 要初始化锁状态、解锁后 logicAfterUnlock
 * 要刷新 profile），两处调用都在函数/action 体内、ESM 下运行时良性，且解开的唯一办法是
 * 给登录/刷新热路径塞动态 import——判定不值得。**禁止新增**；消掉它就删掉这一条
 * （门禁会提示你更新）。
 */
export const BASELINE_MUTUAL_PAIRS: readonly string[] = [
  'apps/admin/src/store/modules/app/app-lock.ts|apps/admin/src/store/modules/user/user-profile.ts',
]

/** 边的类别（见文件头的判据） */
export type EdgeKind = 'value' | 'type-only' | 'lazy'

export interface ResolvedEdge {
  to: string
  kind: EdgeKind
  /** 边由 `import.meta.glob` 展开而来（只标来源；eager 的 value 边照常参与判定，见文件头） */
  viaGlob: boolean
}

export interface FileScan {
  /** 仓库相对路径（正斜杠） */
  file: string
  edges: ResolvedEdge[]
  /** 看起来是本地模块、却解析不到的说明符（用于提示漏边，不判红） */
  unresolved: string[]
}

export interface RuntimeScc {
  /** 分量内的文件（已排序） */
  nodes: string[]
  /** 一条最短环（首尾相同，便于人读） */
  cycle: string[]
}

export interface HarmlessScc {
  /** 这条环靠哪类「不判红」的边参与才成立（只剩 lazy / type-only；eager glob 的 value 边已参与判定） */
  kind: 'lazy' | 'type-only'
  cycle: string[]
}

export interface CycleAnalysis {
  files: number
  counts: {
    value: number
    typeOnly: number
    lazy: number
    /** 全部 glob 展开边（含 lazy 形态；value 形态见 globValue） */
    glob: number
    /** eager glob 展开的 value 边（已计入运行时判定） */
    globValue: number
    unresolved: number
  }
  runtimeSccs: RuntimeScc[]
  /** 运行时互引对（`a|b`，a < b，已排序） */
  mutualPairs: string[]
  /** 只在含 type-only / lazy 边时成立的环（仅可见性，不判红） */
  harmless: {
    sccCount: number
    lazyOnly: number
    typeOnlyOnly: number
    samples: HarmlessScc[]
  }
}

/**
 * 文件系统的窄接口（测试注入用）：只认识「仓库相对路径」。
 *
 * 做成接口而不是直接调 `node:fs`，是为了让用例能在内存里造一个小图 —— 既快，也不用把
 * fixture 写进跟踪面。
 */
export interface SourceFs {
  isFile: (rel: string) => boolean
  readFile: (rel: string) => string
  /** 递归列出 `rootRel` 下的源码文件（仓库相对路径、正斜杠、已排序） */
  listFiles: (rootRel: string) => string[]
}

function norm(p: string): string {
  return p.split('\\').join('/')
}

function abs(rel: string): string {
  return path.join(REPO_ROOT, rel)
}

/** 真实文件系统（门禁运行时的实现） */
export const realFs: SourceFs = {
  isFile(rel) {
    try {
      return statSync(abs(rel)).isFile()
    } catch {
      return false
    }
  },
  readFile(rel) {
    return readFileSync(abs(rel), 'utf8')
  },
  listFiles(rootRel) {
    const out: string[] = []
    const visit = (dirRel: string): void => {
      let entries: string[]
      try {
        entries = readdirSync(abs(dirRel))
      } catch {
        return
      }
      for (const name of entries) {
        const childRel = `${dirRel}/${name}`
        let isDir = false
        try {
          isDir = statSync(abs(childRel)).isDirectory()
        } catch {
          continue
        }
        if (isDir) {
          if (!SKIP_DIRS.has(name)) visit(childRel)
        } else if (SOURCE_EXTS.has(path.extname(name)) && !name.endsWith('.d.ts')) {
          out.push(norm(childRel))
        }
      }
    }
    visit(rootRel)
    return out.sort()
  },
}

/** 扫描面里的全部文件（去重、排序） */
export function listSourceFiles(fs: SourceFs = realFs): string[] {
  const files = new Set<string>()
  for (const root of SCAN_ROOTS) for (const file of fs.listFiles(root)) files.add(file)
  return [...files].sort()
}

function underScanRoot(file: string): boolean {
  return SCAN_ROOTS.some((root) => file === root || file.startsWith(`${root}/`))
}

/** 资源 / 虚拟模块：解析不到时属于**外部**，不是「漏边」 */
const ASSET_RE =
  /\.(css|scss|sass|less|styl|png|jpe?g|svg|gif|webp|ico|mp3|mp4|wasm|json|txt|md|woff2?|ttf|eot|raw)$/i

function tryFile(base: string, fs: SourceFs): string | null {
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.vue`,
    `${base}.js`,
    `${base}.mts`,
    `${base}.cts`,
    `${base}.d.ts`,
  ]
  for (const candidate of candidates) if (fs.isFile(candidate)) return norm(candidate)
  for (const index of ['index.ts', 'index.tsx', 'index.vue', 'index.js']) {
    const candidate = `${base}/${index}`
    if (fs.isFile(candidate)) return norm(candidate)
  }
  return null
}

/**
 * 解析一条 import 说明符。
 *
 * 返回 `'external'`（第三方依赖 / 资源 / 虚拟模块）、`'unresolved'`（看着像本地模块却找不到）
 * 或仓库相对文件路径。`.d.ts` 按 external 处理：声明文件不产生运行时边。
 */
export function resolveSpecifier(
  fromFile: string,
  rawSpec: string,
  fs: SourceFs = realFs,
): string | 'external' | 'unresolved' {
  const spec = rawSpec.replace(/[?#].*$/, '')
  if (spec === '') return 'external'

  let base: string | null = null
  if (spec.startsWith('.')) {
    base = norm(path.posix.join(path.posix.dirname(fromFile), spec))
  } else if (spec.startsWith('/')) {
    // 绝对路径 import 在本仓只出现在 admin 的 SFC / public 资源里
    base = norm(path.posix.join(ADMIN_DIR, spec))
  } else if (spec.startsWith('@/')) {
    if (!fromFile.startsWith(`${ADMIN_DIR}/src/`)) return 'external'
    base = `${ADMIN_DIR}/src/${spec.slice(2)}`
  } else if (spec.startsWith('~/')) {
    if (!fromFile.startsWith(`${ADMIN_DIR}/`)) return 'external'
    base = `${ADMIN_DIR}/types/${spec.slice(2)}`
  } else {
    for (const [prefix, dir] of Object.entries(WORKSPACE_SOURCES)) {
      if (spec !== prefix && !spec.startsWith(`${prefix}/`)) continue
      const sub = spec === prefix ? '' : spec.slice(prefix.length + 1)
      base = sub === '' ? `${dir}/index` : `${dir}/${sub}`
      break
    }
  }

  // 第三方依赖 / node: / virtual: —— 不在这张图里
  if (base === null) return 'external'
  if (ASSET_RE.test(spec)) return 'external'

  const hit = tryFile(base, fs)
  if (hit === null) return 'unresolved'
  // 声明文件编译后不存在，不可能参与运行时依赖图
  if (hit.endsWith('.d.ts')) return 'external'
  if (!underScanRoot(hit)) return 'external'
  return hit
}

interface RawImport {
  spec: string
  kind: EdgeKind
  /** glob 展开后的真实文件（跳过 resolveSpecifier） */
  resolved?: string
  /** 由 `import.meta.glob` 展开而来 */
  viaGlob?: boolean
}

/** `import` 子句是不是纯类型导入 */
function isTypeOnlyImport(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause
  // `import './side-effect'`：副作用导入，运行时一定有这条边
  if (clause === undefined) return false
  if (clause.isTypeOnly) return true
  if (clause.name !== undefined) return false
  const bindings = clause.namedBindings
  if (bindings === undefined) return false
  if (ts.isNamespaceImport(bindings)) return false
  return bindings.elements.length > 0 && bindings.elements.every((e) => e.isTypeOnly)
}

/** `export … from` 是不是纯类型导出 */
function isTypeOnlyExport(node: ts.ExportDeclaration): boolean {
  if (node.isTypeOnly) return true
  const clause = node.exportClause
  if (clause === undefined || !ts.isNamedExports(clause)) return false
  return clause.elements.length > 0 && clause.elements.every((e) => e.isTypeOnly)
}

/** glob 模式 → 正则（只支持本仓实际用到的 `*` / `**` / `?`） */
export function globToRegExp(pattern: string): RegExp {
  let re = ''
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!
    if (char === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          re += '(?:.*/)?'
          i += 2
        } else {
          re += '.*'
          i += 1
        }
      } else {
        re += '[^/]*'
      }
    } else if (char === '?') {
      re += '[^/]'
    } else {
      re += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`^${re}$`)
}

/**
 * 把一个 glob 模式展开成扫描面内的真实文件（仓库相对路径）。
 *
 * 否定模式（`!` 前缀）也会照常展开 —— 调用方（`globImports`）负责从正模式的结果里减掉。
 */
export function expandGlob(fromFile: string, rawPattern: string, fs: SourceFs = realFs): string[] {
  const pattern = rawPattern.replace(/[?#].*$/, '').replace(/^!/, '')
  if (pattern === '') return []

  let base: string
  if (pattern.startsWith('@/')) base = `${ADMIN_DIR}/src/${pattern.slice(2)}`
  else if (pattern.startsWith('/')) base = norm(path.posix.join(ADMIN_DIR, pattern))
  else if (pattern.startsWith('.'))
    base = norm(path.posix.join(path.posix.dirname(fromFile), pattern))
  else return []

  if (!/[*?]/.test(base)) {
    const hit = tryFile(base, fs)
    return hit === null || hit.endsWith('.d.ts') ? [] : [hit]
  }

  const wildcardAt = base.search(/[*?]/)
  const staticPrefix = base.slice(0, wildcardAt)
  const baseDir = staticPrefix.slice(0, staticPrefix.lastIndexOf('/'))
  if (baseDir === '') return []
  const re = globToRegExp(base)
  return fs.listFiles(baseDir).filter((file) => re.test(file))
}

/** 提取一个 script 块（或独立 TS/JS 文件）里的 import，含 glob 展开 */
function importsOfScript(
  fromFile: string,
  code: string,
  scriptKind: ts.ScriptKind,
  fs: SourceFs,
): RawImport[] {
  const source = ts.createSourceFile(
    fromFile.endsWith('.vue') ? `${fromFile}?script` : fromFile,
    code,
    ts.ScriptTarget.Latest,
    false,
    scriptKind,
  )
  const imports: RawImport[] = []

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      imports.push({
        spec: node.moduleSpecifier.text,
        kind: isTypeOnlyImport(node) ? 'type-only' : 'value',
      })
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push({
        spec: node.moduleSpecifier.text,
        kind: isTypeOnlyExport(node) ? 'type-only' : 'value',
      })
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression !== undefined &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      imports.push({ spec: node.moduleReference.expression.text, kind: 'value' })
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression
      if (callee.kind === ts.SyntaxKind.ImportKeyword) {
        const arg = node.arguments[0]
        if (arg !== undefined && ts.isStringLiteral(arg)) {
          imports.push({ spec: arg.text, kind: 'lazy' })
        }
      } else if (ts.isIdentifier(callee) && callee.text === 'require') {
        const arg = node.arguments[0]
        if (arg !== undefined && ts.isStringLiteral(arg)) {
          imports.push({ spec: arg.text, kind: 'lazy' })
        }
      } else if (
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === 'glob' &&
        ts.isMetaProperty(callee.expression) &&
        callee.expression.keywordToken === ts.SyntaxKind.ImportKeyword
      ) {
        imports.push(...globImports(fromFile, node, fs))
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return imports
}

/** `import.meta.glob(...)` → 展开后的边（eager = value，其余 = lazy） */
function globImports(fromFile: string, call: ts.CallExpression, fs: SourceFs): RawImport[] {
  const first = call.arguments[0]
  const patterns: string[] = []
  if (first !== undefined && ts.isStringLiteral(first)) patterns.push(first.text)
  else if (first !== undefined && ts.isArrayLiteralExpression(first)) {
    for (const element of first.elements) {
      if (ts.isStringLiteral(element)) patterns.push(element.text)
    }
  }

  let eager = false
  const options = call.arguments[1]
  if (options !== undefined && ts.isObjectLiteralExpression(options)) {
    for (const prop of options.properties) {
      if (
        ts.isPropertyAssignment(prop) &&
        ts.isIdentifier(prop.name) &&
        prop.name.text === 'eager' &&
        prop.initializer.kind === ts.SyntaxKind.TrueKeyword
      ) {
        eager = true
      }
    }
  }

  const imports: RawImport[] = []

  // 否定模式（Vite 数组形式的 `'!./index.vue'`）先展开成排除集合，再从正模式结果里减掉
  const excluded = new Set<string>()
  for (const pattern of patterns) {
    if (!pattern.startsWith('!')) continue
    for (const file of expandGlob(fromFile, pattern, fs)) excluded.add(file)
  }

  for (const pattern of patterns) {
    if (pattern.startsWith('!')) continue
    for (const file of expandGlob(fromFile, pattern, fs)) {
      if (excluded.has(file)) continue
      // 展开结果可能落在扫描面外（`~/…`、`../`）：那不是这张图的节点，别把边记进来
      if (!underScanRoot(file)) continue
      imports.push({ spec: file, kind: eager ? 'value' : 'lazy', resolved: file, viaGlob: true })
    }
  }
  return imports
}

const SCRIPT_TAG_RE = /<script\b([^>]*)>/gi
const SCRIPT_BODY_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi

/** 提取 .vue 的 `<script>` 块（含 `<script src>`）；模板里的 import 不是模块边 */
function importsOfVue(file: string, text: string, fs: SourceFs): RawImport[] {
  const imports: RawImport[] = []

  // 先处理 `<script src="…">`：它没有内联 body，但同样是一条静态依赖
  for (const match of text.matchAll(SCRIPT_TAG_RE)) {
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(match[1] ?? '')
    if (src !== null) imports.push({ spec: src[1]!, kind: 'value' })
  }

  for (const match of text.matchAll(SCRIPT_BODY_RE)) {
    const attrs = match[1] ?? ''
    // `<script src>` 已经在上面处理；这里跳过，避免同一个文件被解析两次
    if (/\bsrc\s*=/.test(attrs)) continue
    const lang = /lang\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]?.toLowerCase()
    const scriptKind = lang === 'tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    imports.push(...importsOfScript(file, match[2] ?? '', scriptKind, fs))
  }
  return imports
}

/** 扫一个文件：产出「解析后的边」与「解析不了的本地说明符」 */
export function scanFile(file: string, text: string, fs: SourceFs = realFs): FileScan {
  const ext = path.extname(file)
  const raw =
    ext === '.vue'
      ? importsOfVue(file, text, fs)
      : importsOfScript(
          file,
          text,
          ext === '.tsx' ? ts.ScriptKind.TSX : ext === '.js' ? ts.ScriptKind.JS : ts.ScriptKind.TS,
          fs,
        )

  const edges = new Map<string, { kind: EdgeKind; viaGlob: boolean }>()
  const unresolved: string[] = []
  const rank: Record<EdgeKind, number> = { 'type-only': 0, lazy: 1, value: 2 }

  for (const item of raw) {
    const target = item.resolved ?? resolveSpecifier(file, item.spec, fs)
    if (target === 'external') continue
    if (target === 'unresolved') {
      unresolved.push(item.spec)
      continue
    }
    const viaGlob = item.viaGlob === true
    const previous = edges.get(target)
    if (previous === undefined) {
      edges.set(target, { kind: item.kind, viaGlob })
      continue
    }
    // 同一对文件的多条边：value 压过 lazy 压过 type-only；手写边压过 glob 边
    if (rank[item.kind] > rank[previous.kind]) {
      edges.set(target, { kind: item.kind, viaGlob })
    } else if (rank[item.kind] === rank[previous.kind] && !viaGlob) {
      edges.set(target, { kind: item.kind, viaGlob: false })
    }
  }

  return {
    file,
    edges: [...edges.entries()]
      .map(([to, edge]) => ({ to, kind: edge.kind, viaGlob: edge.viaGlob }))
      .sort((a, b) => a.to.localeCompare(b.to)),
    unresolved,
  }
}

/** Tarjan 强连通分量（迭代式，避免大图把调用栈打穿） */
function stronglyConnected(
  nodes: readonly string[],
  adj: ReadonlyMap<string, string[]>,
): string[][] {
  let index = 0
  const indices = new Map<string, number>()
  const lowlink = new Map<string, number>()
  const onStack = new Set<string>()
  const stack: string[] = []
  const components: string[][] = []

  for (const start of nodes) {
    if (indices.has(start)) continue

    // 显式栈：每个帧记「当前节点」与「下一条要看的邻边下标」
    const frames: { node: string; next: number }[] = [{ node: start, next: 0 }]
    indices.set(start, index)
    lowlink.set(start, index)
    index += 1
    stack.push(start)
    onStack.add(start)

    while (frames.length > 0) {
      const frame = frames[frames.length - 1]!
      const neighbors = adj.get(frame.node) ?? []

      if (frame.next < neighbors.length) {
        const next = neighbors[frame.next]!
        frame.next += 1
        if (!indices.has(next)) {
          indices.set(next, index)
          lowlink.set(next, index)
          index += 1
          stack.push(next)
          onStack.add(next)
          frames.push({ node: next, next: 0 })
        } else if (onStack.has(next)) {
          lowlink.set(frame.node, Math.min(lowlink.get(frame.node)!, indices.get(next)!))
        }
        continue
      }

      frames.pop()
      if (frames.length > 0) {
        const parent = frames[frames.length - 1]!.node
        lowlink.set(parent, Math.min(lowlink.get(parent)!, lowlink.get(frame.node)!))
      }
      if (lowlink.get(frame.node) === indices.get(frame.node)) {
        const component: string[] = []
        let popped: string
        do {
          popped = stack.pop()!
          onStack.delete(popped)
          component.push(popped)
        } while (popped !== frame.node)
        components.push(component.sort())
      }
    }
  }
  return components
}

/** 运行时图：全部 value 静态边 —— 含 eager glob 展开的边（lazy / type-only 不参与） */
function runtimeAdjacency(scans: readonly FileScan[]): Map<string, string[]> {
  const adj = new Map<string, string[]>()
  for (const scan of scans) {
    adj.set(
      scan.file,
      scan.edges.filter((edge) => edge.kind === 'value').map((edge) => edge.to),
    )
  }
  return adj
}

/** 全量图：三类边都算（只用于「看得见」的那一面） */
function allAdjacency(scans: readonly FileScan[]): Map<string, string[]> {
  const adj = new Map<string, string[]>()
  for (const scan of scans)
    adj.set(
      scan.file,
      scan.edges.map((edge) => edge.to),
    )
  return adj
}

/** 一个分量里的最短环（BFS；分量小，代价可以忽略） */
function shortestCycle(component: readonly string[], adj: ReadonlyMap<string, string[]>): string[] {
  const inside = new Set(component)
  let best: string[] | null = null

  for (const start of component) {
    const parent = new Map<string, string | null>()
    const queue: string[] = []
    for (const neighbor of adj.get(start) ?? []) {
      if (neighbor === start) return [start, start]
      if (inside.has(neighbor) && !parent.has(neighbor)) {
        parent.set(neighbor, start)
        queue.push(neighbor)
      }
    }

    let tail: string | null = null
    while (queue.length > 0 && tail === null) {
      const current = queue.shift()!
      for (const neighbor of adj.get(current) ?? []) {
        if (neighbor === start) {
          tail = current
          break
        }
        if (inside.has(neighbor) && !parent.has(neighbor)) {
          parent.set(neighbor, current)
          queue.push(neighbor)
        }
      }
    }

    if (tail === null) continue
    const cycle: string[] = [tail]
    let cursor = parent.get(tail) ?? null
    while (cursor !== null && cursor !== start) {
      cycle.push(cursor)
      cursor = parent.get(cursor) ?? null
    }
    cycle.push(start)
    cycle.reverse()
    cycle.push(start)
    if (best === null || cycle.length < best.length) best = cycle
  }

  return best ?? [component[0]!, component[0]!]
}

/** 运行时互引对（`a|b`，a < b） */
export function mutualPairsOf(scans: readonly FileScan[]): string[] {
  const edges = new Set<string>()
  for (const scan of scans) {
    for (const edge of scan.edges) {
      if (edge.kind === 'value') edges.add(`${scan.file}\u0000${edge.to}`)
    }
  }
  const pairs: string[] = []
  for (const key of edges) {
    const [from, to] = key.split('\u0000') as [string, string]
    if (from < to && edges.has(`${to}\u0000${from}`)) pairs.push(`${from}|${to}`)
  }
  return pairs.sort()
}

/** 分析一张已扫好的图（纯函数；用例直接喂小图） */
export function analyzeScans(scans: readonly FileScan[]): CycleAnalysis {
  const scansByFile = new Map(scans.map((scan) => [scan.file, scan]))
  const runtimeAdj = runtimeAdjacency(scans)
  const allAdj = allAdjacency(scans)
  const nodes = [...scansByFile.keys()].sort()

  const runtimeComponents = stronglyConnected(nodes, runtimeAdj).filter(
    (component) =>
      component.length > 1 || (runtimeAdj.get(component[0]!) ?? []).includes(component[0]!),
  )
  const runtimeSccs = runtimeComponents
    .map((component) => ({
      nodes: component,
      cycle: shortestCycle(component, runtimeAdj),
    }))
    .sort((a, b) => b.nodes.length - a.nodes.length || a.nodes[0]!.localeCompare(b.nodes[0]!))

  // 「只在含 type-only / lazy 边时成立」的分量：运行时图里没有环，但全量图里有。
  // eager glob 的 value 边已进入运行时图，所以这里只剩 lazy / type-only 两档。
  const runtimeKeys = new Set(runtimeComponents.map((component) => component.join('\u0000')))
  const harmlessComponents = stronglyConnected(nodes, allAdj)
    .filter((component) => {
      if (component.length === 1 && !(allAdj.get(component[0]!) ?? []).includes(component[0]!)) {
        return false
      }
      return !runtimeKeys.has(component.join('\u0000'))
    })
    .map((component) => {
      const inside = new Set(component)
      let hasLazy = false
      for (const file of component) {
        for (const edge of scansByFile.get(file)?.edges ?? []) {
          if (!inside.has(edge.to)) continue
          if (edge.kind === 'lazy') hasLazy = true
        }
      }
      return { component, hasLazy }
    })
    .sort(
      (a, b) =>
        a.component.length - b.component.length || a.component[0]!.localeCompare(b.component[0]!),
    )

  const harmlessSamples: HarmlessScc[] = harmlessComponents.slice(0, 8).map((item) => ({
    kind: item.hasLazy ? 'lazy' : 'type-only',
    cycle: shortestCycle(item.component, allAdj),
  }))

  let value = 0
  let typeOnly = 0
  let lazy = 0
  let glob = 0
  let globValue = 0
  let unresolved = 0
  for (const scan of scans) {
    for (const edge of scan.edges) {
      if (edge.kind === 'value') value += 1
      else if (edge.kind === 'type-only') typeOnly += 1
      else lazy += 1
      if (edge.viaGlob) {
        glob += 1
        if (edge.kind === 'value') globValue += 1
      }
    }
    unresolved += scan.unresolved.length
  }

  return {
    files: nodes.length,
    counts: { value, typeOnly, lazy, glob, globValue, unresolved },
    runtimeSccs,
    mutualPairs: mutualPairsOf(scans),
    harmless: {
      sccCount: harmlessComponents.length,
      lazyOnly: harmlessComponents.filter((item) => item.hasLazy).length,
      typeOnlyOnly: harmlessComponents.filter((item) => !item.hasLazy).length,
      samples: harmlessSamples,
    },
  }
}

export interface BaselineComparison {
  /** 新增 SCC / 新增互引对 —— 任何一条都必须红 */
  violations: string[]
  /** 数量减少 —— 绿，但提示更新基线 */
  warnings: string[]
}

/** 与基线比对（纯函数） */
export function compareWithBaseline(analysis: CycleAnalysis): BaselineComparison {
  const violations: string[] = []
  const warnings: string[] = []

  const delta = analysis.runtimeSccs.length - BASELINE_RUNTIME_SCCS
  if (delta > 0)
    violations.push(
      `运行时 SCC 从基线 ${BASELINE_RUNTIME_SCCS} 个增加到 ${analysis.runtimeSccs.length} 个（新增 ${delta} 个）`,
    )
  if (delta < 0)
    warnings.push(
      `运行时 SCC 比基线少 ${-delta} 个（${BASELINE_RUNTIME_SCCS} → ${analysis.runtimeSccs.length}）—— 已经消掉的环请同步更新 check-cycles.ts 的 BASELINE_RUNTIME_SCCS`,
    )

  const current = new Set(analysis.mutualPairs)
  const baseline = new Set(BASELINE_MUTUAL_PAIRS)
  for (const pair of analysis.mutualPairs) {
    if (!baseline.has(pair)) violations.push(`新增互引对：${pair.replace('|', ' ↔ ')}`)
  }
  for (const pair of BASELINE_MUTUAL_PAIRS) {
    if (!current.has(pair))
      warnings.push(
        `基线里的互引对已消失：${pair.replace('|', ' ↔ ')} —— 请从 check-cycles.ts 的 BASELINE_MUTUAL_PAIRS 删掉它`,
      )
  }

  return { violations, warnings }
}

/** 收集整张图（真实文件系统） */
export function analyzeProject(fs: SourceFs = realFs): CycleAnalysis {
  const files = listSourceFiles(fs)
  const scans = files.map((file) => scanFile(file, fs.readFile(file), fs))
  return analyzeScans(scans)
}

function formatScc(analysis: CycleAnalysis, scc: RuntimeScc): string {
  const index = analysis.runtimeSccs.indexOf(scc) + 1
  return `  [#${index} ${scc.nodes.length} 个文件] ${scc.cycle.join(' -> ')}`
}

export function main(): void {
  const analysis = analyzeProject()

  if (analysis.files === 0) {
    throw new PreconditionError(
      '扫描面为空（apps/admin/src 与 platform-web/{client,http} 一个源码文件都没扫到）—— 拒绝把「扫不到东西」当绿灯',
    )
  }

  const comparison = compareWithBaseline(analysis)

  out(
    `前端循环依赖：${analysis.files} 个文件；value 边 ${analysis.counts.value}（其中 eager glob 展开 ${analysis.counts.globValue}，已计入判定）、type-only 边 ${analysis.counts.typeOnly}、lazy 边 ${analysis.counts.lazy}（其中非 eager glob 展开 ${analysis.counts.glob - analysis.counts.globValue}）`,
  )
  if (analysis.counts.unresolved > 0) {
    out(
      `  ⚠ 有 ${analysis.counts.unresolved} 条本地 import 解析不到（可能漏边；先看说明符是不是新形态）`,
    )
  }

  if (comparison.violations.length > 0) {
    lineErr('violation', `检测到新增的运行时环：\n`)
    for (const item of comparison.violations) err(`  ${item}`)
    for (const scc of analysis.runtimeSccs) err(formatScc(analysis, scc))
    err('\n修法：拆掉新加的反向依赖（type-only / lazy 边不算环，见 check-cycles.ts 顶部）。')
    throw new ViolationError(`新增 ${comparison.violations.length} 处运行时循环依赖（明细见上）`)
  }

  line(
    'ok',
    `运行时 SCC ${analysis.runtimeSccs.length} 个、互引对 ${analysis.mutualPairs.length} 对 —— 等于基线（已知架构债，禁止新增）`,
  )
  for (const scc of analysis.runtimeSccs) out(formatScc(analysis, scc))
  for (const pair of analysis.mutualPairs) out(`  互引 ${pair.replace('|', ' ↔ ')}`)

  out(
    `  不计入判定：另有 ${analysis.harmless.sccCount} 个环只在含 type-only / lazy 边时成立` +
      `（lazy 参与 ${analysis.harmless.lazyOnly} 个、纯 type-only ${analysis.harmless.typeOnlyOnly} 个）`,
  )
  for (const sample of analysis.harmless.samples) {
    out(`    [${sample.kind}] ${sample.cycle.join(' -> ')}`)
  }

  for (const warning of comparison.warnings) lineErr('warning', warning)
}

/**
 * 首屏载荷预算门禁：对**已构建**的 `apps/admin/dist` 校验初始闭包与 sourcemap 残留。
 *
 * ## 为什么需要它
 *
 * 「首屏体积」在本仓是一个没有主人的数字：构建照样成功、lint / 类型 / 测试全绿，而某个 import
 * 一旦从懒加载变成静态（或者某个依赖被顺手提到首屏），用户看到的第一个字节就要多等几百 KB。
 * 2026-11 P4 审计里这条结论是「should become a gate」——因为这类回归**没有任何现有闸看得见**。
 *
 * ## 口径（与 P4 审计的复算脚本一致）
 *
 * - 初始闭包 = `dist/index.html` 里的入口 `<script type="module">` + 全部 `<link rel="modulepreload">`，
 *   再沿 chunk 的**静态** `import` / `export … from` 做 BFS。动态 `import()` 是懒加载，不计入首屏
 *   （Vite 的 `__vitePreload(() => import(...))` 同样不算）。
 * - 体积是 **gzip level 9**（`zlib.constants.Z_BEST_COMPRESSION`）逐个 chunk 复算后求和，与压缩插件
 *   的口径一致；不看磁盘上已有的 `.gz`（小 chunk 可能因为阈值没有预压缩文件）。
 * - sourcemap **必须零残留**：`vite.config` 开了 sourcemap，配置约定是 Sentry 上传后由
 *   `filesToDeleteAfterUpload` 删光。产物里还躺着 `.map` 说明删除没生效（或上传被跳过）——
 *   那会把源码（含注释与未压缩逻辑）随公开产物一起发布。
 *
 * ## 预算
 *
 * {@link INITIAL_JS_GZIP_BUDGET_BYTES} = **1,572,864 B（1.5 MiB）**。定这个数的口径：当前实测
 * 初始闭包 gzip 合计约 1.34 MB，预算在实测之上留 **约 15%~20% 余量**。超出即红 —— 先看输出里
 * 的 top 5 最大 chunk，查清楚「是谁进了首屏」，再决定是调预算还是拆依赖。**不要**为了让门禁变
 * 绿直接抬预算：那个数字是给人看的信号，不是配置项。
 *
 * ## 为什么不在 prepush 里
 *
 * prepush **一条构建命令都不跑**（见 prepush.ts 顶部）。没有 `dist` 时这道门禁只能报「前置条件
 * 未满足」，放进推送前只会制造噪声。它接在发版 workflow 的产物构建之后（`release.yml` 的
 * images job），也可以本地对着已有的 `dist` 手工跑。
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { gzipSync, constants as zlibConstants } from 'node:zlib'
import ts from 'typescript'

import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

/** 默认产物目录（`build` 的产物；`build:stage` 是 `dist-staging`，不在这里校验） */
export const DEFAULT_DIST_DIR = 'apps/admin/dist'

/**
 * 初始闭包 JS 的 gzip 总量预算（字节）。
 *
 * 当前实测约 1,341,297 B（2026-11-29，`pnpm build` 产物）⇒ 1.5 MiB 留约 17% 余量。
 * 超出时先查 top 5 chunk 是谁进了首屏；确实要放宽时**连同实测数字一起改**，别只改数字。
 */
export const INITIAL_JS_GZIP_BUDGET_BYTES = 1_572_864

/** 产物里不该存在的 sourcemap 后缀 */
const SOURCE_MAP_SUFFIX = '.map'

export interface BundleUrlSets {
  /** 入口脚本（`<script type="module" src=…>`） */
  entries: string[]
  /** 预加载模块（`<link rel="modulepreload" href=…>`） */
  preloads: string[]
}

export interface InitialChunk {
  /** 产物内相对路径（正斜杠） */
  file: string
  /** gzip level 9 后的字节数 */
  gzipBytes: number
}

export interface BundleStats {
  entries: string[]
  initial: InitialChunk[]
  totalGzipBytes: number
  budgetBytes: number
  /** 初始闭包里最大的 5 个 chunk（降序） */
  top: InitialChunk[]
  /** 产物里残留的 sourcemap（相对路径） */
  sourceMaps: string[]
}

export interface BundleFinding {
  rule: 'bundle-budget' | 'sourcemap'
  detail: string
}

export interface BundleResult {
  findings: BundleFinding[]
  stats: BundleStats
}

function norm(p: string): string {
  return p.split('\\').join('/')
}

/**
 * 从 `index.html` 里取入口与 preload 的 URL（纯函数，用例直接喂字符串）。
 *
 * 属性顺序不固定（Vite 现在把 `type` 写在 `src` 前、`rel` 写在 `href` 前，但插件可能改），
 * 所以按「标签 → 属性」两段解析，不写死整条标签的正则。
 */
export function entryUrlsOfHtml(html: string): BundleUrlSets {
  const withModuleType = new Set<string>()
  const preloads = new Set<string>()

  for (const tagMatch of html.matchAll(/<script\b[^>]*>/gi)) {
    const tag = tagMatch[0]
    if (!/\btype\s*=\s*["']module["']/i.test(tag)) continue
    const src = attrOf(tag, 'src')
    if (src !== null) withModuleType.add(src)
  }

  for (const tagMatch of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = tagMatch[0]
    const rel = attrOf(tag, 'rel')
    if (rel === null || !/\bmodulepreload\b/i.test(rel)) continue
    const href = attrOf(tag, 'href')
    if (href !== null) preloads.add(href)
  }

  return {
    entries: [...withModuleType].filter((url) => url.endsWith('.js')),
    preloads: [...preloads].filter((url) => url.endsWith('.js')),
  }
}

/** 取一个标签上的属性值（`name="value"` / `name='value'` / `name=value`） */
function attrOf(tag: string, name: string): string | null {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
  const match = re.exec(tag)
  if (match === null) return null
  return match[1] ?? match[2] ?? match[3] ?? null
}

/**
 * 一个 chunk 里的**静态**模块说明符（纯函数）。
 *
 * 只取顶层 `import` / `export … from`：动态 `import()` 是懒加载，不属首屏闭包。
 * 用 TypeScript 的解析器而不是正则 —— 压缩后的产物里字符串字面量很多，正则容易把
 * `"...import(...)... "` 这类内容误当成模块边。
 */
export function staticImportsOf(code: string, fileName = 'chunk.js'): string[] {
  const source = ts.createSourceFile(
    fileName,
    code,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.JS,
  )
  const specs: string[] = []
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      specs.push(statement.moduleSpecifier.text)
    } else if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      specs.push(statement.moduleSpecifier.text)
    }
  }
  return specs
}

/** 递归列出产物里的文件（相对路径、正斜杠、排序） */
function walkFiles(dir: string, root = dir): string[] {
  const files: string[] = []
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return files
  }
  for (const name of entries) {
    const full = path.join(dir, name)
    let isDir = false
    try {
      isDir = statSync(full).isDirectory()
    } catch {
      continue
    }
    if (isDir) files.push(...walkFiles(full, root))
    else files.push(norm(path.relative(root, full)))
  }
  return files.sort()
}

/** 把产物里的 URL 还原成绝对文件路径；越界 / 不存在返回 null */
function urlToFile(distDir: string, url: string): string | null {
  const clean = url.replace(/[?#].*$/, '')
  if (clean === '') return null
  const rel = clean.replace(/^\/+/, '')
  const abs = path.resolve(distDir, rel)
  const relativeToDist = path.relative(distDir, abs)
  if (relativeToDist.startsWith('..') || path.isAbsolute(relativeToDist)) return null
  return existsSync(abs) && statSync(abs).isFile() ? abs : null
}

/** chunk 里的相对 import 还原成绝对路径（产物内；外部 / 越界返回 null） */
function resolveChunkImport(fromFile: string, spec: string, distDir: string): string | null {
  const clean = spec.replace(/[?#].*$/, '')
  if (clean === '') return null
  if (clean.startsWith('/')) return urlToFile(distDir, clean)
  if (!clean.startsWith('.')) return null
  const abs = path.resolve(path.dirname(fromFile), clean)
  const relativeToDist = path.relative(distDir, abs)
  if (relativeToDist.startsWith('..') || path.isAbsolute(relativeToDist)) return null
  return existsSync(abs) && statSync(abs).isFile() ? abs : null
}

/**
 * 从入口出发做 BFS，得到首屏初始闭包（绝对路径集合）。
 *
 * 动态 import 不展开（见 {@link staticImportsOf}）；解析不到的相对说明符直接跳过 ——
 * 产物里的 chunk 之间要么在，要么构建就已经失败了。
 */
export function initialClosure(distDir: string, urls: BundleUrlSets): string[] {
  const seen = new Set<string>()
  const queue: string[] = []

  for (const url of [...urls.entries, ...urls.preloads]) {
    const file = urlToFile(distDir, url)
    if (file !== null && file.endsWith('.js')) queue.push(file)
  }

  while (queue.length > 0) {
    const file = queue.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    let code: string
    try {
      code = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    for (const spec of staticImportsOf(code, path.basename(file))) {
      const target = resolveChunkImport(file, spec, distDir)
      if (target !== null && target.endsWith('.js') && !seen.has(target)) queue.push(target)
    }
  }

  return [...seen]
}

function gzipBytesOf(file: string): number {
  return gzipSync(readFileSync(file), { level: zlibConstants.Z_BEST_COMPRESSION }).length
}

/**
 * 收集 findings 与统计（纯读盘；用例可传临时目录）。
 *
 * `budgetBytes` 只给用例注入小预算用；生产走 {@link INITIAL_JS_GZIP_BUDGET_BYTES}，不要从命令行
 * 或 env 开放 —— 预算不是一个可以随手调的开关（见文件头）。
 */
export function collectBundleResult(
  distDir: string,
  budgetBytes: number = INITIAL_JS_GZIP_BUDGET_BYTES,
): BundleResult {
  const indexHtml = path.join(distDir, 'index.html')
  if (!existsSync(indexHtml)) {
    throw new PreconditionError(
      `产物目录不完整：${norm(path.relative(REPO_ROOT, distDir)) || distDir} 里没有 index.html。\n` +
        '首屏预算校验的是**已构建**的产物 —— 先构建：`pnpm exec turbo run build --filter=@walnut/admin`。',
    )
  }

  const urls = entryUrlsOfHtml(readFileSync(indexHtml, 'utf8'))
  if (urls.entries.length === 0) {
    throw new PreconditionError(
      `${norm(path.relative(REPO_ROOT, distDir))}/index.html 里没有 <script type="module"> 入口 —— 这不是 Vite 的产物形态`,
    )
  }

  const files = initialClosure(distDir, urls)
  const initial = [...files]
    .filter((file) => file.endsWith('.js'))
    .map((file) => ({
      file: norm(path.relative(distDir, file)),
      gzipBytes: gzipBytesOf(file),
    }))
    .sort((a, b) => b.gzipBytes - a.gzipBytes)

  const totalGzipBytes = initial.reduce((sum, chunk) => sum + chunk.gzipBytes, 0)
  const top = initial.slice(0, 5)
  const sourceMaps = walkFiles(distDir).filter((file) => file.endsWith(SOURCE_MAP_SUFFIX))

  const findings: BundleFinding[] = []
  if (totalGzipBytes > budgetBytes) {
    const over = totalGzipBytes - budgetBytes
    const percent = ((totalGzipBytes / budgetBytes) * 100).toFixed(1)
    findings.push({
      rule: 'bundle-budget',
      detail:
        `初始闭包 JS gzip 合计 ${formatBytes(totalGzipBytes)} > 预算 ${formatBytes(budgetBytes)}` +
        `（超出 ${formatBytes(over)}，占预算 ${percent}%）。先看下面的 top 5：是谁进了首屏？`,
    })
  }
  if (sourceMaps.length > 0) {
    const shown = sourceMaps.slice(0, 10).join('、')
    findings.push({
      rule: 'sourcemap',
      detail: `产物里残留 ${sourceMaps.length} 个 .map 文件：${shown}${sourceMaps.length > 10 ? ' …' : ''}。sourcemap 应在 Sentry 上传后被 \`filesToDeleteAfterUpload\` 删光 —— 残留等于把源码随公开产物一起发布。`,
    })
  }

  return {
    findings,
    stats: { entries: urls.entries, initial, totalGzipBytes, budgetBytes, top, sourceMaps },
  }
}

function formatBytes(bytes: number): string {
  return `${bytes.toLocaleString('en-US')} B`
}

function percentOfBudget(total: number, budget: number): string {
  return `${((total / budget) * 100).toFixed(1)}%`
}

/** 打印 top 5（通过时也打：这是「预算现在花在哪」的常规读数） */
function printTop(top: readonly InitialChunk[]): void {
  out('  top 5（gz）：')
  for (const chunk of top) out(`    ${formatBytes(chunk.gzipBytes).padStart(14)}  ${chunk.file}`)
}

/** 允许显式传产物目录（本地对着别处的产物跑）；缺省 `apps/admin/dist` */
export function main(argv: string[] = []): void {
  const distDir =
    argv[0] === undefined
      ? path.join(REPO_ROOT, DEFAULT_DIST_DIR)
      : path.resolve(REPO_ROOT, argv[0])
  const { findings, stats } = collectBundleResult(distDir)

  out(
    `首屏载荷预算：入口 ${stats.entries.length} 个 + 初始闭包 ${stats.initial.length} 个 JS chunk`,
  )
  printTop(stats.top)

  if (findings.length === 0) {
    line(
      'ok',
      `初始闭包 gzip 合计 ${formatBytes(stats.totalGzipBytes)} / 预算 ${formatBytes(stats.budgetBytes)}` +
        `（${percentOfBudget(stats.totalGzipBytes, stats.budgetBytes)}，余量 ${formatBytes(stats.budgetBytes - stats.totalGzipBytes)}）；产物里 0 个 .map 残留`,
    )
    return
  }

  lineErr('violation', `首屏产物有 ${findings.length} 处问题：\n`)
  for (const finding of findings) err(`  [${finding.rule}] ${finding.detail}`)
  err('\n预算不是配置项：先查清是谁进了首屏（top 5 见上），再决定拆依赖还是复核预算口径。')
  throw new ViolationError(`首屏产物有 ${findings.length} 处问题（明细见上）`)
}

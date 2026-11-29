/**
 * 首屏载荷预算门禁：对**已构建**的 `apps/admin/dist` 校验
 * ① 入口闭包 gzip 总量、② 登录页闭包 gzip 总量、③ 重依赖黑名单、④ sourcemap 残留。
 *
 * ## 为什么需要它
 *
 * 「首屏体积」在本仓是一个没有主人的数字：构建照样成功、lint / 类型 / 测试全绿，而某个 import
 * 一旦从懒加载变成静态（或者某个依赖被顺手提到首屏），用户看到的第一个字节就要多等几百 KB。
 * 2026-11 P4 审计里这条结论是「should become a gate」——因为这类回归**没有任何现有闸看得见**。
 *
 * 2026-11 的 C13 审计又补了两条：**登录页闭包**与**重依赖黑名单**。原因是实测发现
 * 「dev server 看不出来」：`vendor` 是一个共享大 chunk，任何懒加载包只要被 `vendor` 静态引用
 * 一次（或者干脆没被分出去），整包就会跟着 `modulepreload` 进首屏 —— 登录页拿到的
 * 和入口闭包几乎一样大。黑名单把「这些包必须有自己的 chunk、且不许出现在首屏」变成契约。
 *
 * ## 口径（与 P4 / C13 审计脚本一致）
 *
 * - 入口闭包 = `dist/index.html` 里的入口 `<script type="module">` + 全部 `<link rel="modulepreload">`，
 *   再沿 chunk 的**静态** `import` / `export … from` 做 BFS。动态 `import()` 是懒加载，不计入首屏
 *   （Vite 的 `__vitePreload(() => import(...))` 同样不算）。
 * - 登录页闭包 = 入口闭包 ∪ **登录视图 chunk** 出发的静态闭包。登录 chunk 按内容标记定位
 *   （见 {@link LOGIN_CHUNK_MARKERS}）：dist 里没有路由表，只有这个办法不依赖构建期仪表。
 * - 体积是 **gzip level 9**（`zlib.constants.Z_BEST_COMPRESSION`）逐个 chunk 复算后求和，与压缩插件
 *   的口径一致；不看磁盘上已有的 `.gz`（小 chunk 可能因为阈值没有预压缩文件）。
 * - sourcemap **必须零残留**：`vite.config` 开了 sourcemap，配置约定是 Sentry 上传后由
 *   `filesToDeleteAfterUpload` 删光。产物里还躺着 `.map` 说明删除没生效（或上传被跳过）——
 *   那会把源码（含注释与未压缩逻辑）随公开产物一起发布。
 *
 * ## 重依赖黑名单的判据
 *
 * 黑名单是「包名 → 该包的专属 chunk 名」的常量表（{@link HEAVY_LAZY_PACKAGES}），与
 * `apps/admin/vite.config.ts` 的 `LAZY_VENDOR_GROUPS` 一一对应。每个包在产物里必须**有**自己的
 * `vendor-<组名>-<hash>.js`；只要这个 chunk 落在入口闭包或登录闭包里就红。
 * 「专属 chunk 不见了」也红 —— 那意味着组被删了（包已回流 `vendor`）或包已不再使用，
 * 两种情况都必须**显式**处理：要么恢复组，要么从这个表里删掉。
 *
 * **新增依赖若真需要进首屏，必须在此处显式讨论** —— 不要把它从黑名单里悄悄删掉。
 * 反过来，新依赖若只是懒加载用到，请先在 vite.config 加组、再在这里登记。
 *
 * ## 预算
 *
 * {@link INITIAL_JS_GZIP_BUDGET_BYTES} / {@link LOGIN_JS_GZIP_BUDGET_BYTES} 的取值口径写在各自的
 * 注释里：当前实测 + 约 16%~21% 余量。超出即红 —— 先看输出里的 top 5 最大 chunk 与报告模式
 * （`--report`）的明细，查清楚「是谁进了首屏」，再决定是拆依赖还是复核预算口径。
 * **不要**为了让门禁变绿直接抬预算：那个数字是给人看的信号，不是配置项。
 *
 * ## 为什么不在 prepush 里
 *
 * prepush **一条构建命令都不跑**（见 prepush.ts 顶部）。没有 `dist` 时这道门禁只能报「前置条件
 * 未满足」，放进推送前只会制造噪声。它接在发版 workflow 的产物构建之后（`release.yml` 的
 * images job），也可以本地对着已有的 `dist` 手工跑：`pnpm walnut check:bundle-budget`，
 * 明细表用 `pnpm walnut check:bundle-budget --report`。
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
 * 入口闭包 JS 的 gzip 总量预算（字节）。
 *
 * 2026-11-29 C13 修源后实测 **815,704 B**（19 个 `LAZY_VENDOR_GROUPS` 把 lazy-only 包全部搬出
 * vendor；同一份产物在修前是 1,361,676 B —— 差 546 KB 全是从 vendor 里拆出去的懒加载包）。
 * 预算取整到 **983,040 B（960 KiB）**，约 **+20.5% 余量**：余量要盖住依赖补丁版本的体积漂移，
 * 但不能大到让一个新的大件（几百 KB）白混进来。
 * 超出时先查 top 5 与 `--report`；确实要放宽时**连同实测数字一起改**，别只改数字。
 */
export const INITIAL_JS_GZIP_BUDGET_BYTES = 983_040

/**
 * 登录页闭包 JS 的 gzip 总量预算（字节）。
 *
 * 口径 = 入口闭包 ∪ 登录视图 chunk 的静态闭包。修源后实测 **900,764 B**：登录页只比入口多
 * 24 个 chunk（表单 / 二维码 / 短信 / 邮箱 / OPAQUE / 备案号外链 / untyper+parse5 那一条链，
 * 后者在修源前躺在 vendor 里，等于所有页面都替登录页付 45 KB）。
 * 预算 **1,048,576 B（1 MiB）**，约 **+16.4% 余量**（登录页的增量都是小 chunk，漂移小，
 * 余量比入口收得更紧）。
 */
export const LOGIN_JS_GZIP_BUDGET_BYTES = 1_048_576

/**
 * 登录视图 chunk 的内容标记（**全部命中**才算候选）。
 *
 * dist 里没有路由表，构建期仪表（module graph dump）又不该进这道门禁，所以用登录视图
 * 源码里必然会编进 chunk 的字面量定位：
 * - `beian.miit.gov.cn`：模板里的备案号外链；
 * - `untyper1`：打字动画标题的 DOM id。
 *
 * 两个都改掉时门禁会报「找不到登录 chunk」（退出码 2）而不是静默通过 —— 那是刻意设计：
 * 改登录页模板的人需要回来同步这张标记表。
 *
 * 另注：产物若开了 `VITE_BUILD_OBFUSCATOR`（会编码字符串字面量），标记也会失效 ——
 * 那时的症状同样是退出码 2，先确认 obfuscator 没被打开，再考虑换成不会被编码的标记。
 */
export const LOGIN_CHUNK_MARKERS = ['beian.miit.gov.cn', 'untyper1'] as const

/** 重依赖黑名单的一项：包名 ↔ 它在产物里的专属 chunk（= vite.config 的 LAZY_VENDOR_GROUPS.name） */
export interface HeavyLazyPackage {
  /** npm 包名（黑名单的稳定标识；改了这里等于改契约，见文件头） */
  readonly pkg: string
  /** 专属 chunk 的归一化名（去掉 `-<hash>.js` 的 `.js` 形态，如 `vendor-phone.js`） */
  readonly chunk: string
  /**
   * 登录页本身就需要它（登录视图静态 import 的那条链）。
   *
   * 这类包**允许**出现在登录闭包里（登录页不加载它就不工作），但仍然不许出现在入口闭包里 ——
   * 入口闭包是所有页面的公共前置，登录页专属依赖没有理由让首屏所有人都付。
   */
  readonly loginOnly?: boolean
}

/**
 * 重依赖黑名单：**只被懒加载页面用到**、绝不许出现在入口闭包里的包。
 *
 * 全部来自 2026-11-29 C13 审计（模块级静态可达判定：从入口沿静态 `importedIds` 做 BFS，
 * 这些包在入口静态集里 0 个模块）。检出即说明有人把懒加载改成了静态 import，
 * 或者把它们的组从 vite.config 删了 —— 两种都要回到「显式讨论」这一步。
 *
 * 带 `loginOnly` 的两项（untyper / parse5 / entities）是登录页自己的依赖：它们从入口闭包搬到了
 * 登录闭包（实测省下约 45 KB），登录页仍然要加载 —— 所以只检查「不在入口闭包」。
 */
export const HEAVY_LAZY_PACKAGES: readonly HeavyLazyPackage[] = [
  { pkg: 'ali-oss', chunk: 'vendor-ali-oss.js' },
  { pkg: 'echarts + zrender', chunk: 'vendor-echarts.js' },
  { pkg: 'codemirror + @codemirror/* + @lezer/*', chunk: 'vendor-codemirror.js' },
  { pkg: 'highlight.js（语言包）', chunk: 'vendor-hljs-languages.js' },
  { pkg: '@serenity-kit/opaque（含内联 WASM）', chunk: 'vendor-opaque.js' },
  { pkg: '@sentry/replay（会话回放）', chunk: 'vendor-replay.js' },
  { pkg: 'libphonenumber-js', chunk: 'vendor-phone.js' },
  { pkg: '@zxcvbn-ts/core', chunk: 'vendor-zxcvbn.js' },
  { pkg: 'markdown-it', chunk: 'vendor-markdown.js' },
  { pkg: 'entities', chunk: 'vendor-entities.js', loginOnly: true },
  { pkg: 'untyper + parse5', chunk: 'vendor-untyper.js', loginOnly: true },
  { pkg: 'mind-elixir', chunk: 'vendor-mindmap.js' },
  { pkg: 'sortablejs', chunk: 'vendor-sortable.js' },
  { pkg: 'fuse.js', chunk: 'vendor-fuse.js' },
  { pkg: '@tanstack/vue-virtual', chunk: 'vendor-virtual.js' },
  { pkg: 'html-to-image + signature_pad', chunk: 'vendor-capture.js' },
  { pkg: 'driver.js', chunk: 'vendor-driver.js' },
  { pkg: '@simplewebauthn/browser', chunk: 'vendor-webauthn.js' },
  { pkg: 'cropperjs + @cropper/*', chunk: 'vendor-cropper.js' },
  { pkg: '@tinymce/tinymce-vue', chunk: 'vendor-tinymce.js' },
  { pkg: 'vanilla-jsoneditor 及其专属依赖', chunk: 'vendor-jsoneditor.js' },
] as const

/** 产物里不该存在的 sourcemap 后缀 */
const SOURCE_MAP_SUFFIX = '.map'

/** chunk 文件名的尾部哈希形态（rolldown 的 `-[hash].js`，hash 是 8 位 base64url） */
const CHUNK_HASH_SUFFIX = /-[\w-]{8}\.js$/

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

export interface ClosureStats {
  /** 闭包内 chunk 数 */
  chunks: number
  /** 闭包内 JS 的 gzip 合计 */
  totalGzipBytes: number
  /** 闭包里最大的 5 个 chunk（降序） */
  top: InitialChunk[]
  /** 全部 chunk（降序） */
  all: InitialChunk[]
}

export interface LoginStats extends ClosureStats {
  /** 登录视图 chunk（产物内相对路径；找不到时是 null） */
  chunk: string | null
  /** 相对入口闭包新增的 chunk（降序） */
  added: InitialChunk[]
  /** 登录页预算 */
  budgetBytes: number
}

/** 黑名单包的产物身份 */
export interface PackageStatus {
  pkg: string
  chunk: string
  /** 该包是登录页专属依赖（允许在登录闭包，不许在入口闭包） */
  loginOnly: boolean
  /** 该包专属 chunk 在产物里的文件名（理论上 1 个；0 个表示组没了） */
  files: string[]
  /** 专属 chunk 的 gzip 字节数（不存在时为 0） */
  gzipBytes: number
  inInitial: boolean
  inLogin: boolean
}

export interface BundleStats {
  entries: string[]
  initial: InitialChunk[]
  totalGzipBytes: number
  budgetBytes: number
  top: InitialChunk[]
  login: LoginStats
  packages: PackageStatus[]
  /** 产物里残留的 sourcemap（相对路径） */
  sourceMaps: string[]
}

export interface BundleFinding {
  rule: 'bundle-budget' | 'login-budget' | 'heavy-package' | 'heavy-package-missing' | 'sourcemap'
  detail: string
}

export interface BundleResult {
  findings: BundleFinding[]
  stats: BundleStats
}

function norm(p: string): string {
  return p.split('\\').join('/')
}

/** 产物里的 chunk 文件名归一化：`vendor-phone-fNq16ToR.js` → `vendor-phone.js` */
export function normalizeChunkName(file: string): string {
  return path.posix.basename(norm(file)).replace(CHUNK_HASH_SUFFIX, '.js')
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
 * `"...import(...)... "` 之类的内容误当成模块边。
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

/**
 * 找登录视图 chunk（产物内相对路径）。
 *
 * 候选 = `dist/** /*.js` 里**同时**含 {@link LOGIN_CHUNK_MARKERS} 全部标记的文件。正常情况下
 * 恰好 1 个；多于 1 个时优先取归一化名是 `auth.js` 的那个（路由视图的 chunk 名来自目录名）。
 * 一个都没有 ⇒ `PreconditionError`：说明登录页模板换掉了标记字面量，需要回来同步这张表。
 */
export function findLoginChunk(distDir: string, files: readonly string[]): string {
  const candidates = files.filter((rel) => {
    if (!rel.endsWith('.js')) return false
    let code: string
    try {
      code = readFileSync(path.join(distDir, rel), 'utf8')
    } catch {
      return false
    }
    return LOGIN_CHUNK_MARKERS.every((marker) => code.includes(marker))
  })

  if (candidates.length === 0) {
    throw new PreconditionError(
      `产物里找不到登录视图 chunk：没有任何 JS 同时包含标记 ${LOGIN_CHUNK_MARKERS.map((m) => `\`${m}\``).join(' + ')}。\n` +
        '登录页模板里的备案号外链 / 打字动画 DOM id 被改掉了 —— 请同步 check-bundle-budget.ts 的 LOGIN_CHUNK_MARKERS。',
    )
  }
  if (candidates.length === 1) return candidates[0]!

  const byName = candidates.find((rel) => normalizeChunkName(rel) === 'auth.js')
  if (byName !== undefined) return byName
  throw new PreconditionError(
    `登录视图 chunk 定位不唯一：${candidates.length} 个 chunk 同时含全部标记（${candidates.join('、')}），` +
      '且没有归一化名为 `auth.js` 的那个。请收窄 LOGIN_CHUNK_MARKERS。',
  )
}

function gzipBytesOf(file: string): number {
  return gzipSync(readFileSync(file), { level: zlibConstants.Z_BEST_COMPRESSION }).length
}

function chunksOf(distDir: string, files: readonly string[]): InitialChunk[] {
  return files
    .filter((file) => file.endsWith('.js'))
    .map((file) => ({
      file: norm(path.relative(distDir, file)),
      gzipBytes: gzipBytesOf(file),
    }))
    .sort((a, b) => b.gzipBytes - a.gzipBytes)
}

function closureStats(chunks: InitialChunk[]): ClosureStats {
  return {
    chunks: chunks.length,
    totalGzipBytes: chunks.reduce((sum, chunk) => sum + chunk.gzipBytes, 0),
    top: chunks.slice(0, 5),
    all: chunks,
  }
}

export interface CollectOptions {
  /** 入口闭包预算（用例注入小预算用；生产不开放配置） */
  initialBudgetBytes?: number
  /** 登录页闭包预算（同上） */
  loginBudgetBytes?: number
  /** 重依赖黑名单（用例注入小名单用；生产走 {@link HEAVY_LAZY_PACKAGES}） */
  packages?: readonly HeavyLazyPackage[]
}

/**
 * 收集 findings 与统计（纯读盘；用例可传临时目录）。
 *
 * 预算只给用例注入；生产走两个常量，不要从命令行 / env 开放 —— 预算不是一个可以随手调的开关。
 * 登录 chunk 定位失败抛 `PreconditionError`（退出码 2）：那是「标记表过期」，不是违规。
 */
export function collectBundleResult(distDir: string, options: CollectOptions = {}): BundleResult {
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

  const allFiles = walkFiles(distDir)
  const initialFiles = initialClosure(distDir, urls)
  const initial = chunksOf(distDir, initialFiles)
  const totalGzipBytes = initial.reduce((sum, chunk) => sum + chunk.gzipBytes, 0)
  const budgetBytes = options.initialBudgetBytes ?? INITIAL_JS_GZIP_BUDGET_BYTES

  const loginBudgetBytes = options.loginBudgetBytes ?? LOGIN_JS_GZIP_BUDGET_BYTES
  const loginChunkRel = findLoginChunk(distDir, allFiles)
  const loginFiles = initialClosure(distDir, {
    entries: [...urls.entries, `/${loginChunkRel}`],
    preloads: urls.preloads,
  })
  const login = chunksOf(distDir, loginFiles)
  const initialSet = new Set(initialFiles.map((file) => norm(path.relative(distDir, file))))
  const loginStats: LoginStats = {
    ...closureStats(login),
    chunk: loginChunkRel,
    added: login.filter((chunk) => !initialSet.has(chunk.file)),
    budgetBytes: loginBudgetBytes,
  }

  const packages: PackageStatus[] = (options.packages ?? HEAVY_LAZY_PACKAGES).map((entry) => {
    const files = allFiles.filter((rel) => normalizeChunkName(rel) === entry.chunk)
    const inInitial = files.some((rel) => initialSet.has(rel))
    const inLogin = files.some((rel) => loginStats.all.some((chunk) => chunk.file === rel))
    return {
      pkg: entry.pkg,
      chunk: entry.chunk,
      loginOnly: entry.loginOnly === true,
      files,
      gzipBytes: files.reduce((sum, rel) => sum + gzipBytesOf(path.join(distDir, rel)), 0),
      inInitial,
      inLogin,
    }
  })

  const sourceMaps = allFiles.filter((file) => file.endsWith(SOURCE_MAP_SUFFIX))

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
  if (loginStats.totalGzipBytes > loginBudgetBytes) {
    const over = loginStats.totalGzipBytes - loginBudgetBytes
    findings.push({
      rule: 'login-budget',
      detail:
        `登录页闭包 JS gzip 合计 ${formatBytes(loginStats.totalGzipBytes)} > 预算 ${formatBytes(loginBudgetBytes)}` +
        `（超出 ${formatBytes(over)}，登录 chunk ${loginStats.chunk ?? '?'} 比入口多 ${loginStats.added.length} 个 chunk / ` +
        `${formatBytes(loginStats.added.reduce((sum, chunk) => sum + chunk.gzipBytes, 0))}）。`,
    })
  }
  for (const pkg of packages) {
    const violatingLogin = pkg.inLogin && !pkg.loginOnly
    const violating = pkg.inInitial || violatingLogin
    if (violating) {
      const where = pkg.inInitial
        ? pkg.inLogin && !pkg.loginOnly
          ? '入口闭包与登录闭包'
          : '入口闭包'
        : '登录闭包'
      findings.push({
        rule: 'heavy-package',
        detail: `重依赖 ${pkg.pkg} 出现在${where}（${pkg.files.join('、')}，${formatBytes(pkg.gzipBytes)}）。${
          pkg.inInitial
            ? '它只该被懒加载页面用到 —— 查一下是不是静态 import 了，或它的 LAZY_VENDOR_GROUPS 组被删了。'
            : '它只该被登录之后的懒加载页面用到 —— 登录页不该静态 import 它（登录页自己的依赖要在黑名单里标 loginOnly）。'
        }`,
      })
    } else if (pkg.files.length === 0) {
      findings.push({
        rule: 'heavy-package-missing',
        detail:
          `重依赖 ${pkg.pkg} 在产物里没有专属 chunk（期望 ${pkg.chunk}）—— 要么 vite.config 里对应的 ` +
          'LAZY_VENDOR_GROUPS 组被删了（包已回流 vendor），要么这个包已经不再被使用。' +
          '两种情况都要显式处理：恢复组，或从这个黑名单里删掉这一行。',
      })
    }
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
    stats: {
      entries: urls.entries,
      initial,
      totalGzipBytes,
      budgetBytes,
      top: initial.slice(0, 5),
      login: loginStats,
      packages,
      sourceMaps,
    },
  }
}

function formatBytes(bytes: number): string {
  return `${bytes.toLocaleString('en-US')} B`
}

function percentOfBudget(total: number, budget: number): string {
  return `${((total / budget) * 100).toFixed(1)}%`
}

function padBytes(bytes: number): string {
  return formatBytes(bytes).padStart(14)
}

/** 打印 top 5（通过时也打：这是「预算现在花在哪」的常规读数） */
function printTop(top: readonly InitialChunk[]): void {
  out('  top 5（gz）：')
  for (const chunk of top) out(`    ${padBytes(chunk.gzipBytes)}  ${chunk.file}`)
}

/** `--report`：两个闭包的 chunk × gz 明细 + 黑名单状态（给人日常看，不等红） */
function printReport(stats: BundleStats): void {
  out('首屏载荷报告（--report：只报数，不判红）')
  out(
    `  入口闭包：${stats.initial.length} 个 chunk / ${formatBytes(stats.totalGzipBytes)}` +
      `（预算 ${formatBytes(stats.budgetBytes)}，${percentOfBudget(stats.totalGzipBytes, stats.budgetBytes)}）`,
  )
  for (const chunk of stats.initial) out(`    ${padBytes(chunk.gzipBytes)}  ${chunk.file}`)

  out('')
  out(
    `  登录页闭包：${stats.login.chunks} 个 chunk / ${formatBytes(stats.login.totalGzipBytes)}` +
      `（预算 ${formatBytes(stats.login.budgetBytes)}，${percentOfBudget(stats.login.totalGzipBytes, stats.login.budgetBytes)}；` +
      `登录 chunk ${stats.login.chunk ?? '?'}，比入口多 ${stats.login.added.length} 个 / ` +
      `${formatBytes(stats.login.added.reduce((sum, chunk) => sum + chunk.gzipBytes, 0))}）`,
  )
  for (const chunk of stats.login.added)
    out(`    ${padBytes(chunk.gzipBytes)}  ${chunk.file}（登录新增）`)

  out('')
  out('  重依赖黑名单（专属 chunk；入口 / 登录两列出现 Y 就是违规，登录专属的登录列允许 Y）：')
  out('    chunk                       入口/登录   gz              包')
  for (const pkg of stats.packages) {
    const flag = `${pkg.inInitial ? 'Y' : '.'} / ${pkg.inLogin ? 'Y' : '.'}`
    const size = pkg.files.length === 0 ? '（产物里没有这个 chunk）' : formatBytes(pkg.gzipBytes)
    const note = pkg.loginOnly ? '（登录专属）' : ''
    out(`    ${pkg.chunk.padEnd(27)} ${flag.padEnd(9)} ${size.padEnd(16)} ${pkg.pkg}${note}`)
  }
}

export interface BundleCliOptions {
  /** 报告模式：只打明细，不判红 */
  report: boolean
  /** 产物目录（缺省 `apps/admin/dist`） */
  distDir?: string
}

/** 解析 CLI 参数（纯函数，用例直接喂数组） */
export function parseBundleArgs(argv: readonly string[]): BundleCliOptions {
  const options: BundleCliOptions = { report: false }
  for (const arg of argv) {
    if (arg === '--report') {
      options.report = true
      continue
    }
    if (arg.startsWith('-')) {
      throw new PreconditionError(`未知参数：${arg}。可用：--report（明细表）、[产物目录]`)
    }
    if (options.distDir !== undefined) {
      throw new PreconditionError(`产物目录只能给一个（${options.distDir} 与 ${arg}）`)
    }
    options.distDir = arg
  }
  return options
}

/** 允许显式传产物目录（本地对着别处的产物跑）；缺省 `apps/admin/dist` */
export function main(argv: readonly string[] = []): void {
  const options = parseBundleArgs(argv)
  const distDir =
    options.distDir === undefined
      ? path.join(REPO_ROOT, DEFAULT_DIST_DIR)
      : path.resolve(REPO_ROOT, options.distDir)
  const { findings, stats } = collectBundleResult(distDir)

  if (options.report) {
    printReport(stats)
    return
  }

  out(
    `首屏载荷预算：入口 ${stats.entries.length} 个；初始闭包 ${stats.initial.length} 个 JS chunk / ` +
      `登录页闭包 ${stats.login.chunks} 个（登录 chunk ${stats.login.chunk ?? '?'}，比入口多 ${stats.login.added.length} 个）`,
  )
  printTop(stats.top)

  if (findings.length === 0) {
    line(
      'ok',
      `初始闭包 gzip 合计 ${formatBytes(stats.totalGzipBytes)} / 预算 ${formatBytes(stats.budgetBytes)}` +
        `（${percentOfBudget(stats.totalGzipBytes, stats.budgetBytes)}）；` +
        `登录页闭包 ${formatBytes(stats.login.totalGzipBytes)} / 预算 ${formatBytes(stats.login.budgetBytes)}` +
        `（${percentOfBudget(stats.login.totalGzipBytes, stats.login.budgetBytes)}）；` +
        `${stats.packages.length} 个重依赖全部在闭包外；产物里 0 个 .map 残留`,
    )
    return
  }

  lineErr('violation', `首屏产物有 ${findings.length} 处问题：\n`)
  for (const finding of findings) err(`  [${finding.rule}] ${finding.detail}`)
  err(
    '\n预算不是配置项：先查清是谁进了首屏（top 5 见上，明细用 `--report`），再决定拆依赖还是复核预算口径。',
  )
  throw new ViolationError(`首屏产物有 ${findings.length} 处问题（明细见上）`)
}

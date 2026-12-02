/**
 * `pnpm walnut lint:ui-layers` —— UI 目录组各子包的**层内禁止面**扫描。
 *
 * ## 为什么需要它
 *
 * UI 目录组按层拆成多个子包（`packages/platform-web/ui/<层>/`），层与层之间靠包边界 +
 * `hoist: false` 隔离。但有三类写法**在包边界内也写得出来**，而它们在解析 / 类型阶段不报错：
 *
 * 1. `@/` 别名：那是 admin 的 alias，包自己的 tsconfig 没有它 —— 但 Vite 的 resolve 会兜底，
 *    本地构建可能照样绿，换一个消费方才炸；
 * 2. `vue-i18n`：一旦 import 进某个子包的 program，`ComponentCustomProperties` 增强会让该子包
 *    所有模板的 `$t` 变成合法代码 —— 「base 层禁止 i18n」的机械守卫当场失效；
 * 3. 模板 `$t(`：包层一律禁止（跨包用 props、包内共享用 `@walnut/ui/i18n` 的座位契约）。
 *    它不经过任何构建门禁，只有本脚本能静态发现。
 * 4. `@walnut/ui/src/...` 深路径：包不构建、exports 是 `./*` 子路径通配，深路径会绕过 exports
 *    契约（改名 / 拆包时静默失效）。包内相对 import（`./` / `../`）不受影响。
 * 5. **跨层依赖方向**：包边界只能保证「没声明的依赖解析失败」，但 `composite` 里写
 *    `@walnut/ui-plugin`、`base` 里写 `@walnut/ui-composite` 在 workspace 里可能解析得到 ——
 *    方向错了不一定当场报错，却会让层级图反向。本脚本按组级 README §4 的矩阵逐条核对。
 * 6. **plugin 的声明面**：源码里的裸 import 必须在 `dependencies` / `devDependencies` /
 *    `peerDependencies` 之一出现。`hoist: false` 只能拦住「没装」，「装了但没登记」在本机
 *    可能因为别的包先装过而侥幸解析，干净检出 / 换消费方时才炸。
 *
 * ## 扫描面
 *
 * `packages/platform-web/ui/<子包>/src/**` 下的 `.ts` / `.tsx` / `.vue`。子包清单由
 * 「组目录下一层且带 `package.json` 的目录」现算 —— 新增子包**自动纳入**，不需要改脚本。
 * 用 `lsFilesWithUntracked` 而不是裸 `git ls-files`：新建但还没 `git add` 的源文件也要扫，
 * 否则「写完先本地跑一遍」得到的是假绿（与 `check-dynamic-imports` 同一口径）。
 *
 * ## 判据边界（宁可漏报，不可误报）
 *
 * - import 只在**注释被抹掉**的文本上匹配（`stripComments` 复用 `check-dynamic-imports` 的实现）；
 *   注释里提到 `@/` / `vue-i18n` 不算违规 —— 本文件的注释就写着它们；
 * - `.vue` 的 import 只扫 `<script>` 块；模板 `$t(` 只扫「去掉 `<script>` / `<style>` / HTML 注释」
 *   之后的文本。两处都用等长空白替换，行号仍对应原文件；
 * - `$t(` 只认 `$t` 后紧跟 `(`（允许空白），`$tabs` / `$title` 之类不误报。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import process from 'node:process'

import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { lsFilesWithUntracked } from '../lib/git.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { stripComments } from './check-dynamic-imports.ts'

/** 组容器目录（仓库相对、带尾斜杠） */
const GROUP_ROOT = 'packages/platform-web/ui/'

/** 参与扫描的源码后缀 */
const SCANNED_EXT = ['.ts', '.tsx', '.vue'] as const

export type UiLayerRule =
  | 'alias-import'
  | 'i18n-engine'
  | 'template-dollar-t'
  | 'deep-ui-path'
  | 'layer-direction'
  | 'motion-naive-ui'
  | 'undeclared-dependency'

const RULE_LABEL: Record<UiLayerRule, string> = {
  'alias-import': '@/ 别名',
  'i18n-engine': 'vue-i18n import',
  'template-dollar-t': '模板 $t',
  'deep-ui-path': '@walnut/ui/src 深路径',
  'layer-direction': '跨层依赖方向',
  'motion-naive-ui': 'motion 层 import naive-ui',
  'undeclared-dependency': 'plugin 层 import 未声明',
}

export interface UiLayerFinding {
  /** 仓库相对路径（正斜杠） */
  file: string
  /** 1 起算 */
  line: number
  rule: UiLayerRule
  /** 出事那行（截断到 140 字符），给人定位用 */
  snippet: string
}

/** 组目录下带 `package.json` 的子包名（升序；目录不存在时返回空集） */
export function listSubpackages(repoRoot: string): string[] {
  const groupDir = path.join(repoRoot, GROUP_ROOT)
  if (!existsSync(groupDir)) return []
  const names: string[] = []
  for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    if (!existsSync(path.join(groupDir, entry.name, 'package.json'))) continue
    names.push(entry.name)
  }
  return names.sort()
}

/** 扫描面：每个子包 `src/**` 下的源码文件（仓库相对、正斜杠、升序） */
export function listScannedFiles(
  repoRoot: string,
  subpackages: string[] = listSubpackages(repoRoot),
): string[] {
  const files: string[] = []
  for (const name of subpackages) {
    for (const file of lsFilesWithUntracked(`${GROUP_ROOT}${name}/src/**`)) {
      if (!SCANNED_EXT.some((ext) => file.endsWith(ext))) continue
      if (!existsSync(path.join(repoRoot, file))) continue
      files.push(file)
    }
  }
  return files.sort()
}

/** 把若干 `[start, end)` 区间替换成等长空白（保留换行，行号不变） */
function blankSpans(text: string, spans: Array<[number, number]>): string {
  const chars = text.split('')
  for (const [start, end] of spans) {
    for (let index = start; index < end; index++) {
      if (chars[index] !== '\n') chars[index] = ' '
    }
  }
  return chars.join('')
}

/** 收集 `<tag ...>…</tag>` 的完整区间（含标签本身；`script` / `style` 不会嵌套） */
function blockSpans(text: string, tag: 'script' | 'style'): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  const open = new RegExp(`<${tag}\\b[^>]*>`, 'gi')
  for (;;) {
    const match = open.exec(text)
    if (match === null) break
    const close = text.toLowerCase().indexOf(`</${tag}>`, match.index)
    if (close === -1) {
      spans.push([match.index, text.length])
      break
    }
    spans.push([match.index, close + `</${tag}>`.length])
    open.lastIndex = close + `</${tag}>`.length
  }
  return spans
}

/** HTML 注释区间（`<!-- … -->`） */
function commentSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  const re = /<!--[\s\S]*?-->/g
  for (;;) {
    const match = re.exec(text)
    if (match === null) break
    spans.push([match.index, match.index + match[0].length])
  }
  return spans
}

/** `.vue`：只留 `<script>` 块内容，其余（模板 / 样式 / 注释）抹成空白 */
function scriptOnly(text: string): string {
  const spans: Array<[number, number]> = []
  let cursor = 0
  for (const [start, end] of blockSpans(text, 'script')) {
    spans.push([cursor, start])
    cursor = end
  }
  spans.push([cursor, text.length])
  return blankSpans(text, spans)
}

/** `.vue`：只留模板文本（去掉 script / style / HTML 注释），行号仍对应原文件 */
function templateOnly(text: string): string {
  return blankSpans(text, [
    ...blockSpans(text, 'script'),
    ...blockSpans(text, 'style'),
    ...commentSpans(text),
  ])
}

/** 说明符违反哪条规则（`null` = 合法） */
export function ruleOf(specifier: string): UiLayerRule | null {
  if (specifier.startsWith('@/')) return 'alias-import'
  if (specifier === 'vue-i18n' || specifier.startsWith('vue-i18n/')) return 'i18n-engine'
  if (specifier === '@walnut/ui/src' || specifier.startsWith('@walnut/ui/src/'))
    return 'deep-ui-path'
  return null
}

/**
 * motion 层的 **peer 只有 `vue`**（组级矩阵之外的单包硬约束）：任何 `naive-ui` 说明符
 * （含 `naive-ui/es/...` 子路径）都把 naive 的版本 / 主题绑回了动效件。
 * 声明面（`package.json` 的依赖字段）由 `manifestNaiveUiField` 另查。
 */
export function motionRuleOf(subpackage: string | null, specifier: string): UiLayerRule | null {
  if (subpackage !== 'motion') return null
  return specifier === 'naive-ui' || specifier.startsWith('naive-ui/') ? 'motion-naive-ui' : null
}

/** 层 id（= 子包目录名） */
export type UiLayer = 'base' | 'composite' | 'motion' | 'plugin'

/** 依赖方向矩阵里出现的节点：四个层包 + hoc（composite / plugin 允许，base / motion 禁止） */
export type UiDependencyNode =
  | '@walnut/ui'
  | '@walnut/ui-composite'
  | '@walnut/ui-motion'
  | '@walnut/ui-plugin'
  | '@walnut/hoc'

const NODE_OF_LAYER: Record<UiLayer, UiDependencyNode> = {
  base: '@walnut/ui',
  composite: '@walnut/ui-composite',
  motion: '@walnut/ui-motion',
  plugin: '@walnut/ui-plugin',
}

/**
 * 组级 README §4 / 计划 §5.3 的矩阵（**行 = 依赖方，列 = 被依赖**）：
 *
 * | 依赖方      | ui   | ui-composite | ui-motion | ui-plugin | hoc  |
 * | ----------- | ---- | ------------ | --------- | --------- | ---- |
 * | base        | 自身 | 禁止         | 禁止      | 禁止      | 禁止 |
 * | composite   | 允许 | 自身         | 允许      | 禁止      | 允许 |
 * | motion      | 禁止 | 禁止         | 自身      | 禁止      | 禁止 |
 * | plugin      | 允许 | 允许         | 允许      | 自身      | 允许 |
 *
 * 对角线（自身包）不是跨层依赖：单测与真实源码都可能出现 `@walnut/ui/...`
 * 从 base 内部引用自身导出，按「不适用」放行。
 */
const ALLOWED_DEPS: Record<UiLayer, ReadonlySet<UiDependencyNode>> = {
  base: new Set(),
  composite: new Set(['@walnut/ui', '@walnut/ui-motion', '@walnut/hoc']),
  motion: new Set(),
  plugin: new Set(['@walnut/ui', '@walnut/ui-composite', '@walnut/ui-motion', '@walnut/hoc']),
}

/** 子包目录名 → 层 id；未知目录（未来新增但尚未登记）返回 `null`，不猜 */
export function layerOfSubpackage(subpackage: string): UiLayer | null {
  return Object.hasOwn(NODE_OF_LAYER, subpackage) ? (subpackage as UiLayer) : null
}

/**
 * motion 的 `package.json` 是否在任一依赖字段里声明了 `naive-ui`。
 *
 * 返回命中的字段名（`dependencies` / `devDependencies` / `peerDependencies`），`null` = 干净。
 * 连 devDependency 也不许：它会让 motion 的 TS program 重新获得 naive 的类型面，
 * 「peer 只有 vue」就不再是机械可验的契约（`vue-tsc` 也看不出边界）。
 */
export function manifestNaiveUiField(manifest: {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}): string | null {
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies'] as const) {
    if (Object.hasOwn(manifest[field] ?? {}, 'naive-ui')) return field
  }
  return null
}

/** motion 包声明面的 naive-ui 检查（包不存在时返回 `null`，由扫描面为空另行 precondition） */
export function motionManifestFinding(repoRoot: string): UiLayerFinding | null {
  const file = `${GROUP_ROOT}motion/package.json`
  const abs = path.join(repoRoot, file)
  if (!existsSync(abs)) return null
  let manifest: Parameters<typeof manifestNaiveUiField>[0]
  try {
    manifest = JSON.parse(readFileSync(abs, 'utf8')) as typeof manifest
  } catch {
    return { file, line: 1, rule: 'motion-naive-ui', snippet: 'package.json 解析失败' }
  }
  const field = manifestNaiveUiField(manifest)
  if (field === null) return null
  return { file, line: 1, rule: 'motion-naive-ui', snippet: `${field} 里声明了 naive-ui` }
}

/** manifest 里可能声明运行期 / 类型期依赖的三个字段（optional peer 也必须落在其中之一） */
const MANIFEST_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies'] as const

export interface UiManifest {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

/**
 * 裸说明符 → 包根名：`@scope/name/sub/path` → `@scope/name`，`name/sub` → `name`。
 *
 * 返回 `null` = 不归 manifest 管：相对路径、`@/` 别名（另有 alias-import 规则）、
 * `#` 内部导入、`node:` / Node 内建、`virtual:` 虚拟模块。
 */
export function packageRootOf(specifier: string): string | null {
  if (specifier.startsWith('.') || specifier.startsWith('@/') || specifier.startsWith('#'))
    return null
  if (specifier.startsWith('node:') || specifier.startsWith('virtual:')) return null

  if (specifier.startsWith('@')) {
    const [scope, name] = specifier.split('/')
    return scope && name ? `${scope}/${name}` : null
  }

  const [name] = specifier.split('/')
  if (!name || isBuiltin(name)) return null
  return name
}

/** manifest 三个依赖字段的并集（声明面） */
export function declaredDependencies(manifest: UiManifest): Set<string> {
  const declared = new Set<string>()
  for (const field of MANIFEST_FIELDS) {
    for (const name of Object.keys(manifest[field] ?? {})) declared.add(name)
  }
  return declared
}

/**
 * plugin 层的**声明面守卫**：源码里的每个裸 import 都必须能在 `dependencies` /
 * `devDependencies` / `peerDependencies` 之一找到。
 *
 * 它防的是「源码 import 了但 manifest 没登记」——`hoist: false` 下这类代码在本机
 * 可能因为别的包先装过而侥幸解析，CI 干净检出 / 换消费方时必炸。optional peer 也算声明
 * （它本来就该同时在 peer 与 devDependency 里出现）。
 */
export function readPluginManifest(repoRoot: string): UiManifest | null {
  const abs = path.join(repoRoot, `${GROUP_ROOT}plugin/package.json`)
  if (!existsSync(abs)) return null
  try {
    return JSON.parse(readFileSync(abs, 'utf8')) as UiManifest
  } catch {
    return null
  }
}

/** 说明符指向矩阵里的哪个节点（含子路径）；不是矩阵节点返回 `null` */
export function dependencyNodeOf(specifier: string): UiDependencyNode | null {
  for (const node of [
    '@walnut/ui-composite',
    '@walnut/ui-motion',
    '@walnut/ui-plugin',
    '@walnut/ui',
    '@walnut/hoc',
  ] as const) {
    if (specifier === node || specifier.startsWith(`${node}/`)) return node
  }
  return null
}

/** 依赖方向规则：`null` = 合法 / 不适用（非矩阵节点、自身包、未知子包） */
export function directionRuleOf(subpackage: string, specifier: string): 'layer-direction' | null {
  const layer = layerOfSubpackage(subpackage)
  if (layer === null) return null
  const node = dependencyNodeOf(specifier)
  if (node === null) return null
  if (node === NODE_OF_LAYER[layer]) return null
  return ALLOWED_DEPS[layer].has(node) ? null : 'layer-direction'
}

/** 从仓库相对文件路径取子包目录名（`packages/platform-web/ui/<子包>/src/...`） */
export function subpackageOf(file: string): string | null {
  const match = new RegExp(`^${GROUP_ROOT}([^/]+)/`).exec(file)
  return match?.[1] ?? null
}

/** 某个下标所在的行号与整行（截断到 140 字符） */
function locate(text: string, index: number): { line: number; snippet: string } {
  const before = text.slice(0, index)
  const line = before.split('\n').length
  const lineStart = before.lastIndexOf('\n') + 1
  const lineEnd = text.indexOf('\n', index)
  const snippet = text
    .slice(lineStart, lineEnd === -1 ? text.length : lineEnd)
    .trim()
    .slice(0, 140)
  return { line, snippet }
}

/** 扫一个文件（纯函数，供门禁与用例共用） */
export function scanSource(
  file: string,
  text: string,
  manifest: UiManifest | null = null,
): UiLayerFinding[] {
  const findings: UiLayerFinding[] = []
  const isVue = file.endsWith('.vue')
  const subpackage = subpackageOf(file)
  // plugin 的声明面只在「没有命中其它规则」时检查：`@/` / `vue-i18n` 已有更具体的报法
  const pluginDeps =
    subpackage === 'plugin' && manifest !== null ? declaredDependencies(manifest) : null

  // ① ② ④ ⑤：说明符 —— `.vue` 只扫 script 块，避免模板里的引号 / URL 干扰
  const importText = isVue ? scriptOnly(text) : text
  const masked = stripComments(importText)
  const specifierRe =
    /\bfrom\s*(['"])([^'"]+)\1|\bimport\s*\(\s*(['"])([^'"]+)\3\s*\)|\bimport\s+(['"])([^'"]+)\5/g
  for (;;) {
    const match = specifierRe.exec(masked)
    if (match === null) break
    const specifier = match[2] ?? match[4] ?? match[6]
    if (specifier === undefined) continue
    const rule =
      ruleOf(specifier) ??
      motionRuleOf(subpackage, specifier) ??
      (subpackage === null ? null : directionRuleOf(subpackage, specifier))
    if (rule !== null) {
      const { line, snippet } = locate(text, match.index)
      findings.push({ file, line, rule, snippet })
      continue
    }

    if (pluginDeps !== null) {
      const root = packageRootOf(specifier)
      if (root !== null && !pluginDeps.has(root)) {
        const { line, snippet } = locate(text, match.index)
        findings.push({ file, line, rule: 'undeclared-dependency', snippet })
      }
    }
  }

  // ③ 模板 $t( —— 只对 .vue 生效
  if (isVue) {
    const template = templateOnly(text)
    const dollarT = /\$t\s*\(/g
    for (;;) {
      const match = dollarT.exec(template)
      if (match === null) break
      const { line, snippet } = locate(text, match.index)
      findings.push({ file, line, rule: 'template-dollar-t', snippet })
    }
  }

  return findings
}

export function collectFindings(
  repoRoot: string,
  files: string[] = listScannedFiles(repoRoot),
): UiLayerFinding[] {
  const pluginManifest = readPluginManifest(repoRoot)
  return files.flatMap((file) =>
    scanSource(file, readFileSync(path.join(repoRoot, file), 'utf8'), pluginManifest),
  )
}

export function main(): void {
  const repoRoot = process.cwd()
  const subpackages = listSubpackages(repoRoot)
  if (subpackages.length === 0)
    throw new PreconditionError(`扫描面为空（${GROUP_ROOT} 下没有带 package.json 的子包）`)

  const files = listScannedFiles(repoRoot, subpackages)
  if (files.length === 0)
    throw new PreconditionError('扫描面为空（子包 src/ 下 0 个源码文件）—— 拒绝绿灯')

  out(
    `UI 分层检查：${subpackages.length} 个子包（${subpackages.join(', ')}）、${files.length} 个源码文件`,
  )

  const findings = collectFindings(repoRoot, files)
  const manifestFinding = motionManifestFinding(repoRoot)
  if (manifestFinding) findings.push(manifestFinding)
  if (findings.length === 0) {
    line(
      'ok',
      '子包内没有 @/ 别名、vue-i18n import、模板 $t(、@walnut/ui/src 深路径、跨层反向依赖、motion 的 naive-ui 或 plugin 的未声明 import',
    )
    return
  }

  for (const finding of findings.slice(0, 60)) {
    lineErr(
      'violation',
      `${finding.file}:${finding.line}  [${RULE_LABEL[finding.rule]}]  ${finding.snippet}`,
    )
  }
  if (findings.length > 60) err(`… 另有 ${findings.length - 60} 处`)

  err('')
  err(
    '为什么禁：包层没有 admin 的 @/ 别名；vue-i18n 会让同 program 内所有 $t 变合法（类型探针失效）；',
  )
  err('模板 $t 依赖宿主的全局注入（跨包文案走 props、包内共享走 @walnut/ui/i18n 的座位）；')
  err(
    '@walnut/ui/src/... 绕过 exports 子路径契约；跨层反向依赖会让层级图反向（矩阵见组容器 README §4）。',
  )
  err(
    'motion 层的 peer 只有 vue：源码与 package.json 都不许出现 naive-ui（否则动效件被 naive 的版本 / 主题绑死）。',
  )
  err(
    'plugin 层的每个裸 import 都要在 dependencies / devDependencies / peerDependencies 之一声明（optional peer 也在这三处）。',
  )
  err('修法见组容器 README（packages/platform-web/ui/README.md）。')
  throw new ViolationError(`UI 子包有 ${findings.length} 处层内违规（明细见上）`)
}

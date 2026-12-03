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
 *    它不经过任何构建门禁，只有本脚本能静态发现。`.vue` 模板之外，`.tsx` 里的 `$t(`、
 *    `this.$t` 与非调用的 JSX 引用（`formatter={$t}`）同样算违规。
 * 4. UI 包的 `/src/...` 深路径（`@walnut/ui` / `ui-composite` / `ui-motion` / `ui-plugin` /
 *    `hoc`）：包不构建、exports 是 `./*` 子路径通配，深路径会绕过 exports 契约（改名 / 拆包
 *    时静默失效）。包内相对 import（`./` / `../`）不受影响。admin 侧反向 import UI 包的
 *    深路径也扫（admin 有自己的 `@/` 别名，所以只对它套这一条规则）。
 * 5. **跨层依赖方向**：包边界只能保证「没声明的依赖解析失败」，但 `composite` 里写
 *    `@walnut/ui-plugin`、`base` 里写 `@walnut/ui-composite` 在 workspace 里可能解析得到 ——
 *    方向错了不一定当场报错，却会让层级图反向。本脚本按组级 README §4 的矩阵逐条核对。
 * 6. **plugin 的声明面**：源码里的裸 import 必须在 `dependencies` / `devDependencies` /
 *    `peerDependencies` 之一出现。`hoist: false` 只能拦住「没装」，「装了但没登记」在本机
 *    可能因为别的包先装过而侥幸解析，干净检出 / 换消费方时才炸。
 * 7. **扫描面本身不许静默缩小**：四个已知层目录必须都在、都有 `package.json`、都有 ≥1 个
 *    扫描文件；未知子包目录必须显式登记（`NODE_OF_LAYER`）或进 allowlist，否则 direction /
 *    plugin 规则根本不会对它生效。plugin 的 `package.json` 缺失 / 解析失败同样 fail-closed。
 * 8. **plugin 的 optional peer 三处登记**：`peerDependencies` +
 *    `peerDependenciesMeta.<name>.optional: true` + `devDependencies` 必须同时成立，且 peer /
 *    dev 两处版本同为 `catalog:`。`undeclared-dependency` 只看「有没有在任何字段声明」，
 *    看不出 optional 声明是否完整；`vue` / `naive-ui` 是本层必选 peer，其余能力库必须按
 *    optional 登记（判定见 `optionalPeerManifestFindings`）。
 * 9. **naive-ui 私有路径**：`naive-ui/(es|lib)/...` 不在 naive 的 exports 契约里，类型与组件
 *    只能从根入口取；私有路径会在小版本升级时静默改名。扫描 `apps/admin/src|types/**` 与
 *    四个 UI 子包的 `src/**`，存量 allowlist 见 `NAIVE_PRIVATE_PATH_ALLOWED`。
 *
 * ## 扫描面
 *
 * `packages/platform-web/ui/<子包>/src/**` 下的 `.ts` / `.tsx` / `.vue`，外加
 * `apps/admin/src/**` 与 `apps/admin/types/**`（只查 UI 包深路径与 naive 私有路径）。
 * 现算 —— 新增子包**自动纳入**，不需要改脚本；但未知子包会报 `unknown-subpackage`，
 * 直到登记进 `NODE_OF_LAYER`，避免 direction / plugin 规则静默不生效。
 * 用 `lsFilesWithUntracked` 而不是裸 `git ls-files`：新建但还没 `git add` 的源文件也要扫，
 * 否则「写完先本地跑一遍」得到的是假绿（与 `check-dynamic-imports` 同一口径）。
 *
 * ## 判据边界（宁可漏报，不可误报）
 *
 * - import 只在**注释与字符串 / 模板 / 正则正文都被标记或抹掉**的文本上匹配
 *   （`maskSource` 复用 `check-dynamic-imports` 的实现）；注释里提到 `@/` / `vue-i18n`
 *   不算违规，字符串里写 `from '@/store'` 也不算（那是数据）；
 * - `.vue` 的 import 只扫 `<script>` 块；模板 `$t` 只扫「去掉 `<script>` / `<style>` / HTML 注释」
 *   之后的文本。块标签只认**行首**（允许前导空白）：`title="<script>"` 这类属性值不算块起点。
 *   两处都用等长空白替换，行号仍对应原文件；
 * - `$t(` 只认 `$t` 后紧跟 `(`（允许空白），`$tabs` / `$title` 之类不误报。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import path from 'node:path'

import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { lsFilesWithUntracked } from '../lib/git.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'
import { maskSource } from './check-dynamic-imports.ts'

/** 组容器目录（仓库相对、带尾斜杠） */
const GROUP_ROOT = 'packages/platform-web/ui/'

/** 参与扫描的源码后缀 */
const SCANNED_EXT = ['.ts', '.tsx', '.vue'] as const

export type UiLayerRule =
  | 'alias-import'
  | 'i18n-engine'
  | 'template-dollar-t'
  | 'deep-ui-path'
  | 'naive-private-path'
  | 'layer-direction'
  | 'motion-naive-ui'
  | 'undeclared-dependency'
  | 'optional-peer-manifest'
  | 'manifest-invalid'
  | 'layer-coverage'
  | 'unknown-subpackage'

const RULE_LABEL: Record<UiLayerRule, string> = {
  'alias-import': '@/ 别名',
  'i18n-engine': 'vue-i18n import',
  'template-dollar-t': '模板 $t',
  'deep-ui-path': '@walnut/ui*/src 深路径',
  'naive-private-path': 'naive-ui 私有路径',
  'layer-direction': '跨层依赖方向',
  'motion-naive-ui': 'motion 层 import naive-ui',
  'undeclared-dependency': 'plugin 层 import 未声明',
  'optional-peer-manifest': 'plugin optional peer 三处登记',
  'manifest-invalid': 'plugin package.json 缺失/不可解析',
  'layer-coverage': '已知层缺失或扫描面为空',
  'unknown-subpackage': '未登记的 UI 子包',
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

/**
 * 收集 `<tag ...>…</tag>` 的完整区间（含标签本身；`script` / `style` 不会嵌套）。
 *
 * 开标签只认**行首**（允许前导空白）：SFC 的块标签本来就顶格写，而模板属性值里的
 * `title="<script>"` 只是字符串 —— 不收紧会让它后面整段模板被当成 script 块抹掉
 * （`$t` 漏报），也会让 `<script>` 之前的内容被当成代码（假红）。
 */
function blockSpans(text: string, tag: 'script' | 'style'): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  const open = new RegExp(`^[ \\t]*<${tag}\\b[^>]*>`, 'gim')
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

/**
 * `.vue`：只留 `<script>` 块内容，其余（模板 / 样式 / HTML 注释）抹成空白。
 *
 * 顺序必须是「先抹 HTML 注释、再找块标签」：注释里写 `<script>` 或属性值里出现
 * `title="<script>"` 时，先找块标签会把注释 / 属性后面的大段内容误判成 script 块。
 */
function scriptOnly(text: string): string {
  const withoutComments = blankSpans(text, commentSpans(text))
  const spans: Array<[number, number]> = []
  let cursor = 0
  for (const [start, end] of blockSpans(withoutComments, 'script')) {
    spans.push([cursor, start])
    cursor = end
  }
  spans.push([cursor, text.length])
  return blankSpans(text, spans)
}

/** `.vue`：只留模板文本（先抹 HTML 注释，再去掉 script / style），行号仍对应原文件 */
function templateOnly(text: string): string {
  const withoutComments = blankSpans(text, commentSpans(text))
  return blankSpans(withoutComments, [
    ...blockSpans(withoutComments, 'script'),
    ...blockSpans(withoutComments, 'style'),
  ])
}

/** 所有「源码被直接消费、exports 用子路径通配」的 UI 包 —— 深路径会绕过 exports 契约 */
const DEEP_PATH_ROOTS = [
  '@walnut/ui',
  '@walnut/ui-composite',
  '@walnut/ui-motion',
  '@walnut/ui-plugin',
  '@walnut/hoc',
] as const

/** 说明符违反哪条规则（`null` = 合法） */
export function ruleOf(specifier: string): UiLayerRule | null {
  if (specifier.startsWith('@/')) return 'alias-import'
  if (specifier === 'vue-i18n' || specifier.startsWith('vue-i18n/')) return 'i18n-engine'
  if (specifier.startsWith('naive-ui/es/') || specifier.startsWith('naive-ui/lib/'))
    return 'naive-private-path'
  for (const root of DEEP_PATH_ROOTS) {
    if (specifier === `${root}/src` || specifier.startsWith(`${root}/src/`)) return 'deep-ui-path'
  }
  return null
}

/**
 * `naive-private-path` 的存量 allowlist（仓库相对路径）。
 *
 * 本期只收 2 个还在用 `naive-ui/es/_mixins` 的 `useFormItem` 文件；B 批把它们换成
 * `@walnut/ui/form-item` 座位后**清空**。规则本身保留在门禁里防回流。
 */
export const NAIVE_PRIVATE_PATH_ALLOWED: ReadonlySet<string> = new Set([
  'apps/admin/src/components/Extra/IconPicker/index.vue',
  'packages/platform-web/ui/composite/src/components/VerifyCode/index.vue',
])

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
 * 未登记子包的显式 allowlist（空表 = 更严）。
 *
 * 新增一个带 `package.json` 的 UI 子包却忘了登记进 `NODE_OF_LAYER` 时，
 * direction 规则对它**不会生效**，plugin 的声明面也不会查 —— 那是静默缩小扫描面。
 * 真需要放行时在这里写键 + 理由，别改 `layerOfSubpackage` 的返回值。
 */
export const UNKNOWN_SUBPACKAGE_ALLOWED: ReadonlySet<string> = new Set()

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
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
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
 * plugin 层的**必选 peer**：本层所有组件都依赖它们，当前 manifest 里不在
 * `peerDependenciesMeta` 中（也不要求 optional 形态的 devDependency 登记）。
 * 以实际 manifest 为判据 —— 若将来某个必选 peer 变成 optional，先改这里再改 manifest。
 */
export const PLUGIN_REQUIRED_PEERS: ReadonlySet<string> = new Set(['vue', 'naive-ui'])

/**
 * plugin 的 optional peer **三处登记**核对（规则 `optional-peer-manifest`）：
 *
 * 1. `peerDependencies` 里声明（`declaredDependencies` 的解析面）；
 * 2. `peerDependenciesMeta.<name>.optional === true`（声明「用到该组件才必须装」）；
 * 3. `devDependencies` 装同一版本（包内 `vue-tsc` / ESLint 的类型面）；
 * 4. peer / dev 两处版本值一致且同为 `catalog:`（strict 模式的唯一合法来源）。
 *
 * 核对面是「声称为 optional 的 peer」+「所有非必选 peer 必须声明为 optional」：
 * `vue` / `naive-ui`（`PLUGIN_REQUIRED_PEERS`）不参与本规则，其余 peer 缺任一处都报。
 * `peerDependenciesMeta` 里标了 optional、却不在 `peerDependencies` 的陈旧条目同样报。
 */
export function optionalPeerManifestFindings(
  manifest: UiManifest,
  file = `${GROUP_ROOT}plugin/package.json`,
): UiLayerFinding[] {
  const findings: UiLayerFinding[] = []
  const peers = manifest.peerDependencies ?? {}
  const dev = manifest.devDependencies ?? {}
  const meta = manifest.peerDependenciesMeta ?? {}
  const violation = (snippet: string): UiLayerFinding => ({
    file,
    line: 1,
    rule: 'optional-peer-manifest',
    snippet,
  })

  for (const name of Object.keys(peers).sort()) {
    if (PLUGIN_REQUIRED_PEERS.has(name)) continue

    if (meta[name]?.optional !== true) {
      findings.push(violation(`${name} 是 peer 但未在 peerDependenciesMeta 标 optional`))
      continue
    }

    if (!Object.hasOwn(dev, name)) {
      findings.push(
        violation(`${name} 是 optional peer 但 devDependencies 未登记（类型检查拿不到同一版本）`),
      )
      continue
    }

    const peerVersion = peers[name]
    const devVersion = dev[name]
    if (peerVersion !== 'catalog:' || devVersion !== 'catalog:') {
      findings.push(
        violation(
          `${name} 的 peer / dev 版本必须同为 catalog:（peer=${peerVersion}，dev=${devVersion}）`,
        ),
      )
    }
  }

  for (const name of Object.keys(meta).sort()) {
    if (meta[name]?.optional !== true) continue
    if (!Object.hasOwn(peers, name)) {
      findings.push(
        violation(`${name} 在 peerDependenciesMeta 标了 optional 但不在 peerDependencies`),
      )
    }
  }

  return findings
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

/**
 * plugin 声明面的**前置条件**：文件在但解析失败 / 子包在但文件不在，都必须报出来。
 *
 * 不能把这两种情况折成 `null` 就完事 —— 那会让 `undeclared-dependency` 整段静默跳过，
 * 门禁看起来是绿的。口径与 `motionManifestFinding` 一致：解析失败给 finding；
 * 文件缺失（而 plugin 目录存在）同样 fail-closed，由层存在性断言之外再兜一层。
 */
export function pluginManifestFinding(repoRoot: string): UiLayerFinding | null {
  const file = `${GROUP_ROOT}plugin/package.json`
  const abs = path.join(repoRoot, file)
  if (!existsSync(abs)) {
    if (!existsSync(path.join(repoRoot, `${GROUP_ROOT}plugin`))) return null
    return {
      file,
      line: 1,
      rule: 'manifest-invalid',
      snippet: 'package.json 不存在（子包在，声明面必须在）',
    }
  }
  try {
    JSON.parse(readFileSync(abs, 'utf8'))
  } catch (error) {
    return {
      file,
      line: 1,
      rule: 'manifest-invalid',
      snippet: `package.json 解析失败：${(error as Error).message}`.slice(0, 140),
    }
  }
  return null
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

/**
 * 扫描面**自身**的完整性（补「只拦所有子包为空」的缺口）：
 *
 * 1. 四个已知层目录必须都在 —— 删掉 `motion/` 后其余包仍非空，只看「总数为空」会绿；
 * 2. 每个已知层目录必须有 `package.json` —— 否则 `listSubpackages` 不把它当子包，
 *    direction / plugin 规则静默不生效；
 * 3. 每个已知层至少有一个扫描文件 —— 恰好把某个包 src 清空时同样要红；
 * 4. 带 `package.json` 的未知子包必须登记（或进 allowlist）—— 未来新增包不该静默豁免。
 */
export function layerCoverageFindings(
  repoRoot: string,
  subpackages: string[] = listSubpackages(repoRoot),
  files: string[] = listScannedFiles(repoRoot, subpackages),
): UiLayerFinding[] {
  const findings: UiLayerFinding[] = []
  for (const layer of Object.keys(NODE_OF_LAYER) as UiLayer[]) {
    const dir = `${GROUP_ROOT}${layer}`
    if (!existsSync(path.join(repoRoot, dir))) {
      findings.push({
        file: dir,
        line: 1,
        rule: 'layer-coverage',
        snippet: `已知层目录不存在：${layer}/（删包 / 改名会让扫描面静默缩小）`,
      })
      continue
    }
    if (!subpackages.includes(layer)) {
      findings.push({
        file: `${dir}/package.json`,
        line: 1,
        rule: 'manifest-invalid',
        snippet: '子包目录缺少 package.json —— 它不会被当作子包扫描',
      })
      continue
    }
    if (!files.some((file) => subpackageOf(file) === layer)) {
      findings.push({
        file: dir,
        line: 1,
        rule: 'layer-coverage',
        snippet: `层内扫描面为空：${layer}/src 下 0 个 .ts/.tsx/.vue 源码`,
      })
    }
  }
  for (const name of subpackages) {
    if (layerOfSubpackage(name) !== null) continue
    if (UNKNOWN_SUBPACKAGE_ALLOWED.has(name)) continue
    findings.push({
      file: `${GROUP_ROOT}${name}/package.json`,
      line: 1,
      rule: 'unknown-subpackage',
      snippet: `未登记的子包：${name}（direction / plugin 规则不会生效；登记进 NODE_OF_LAYER）`,
    })
  }
  return findings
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

interface SpecifierScanOptions {
  manifest?: UiManifest | null
  /** 只保留命中的规则（admin 侧只查深路径时用）；缺省 = 全部 */
  accept?: (rule: UiLayerRule) => boolean
}

/**
 * 说明符扫描（规则 ①②④⑤ 与 plugin 声明面）。
 *
 * 匹配只落在**代码区**：`maskSource` 把注释抹成空白，并标出字符串 / 模板 / 正则正文。
 * 命中点（`from` / `import`）落在正文里就跳过 —— 否则 `const msg = "do not import from '@/store'"`
 * 这类数据会被当成违规。
 */
function scanSpecifiers(
  file: string,
  text: string,
  options: SpecifierScanOptions = {},
): UiLayerFinding[] {
  const { manifest = null, accept = () => true } = options
  const findings: UiLayerFinding[] = []
  const isVue = file.endsWith('.vue')
  const subpackage = subpackageOf(file)
  // plugin 的声明面只在「没有命中其它规则」时检查：`@/` / `vue-i18n` 已有更具体的报法
  const pluginDeps =
    subpackage === 'plugin' && manifest !== null ? declaredDependencies(manifest) : null

  // ① ② ④ ⑤：说明符 —— `.vue` 只扫 script 块，避免模板里的引号 / URL 干扰
  const importText = isVue ? scriptOnly(text) : text
  const { text: masked, inStringBody } = maskSource(importText)
  const specifierRe =
    /\bfrom\s*(['"])([^'"]+)\1|\bimport\s*\(\s*(['"])([^'"]+)\3\s*\)|\bimport\s+(['"])([^'"]+)\5/g
  for (;;) {
    const match = specifierRe.exec(masked)
    if (match === null) break
    // 命中点在字符串 / 模板 / 正则正文里 ⇒ 那是数据，不是 import
    if (inStringBody[match.index]) continue
    const specifier = match[2] ?? match[4] ?? match[6]
    if (specifier === undefined) continue
    const rule =
      motionRuleOf(subpackage, specifier) ??
      ruleOf(specifier) ??
      (subpackage === null ? null : directionRuleOf(subpackage, specifier))
    if (rule !== null) {
      if (!accept(rule)) continue
      // 存量 allowlist：只在 naive 私有路径规则上放行，且必须按文件精确匹配
      if (rule === 'naive-private-path' && NAIVE_PRIVATE_PATH_ALLOWED.has(file)) continue
      const { line, snippet } = locate(text, match.index)
      findings.push({ file, line, rule, snippet })
      continue
    }

    if (pluginDeps !== null && accept('undeclared-dependency')) {
      const root = packageRootOf(specifier)
      if (root !== null && !pluginDeps.has(root)) {
        const { line, snippet } = locate(text, match.index)
        findings.push({ file, line, rule: 'undeclared-dependency', snippet })
      }
    }
  }
  return findings
}

/** `.vue` 模板里的 `$t` 调用（只认 `$t` 后紧跟 `(`，`$tabs` / `$title` 不误报） */
const TEMPLATE_DOLLAR_T_CALL = /\$t\s*\(/g

/**
 * 模板里的**非调用引用**：`:formatter="$t"` / `v-bind:formatter="$t"` / `@click="$t"`。
 *
 * 这类绑定把 `$t` 当函数值传给组件或事件处理器 —— 同样依赖宿主的全局注入，
 * 不经过 `$t(` 形态，旧正则看不见。
 */
const TEMPLATE_DOLLAR_T_REF = /(?:v-bind:|v-on:|[:@])[\w:.-]*\s*=\s*(["'])\s*\$t\s*\1/g

function scanTemplateDollarT(file: string, text: string): UiLayerFinding[] {
  const template = templateOnly(text)
  const findings: UiLayerFinding[] = []
  const seen = new Set<number>()
  for (const re of [TEMPLATE_DOLLAR_T_CALL, TEMPLATE_DOLLAR_T_REF]) {
    for (;;) {
      const match = re.exec(template)
      if (match === null) break
      const index = match.index + match[0].indexOf('$t')
      if (seen.has(index)) continue
      seen.add(index)
      const { line, snippet } = locate(text, index)
      findings.push({ file, line, rule: 'template-dollar-t', snippet })
    }
  }
  return findings.sort((a, b) => a.line - b.line)
}

/** `.tsx` 里的 `$t` 引用形态（字符串 / 注释里的不算） */
const TSX_DOLLAR_T_PATTERNS = [
  // `$t('key')`（含 `this.$t(`）
  { re: /\$t\s*\(/g, offset: 0 },
  // 作为回调传递的 `this.$t`（调用形态已由上一态覆盖）
  { re: /\bthis\.\$t\b(?!\s*\()/g, offset: 0 },
  // JSX 插值 / 属性值：`formatter={$t}`
  { re: /\b[\w$-]+\s*=\s*\{\s*\$t\s*\}/g, offset: 'dollar' as const },
]

function scanTsxDollarT(file: string, text: string): UiLayerFinding[] {
  const { text: masked, inStringBody } = maskSource(text)
  const findings: UiLayerFinding[] = []
  const seen = new Set<number>()
  for (const { re, offset } of TSX_DOLLAR_T_PATTERNS) {
    for (;;) {
      const match = re.exec(masked)
      if (match === null) break
      if (inStringBody[match.index]) continue
      const index = offset === 'dollar' ? match.index + match[0].indexOf('$t') : match.index
      if (seen.has(index)) continue
      seen.add(index)
      const { line, snippet } = locate(text, index)
      findings.push({ file, line, rule: 'template-dollar-t', snippet })
    }
  }
  return findings.sort((a, b) => a.line - b.line)
}

/** 扫一个文件（纯函数，供门禁与用例共用） */
export function scanSource(
  file: string,
  text: string,
  manifest: UiManifest | null = null,
): UiLayerFinding[] {
  const findings = scanSpecifiers(file, text, { manifest })
  // 模板 $t：.vue 看模板；.tsx 看 JSX / `this.$t`。`.ts` 的脚本面由 vue-tsc 管。
  if (file.endsWith('.vue')) findings.push(...scanTemplateDollarT(file, text))
  else if (file.endsWith('.tsx')) findings.push(...scanTsxDollarT(file, text))
  return findings
}

/** 读仓库内文件：失败时带文件名抛前置条件（不留裸 ENOENT） */
function readSource(repoRoot: string, file: string): string {
  try {
    return readFileSync(path.join(repoRoot, file), 'utf8')
  } catch (error) {
    throw new PreconditionError(`读不到 ${file}：${(error as Error).message}`)
  }
}

/**
 * admin 侧扫描面：`src/**` + `types/**`。
 *
 * `types/` 里的全局声明（如 `window.d.ts`）也会 import naive 类型；只扫 `src` 会漏掉它们。
 * admin 合法使用 `@/` 与 `vue-i18n`，所以这里只查 UI 包深路径与 naive 私有路径。
 */
export function listAdminScannedFiles(repoRoot: string): string[] {
  return ['apps/admin/src/**', 'apps/admin/types/**']
    .flatMap((glob) => lsFilesWithUntracked(glob))
    .filter((file) => SCANNED_EXT.some((ext) => file.endsWith(ext)))
    .filter((file) => existsSync(path.join(repoRoot, file)))
    .sort()
}

export function scanAdminDeepPaths(
  repoRoot: string,
  files: string[] = listAdminScannedFiles(repoRoot),
): UiLayerFinding[] {
  return files.flatMap((file) =>
    scanSpecifiers(file, readSource(repoRoot, file), {
      accept: (rule) => rule === 'deep-ui-path' || rule === 'naive-private-path',
    }),
  )
}

export function collectFindings(
  repoRoot: string,
  files: string[] = listScannedFiles(repoRoot),
): UiLayerFinding[] {
  const findings: UiLayerFinding[] = []
  const subpackages = listSubpackages(repoRoot)

  // 扫描面完整性（层缺失 / 空 src / 未登记子包）
  findings.push(...layerCoverageFindings(repoRoot, subpackages, files))

  // 声明面前置条件：plugin 的 package.json 缺失 / 坏掉时不给「静默跳过」的机会
  const pluginFinding = pluginManifestFinding(repoRoot)
  if (pluginFinding) findings.push(pluginFinding)
  const motionFinding = motionManifestFinding(repoRoot)
  if (motionFinding) findings.push(motionFinding)

  const pluginManifest = readPluginManifest(repoRoot)
  if (pluginManifest) findings.push(...optionalPeerManifestFindings(pluginManifest))
  for (const file of files)
    findings.push(...scanSource(file, readSource(repoRoot, file), pluginManifest))

  // admin 侧反向 import UI 包的深路径（admin 不在子包扫描面内，单独一档）
  findings.push(...scanAdminDeepPaths(repoRoot))
  return findings
}

export function main(): void {
  const repoRoot = REPO_ROOT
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
  if (findings.length === 0) {
    line(
      'ok',
      '四个已知层齐全；子包与 admin 里没有 @/ 别名、vue-i18n import、$t 引用、UI 包深路径、naive-ui 私有路径、跨层反向依赖、motion 的 naive-ui、plugin 的未声明 import 或 optional peer 登记缺口',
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
    '@walnut/ui*/src/... 绕过 exports 子路径契约；跨层反向依赖会让层级图反向（矩阵见组容器 README §4）。',
  )
  err(
    'naive-ui/(es|lib)/... 是私有路径：类型与组件从 naive-ui 根入口取（见 apps/admin/src/types/naive.ts 的派生写法）。',
  )
  err(
    'motion 层的 peer 只有 vue：源码与 package.json 都不许出现 naive-ui（否则动效件被 naive 的版本 / 主题绑死）。',
  )
  err(
    'plugin 层的每个裸 import 都要在 dependencies / devDependencies / peerDependencies 之一声明（optional peer 也在这三处）。',
  )
  err(
    'plugin 的每个 optional peer 必须三处齐备：peerDependencies + peerDependenciesMeta.optional + devDependencies（peer / dev 版本同为 catalog:）。',
  )
  err(
    '已知层缺失 / 子包 src 为空 / 未登记子包都会让规则静默缩小扫描面；plugin 的 package.json 缺失或不可解析时声明面守卫不成立。',
  )
  err('修法见组容器 README（packages/platform-web/ui/README.md）。')
  throw new ViolationError(`UI 子包有 ${findings.length} 处层内违规（明细见上）`)
}

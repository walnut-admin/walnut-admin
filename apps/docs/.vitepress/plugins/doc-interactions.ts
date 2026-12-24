import type { MarkdownRenderer } from 'vitepress'
import type { TermEntry } from '../data/terms.ts'
/**
 * doc-interactions：把现行文档的错误码 / 请求头 / 专业术语 / ADR 引用自动增强为全局组件。
 * 接入：`md.use(docInteractionsMarkdownPlugin)`（config）+ `registerDocInteractions(app)`（theme，见 components/index.ts）。
 * 规则：错误码 / 头 / 术语仅在「现行稳定内容」自动包；ADR 引用全站生效（含 archive/plans/reports/industry-research）。
 * 只处理 inline 的 text / code_inline：fence、code_block、图片 alt、已有链接、标题、原始 HTML 内跳过；
 * 长词优先；标题不处理（保护 VitePress 锚点 / TOC）；已知 90 码之外的五位数字不误包；ADR 映射每次构建实时读盘。
 * opt-out：`md.use(plugin, { disabled: true })`；或正文独立一行 `<!-- doc-interactions: off -->` → `on`（页面级/区段级）。
 * LINK: apps/docs/src/zh-CN/content/shared/sign.md · apps/docs/src/zh-CN/content/errors/index.md
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getErrorCode } from '../data/error-codes.ts'
import { getHeader, HEADERS } from '../data/headers.ts'
import { getAutoTermAliases } from '../data/terms.ts'

/** 现行稳定内容目录（content/ 下一级）；新增稳定章节时同步这里。 */
export const STABLE_CONTENT_DIRS = [
  'backend',
  'frontend',
  'shared',
  'flows',
  'errors',
  'testing',
  'monorepo',
  'dependencies',
  'start',
] as const

/** 不自动包错误码 / 术语 / 头的目录：冻结语料、过程记录、行业调研、路线图、ADR（ADR 的引用链接另行全站生效）。 */
export const EXCLUDED_CONTENT_DIRS = [
  'archive',
  'plans',
  'reports',
  'industry-research',
  'roadmap',
  'adr',
] as const

const STABLE_SET: ReadonlySet<string> = new Set(STABLE_CONTENT_DIRS)
const EXCLUDED_SET: ReadonlySet<string> = new Set(EXCLUDED_CONTENT_DIRS)
const VOID_TAGS: ReadonlySet<string> = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

export interface AdrRefInfo {
  code: string
  slug: string
  href: string
  title: string
  status?: string
}

const DEFAULT_ADR_DIR = fileURLToPath(new URL('../../src/zh-CN/content/adr', import.meta.url))

function cleanInlineMarkdown(value: string): string {
  return value
    .replaceAll('`', '')
    .replaceAll('**', '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 实时扫描 adr/NNNN-*.md：code → slug / title / Status。非编号页（index.md、已删的 zod-evaluation.md）不参与。 */
export function loadAdrRefs(adrDir: string = DEFAULT_ADR_DIR): ReadonlyMap<string, AdrRefInfo> {
  const result = new Map<string, AdrRefInfo>()
  const names = readdirSync(adrDir).filter((name) => /^\d{4}-.+\.md$/.test(name))
  for (const name of names.sort()) {
    const code = name.slice(0, 4)
    const slug = name.replace(/\.md$/, '')
    const source = readFileSync(path.join(adrDir, name), 'utf8')
    const heading = /^#[ \t]+(\S.*)$/m.exec(source)?.[1] ?? ''
    const title = cleanInlineMarkdown(heading.replace(/^ADR[- ]?\d{4}\s*[:：]\s*/i, '')) || slug
    const statusRaw = /^\*\*Status:\*\*[ \t]*(\S.*)$/m.exec(source)?.[1] ?? ''
    const status = statusRaw
      .replace(/[`*]/g, '')
      .replace(/[。；;]+$/, '')
      .trim()
    result.set(code, {
      code,
      slug,
      href: `/content/adr/${slug}`,
      title,
      ...(status ? { status } : {}),
    })
  }
  if (result.size === 0) throw new Error(`[doc-interactions] no numbered ADR found under ${adrDir}`)
  return result
}

interface MarkdownToken {
  type: string
  content: string
  children?: MarkdownToken[] | null
}

interface MarkdownState {
  tokens: MarkdownToken[]
  env?: Record<string, unknown>
  Token: new (type: string, tag: string, nesting: number) => MarkdownToken
}

interface MarkdownRuler {
  push: (name: string, fn: (state: MarkdownState) => void, after?: string) => void
}

export interface MarkdownItLike {
  core: { ruler: MarkdownRuler }
}

export interface DocInteractionsOptions {
  adrDir?: string
  /** 测试注入；生产留空即实时扫描 adrDir */
  adrRefs?: ReadonlyMap<string, AdrRefInfo>
  /** 整站关闭自动增强（显式手写组件仍可用） */
  disabled?: boolean
}

export const DOC_INTERACTIONS_PLUGIN_NAME = 'doc-interactions'

const TOGGLE_MARKER_RE = /<!--\s*doc-interactions:\s*(off|on)\s*-->/i

/** 相对 src 的路径 → 是否在现行稳定内容范围（errors / terms / headers 自动增强用） */
export function isStableContentPath(relativePath: string): boolean {
  const clean = relativePath.replaceAll('\\', '/').replace(/^\/+/, '')
  if (!clean.startsWith('content/')) return false
  const dir = clean.slice('content/'.length).split('/')[0] ?? ''
  return STABLE_SET.has(dir) && !EXCLUDED_SET.has(dir)
}

function resolveRelativePath(env: Record<string, unknown> | undefined): string {
  const raw =
    typeof env?.relativePath === 'string'
      ? env.relativePath
      : typeof env?.path === 'string'
        ? env.path
        : ''
  return raw
    .replaceAll('\\', '/')
    .replace(/^.*?src\/zh-CN\//, '')
    .replace(/^zh-CN\//, '')
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replaceAll("'", '&#39;')
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

interface HtmlMatch {
  start: number
  end: number
  html: string
  priority: number
}

function adrRefHtml(info: AdrRefInfo, label: string): string {
  const attrs = [
    `code="${escapeAttr(info.code)}"`,
    `label="${escapeAttr(label)}"`,
    `href="${escapeAttr(info.href)}"`,
    `title="${escapeAttr(info.title)}"`,
  ]
  if (info.status) attrs.push(`status="${escapeAttr(info.status)}"`)
  return `<WAdrRef ${attrs.join(' ')} />`
}

type ClusterPart = { kind: 'text'; value: string } | { kind: 'ref'; code: string; label: string }

/**
 * 解析 ADR 引用簇：`ADR 0055`、`ADR-0055`、并列 `ADR 0043 / 0044`、范围 `ADR 0054–0057`、
 * 以及混写 `ADR 0040/0042/0043–0046`。范围保留原文（不展开），只把起止两端链接（至少不破坏文字）；
 * 并列逐个链接。只链接磁盘上真实存在的编号。
 */
function buildAdrClusters(text: string, adrMap: ReadonlyMap<string, AdrRefInfo>): HtmlMatch[] {
  const out: HtmlMatch[] = []
  const primary = /(?<![A-Za-z0-9])ADR[ -]?(\d{4})(?!\d)/g
  for (let match = primary.exec(text); match !== null; match = primary.exec(text)) {
    const start = match.index
    const code = match[1] ?? ''
    const info = adrMap.get(code)
    if (!info) continue
    const parts: ClusterPart[] = [{ kind: 'ref', code, label: match[0] }]
    let cursor = primary.lastIndex
    let lastCode = code
    for (let step = 0; step < 40; step += 1) {
      const rest = text.slice(cursor)
      const enumMatch = /^\s*[/、,，和与及]\s*(\d{4})(?!\d)/.exec(rest)
      if (enumMatch) {
        const target = enumMatch[1] ?? ''
        if (!adrMap.has(target)) break
        const sep = enumMatch[0].slice(0, enumMatch[0].length - target.length)
        parts.push({ kind: 'text', value: sep }, { kind: 'ref', code: target, label: target })
        cursor += enumMatch[0].length
        lastCode = target
        continue
      }
      const rangeMatch = /^\s*[–—~～至-]\s*(\d{4})(?!\d)/.exec(rest)
      if (rangeMatch) {
        const target = rangeMatch[1] ?? ''
        if (!adrMap.has(target) || Number(target) <= Number(lastCode)) break
        const sep = rangeMatch[0].slice(0, rangeMatch[0].length - target.length)
        parts.push({ kind: 'text', value: sep }, { kind: 'ref', code: target, label: target })
        cursor += rangeMatch[0].length
        lastCode = target
        continue
      }
      break
    }
    let html = ''
    for (const part of parts) {
      if (part.kind === 'text') html += escapeHtml(part.value)
      else {
        const info = adrMap.get(part.code)
        if (info) html += adrRefHtml(info, part.label)
        else html += escapeHtml(part.label)
      }
    }
    out.push({ start, end: cursor, html, priority: 4 })
    primary.lastIndex = cursor
  }
  return out
}

const HEADER_NAMES = [...HEADERS].map((entry) => entry.name).sort((a, b) => b.length - a.length)
const HEADER_RE = new RegExp(
  `(?<![A-Za-z0-9_-])(?:${HEADER_NAMES.map(escapeRegex).join('|')})(?![A-Za-z0-9_-])`,
  'gi',
)

const PREFIX_TERMS = new Set(['sk1-', 'pk1-'])
const TERM_ALIAS_ROWS = getAutoTermAliases()
const ALIAS_TO_TERM = new Map<string, TermEntry>()
for (const row of TERM_ALIAS_ROWS) ALIAS_TO_TERM.set(row.alias, row.term)
const GENERAL_TERM_ALIASES = TERM_ALIAS_ROWS.map((row) => row.alias).filter(
  (alias) => !PREFIX_TERMS.has(alias),
)
const TERM_RE = new RegExp(
  `(?<![A-Za-z0-9_:/.-])(?:${GENERAL_TERM_ALIASES.map(escapeRegex).join('|')})(?![A-Za-z0-9_:/])`,
  'g',
)
/** `sk1-` / `pk1-` 是前缀：允许后面紧跟 kid（`v3.<sk1-kid>.<sig>`），只用前置边界。 */
const PREFIX_TERM_RE = /\b(sk1-|pk1-)/g
const ERROR_CODE_RE = /(?<!\d)(\d{5})(?!\d)/g

function urlRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'）)]+/g)) {
    ranges.push([match.index, match.index + match[0].length])
  }
  return ranges
}

function inUrl(ranges: ReadonlyArray<[number, number]>, start: number, end: number): boolean {
  return ranges.some(([from, to]) => start < to && end > from)
}

function termHtml(term: TermEntry, label: string, inCode: boolean): string {
  const attrs = [`term="${escapeAttr(term.id)}"`, `label="${escapeAttr(label)}"`]
  if (inCode) attrs.push('code="1"')
  return `<WTerm ${attrs.join(' ')} />`
}

/** 收集一个文本片段里的所有增强点，按「最早开始 → 最长 → 优先级」去重（不重叠）。 */
function collectMatches(
  text: string,
  adrMap: ReadonlyMap<string, AdrRefInfo>,
  stable: boolean,
  inCode: boolean,
): HtmlMatch[] {
  const raw: HtmlMatch[] = []
  if (stable) {
    for (const match of text.matchAll(ERROR_CODE_RE)) {
      const code = match[1] ?? ''
      if (!getErrorCode(code)) continue
      raw.push({
        start: match.index,
        end: match.index + code.length,
        html: `<WErrorCode code="${code}" />`,
        priority: 3,
      })
    }
    for (const match of text.matchAll(HEADER_RE)) {
      const header = getHeader(match[0])
      if (!header) continue
      raw.push({
        start: match.index,
        end: match.index + match[0].length,
        html: `<WHeader name="${escapeAttr(header.name)}" label="${escapeAttr(match[0])}" />`,
        priority: 2,
      })
    }
    for (const match of text.matchAll(TERM_RE)) {
      const term = ALIAS_TO_TERM.get(match[0])
      if (!term) continue
      raw.push({
        start: match.index,
        end: match.index + match[0].length,
        html: termHtml(term, match[0], inCode),
        priority: 1,
      })
    }
    for (const match of text.matchAll(PREFIX_TERM_RE)) {
      const alias = match[1] ?? ''
      const term = ALIAS_TO_TERM.get(alias)
      if (!term) continue
      raw.push({
        start: match.index,
        end: match.index + alias.length,
        html: termHtml(term, alias, inCode),
        priority: 1,
      })
    }
  }
  raw.push(...buildAdrClusters(text, adrMap))
  const urls = urlRanges(text)
  const candidates = raw
    .filter((item) => !inUrl(urls, item.start, item.end))
    .sort((a, b) => a.start - b.start || b.end - a.end || b.priority - a.priority)
  const out: HtmlMatch[] = []
  let lastEnd = -1
  for (const item of candidates) {
    if (item.start < lastEnd) continue
    out.push(item)
    lastEnd = item.end
  }
  return out
}

/** 统计 raw HTML 内联标签的嵌套变化：`<span>` +1、`</span>` -1、void / 自闭合 0。 */
function htmlDepthDelta(content: string): number {
  let delta = 0
  for (const match of content.matchAll(/<(\/?)([a-z][a-z0-9-]*)(?=[\s/>])([^>]*)>/gi)) {
    const closing = match[1] === '/'
    const name = (match[2] ?? '').toLowerCase()
    const selfClosing = /\/\s*>$/.test(match[0]) || VOID_TAGS.has(name)
    if (selfClosing) continue
    delta += closing ? -1 : 1
  }
  return delta
}

function makeTextToken(state: MarkdownState, content: string): MarkdownToken {
  const token = new state.Token('text', '', 0)
  token.content = content
  return token
}

function makeHtmlToken(state: MarkdownState, content: string): MarkdownToken {
  const token = new state.Token('html_inline', '', 0)
  token.content = content
  return token
}

function transformTextToken(
  state: MarkdownState,
  content: string,
  adrMap: ReadonlyMap<string, AdrRefInfo>,
  stable: boolean,
): MarkdownToken[] | undefined {
  const matches = collectMatches(content, adrMap, stable, false)
  if (matches.length === 0) return undefined
  const out: MarkdownToken[] = []
  let last = 0
  for (const match of matches) {
    if (match.start > last) out.push(makeTextToken(state, content.slice(last, match.start)))
    out.push(makeHtmlToken(state, match.html))
    last = match.end
  }
  if (last < content.length) out.push(makeTextToken(state, content.slice(last)))
  return out
}

function transformCodeToken(
  state: MarkdownState,
  content: string,
  adrMap: ReadonlyMap<string, AdrRefInfo>,
  stable: boolean,
): MarkdownToken | undefined {
  const matches = collectMatches(content, adrMap, stable, true)
  if (matches.length === 0) return undefined
  const whole =
    matches.length === 1 && matches[0]?.start === 0 && matches[0]?.end === content.length
  if (whole && matches[0]) return makeHtmlToken(state, matches[0].html)
  let html = '<code class="w-pop-code">'
  let last = 0
  for (const match of matches) {
    html += escapeHtml(content.slice(last, match.start)) + match.html
    last = match.end
  }
  html += `${escapeHtml(content.slice(last))}</code>`
  return makeHtmlToken(state, html)
}

function transformInline(
  state: MarkdownState,
  inline: MarkdownToken,
  adrMap: ReadonlyMap<string, AdrRefInfo>,
  stable: boolean,
): void {
  const children = inline.children
  if (!children || children.length === 0) return
  let linkDepth = 0
  let rawDepth = 0
  const next: MarkdownToken[] = []
  for (const child of children) {
    if (child.type === 'link_open') {
      linkDepth += 1
      next.push(child)
      continue
    }
    if (child.type === 'link_close') {
      linkDepth = Math.max(0, linkDepth - 1)
      next.push(child)
      continue
    }
    if (child.type === 'html_inline') {
      rawDepth = Math.max(0, rawDepth + htmlDepthDelta(child.content))
      next.push(child)
      continue
    }
    if (linkDepth === 0 && rawDepth === 0 && child.type === 'text') {
      const replaced = transformTextToken(state, child.content, adrMap, stable)
      if (replaced) {
        next.push(...replaced)
        continue
      }
    }
    if (linkDepth === 0 && rawDepth === 0 && child.type === 'code_inline') {
      const replaced = transformCodeToken(state, child.content, adrMap, stable)
      if (replaced) {
        next.push(replaced)
        continue
      }
    }
    next.push(child)
  }
  inline.children = next
}

/**
 * markdown-it 插件：`md.use(docInteractionsMarkdownPlugin)`（入参用 VitePress 的 MarkdownRenderer，
 * 与 md.use 的 PluginWithOptions<DocInteractionsOptions> 对齐；内部按结构类型操作 core.ruler）。
 * 规则挂在 inline 解析之后；渲染出的组件标签由 VitePress 当 Vue 模板编译（全局组件需先 registerDocInteractions）。
 */
export function docInteractionsMarkdownPlugin(
  md: MarkdownRenderer,
  options: DocInteractionsOptions = {},
): void {
  const adrMap = options.adrRefs ?? loadAdrRefs(options.adrDir ?? DEFAULT_ADR_DIR)
  const ruler = (md as unknown as MarkdownItLike).core.ruler
  ruler.push(DOC_INTERACTIONS_PLUGIN_NAME, (state) => {
    if (options.disabled === true) return
    const env = state.env ?? {}
    const stable = isStableContentPath(resolveRelativePath(env))
    let inHeading = false
    let enabled = true
    for (const token of state.tokens) {
      if (token.type === 'html_block') {
        const marker = TOGGLE_MARKER_RE.exec(token.content)
        if (marker) enabled = (marker[1] ?? '').toLowerCase() === 'on'
        continue
      }
      if (token.type === 'heading_open') {
        inHeading = true
        continue
      }
      if (token.type === 'heading_close') {
        inHeading = false
        continue
      }
      if (token.type !== 'inline' || inHeading || !enabled) continue
      transformInline(state, token, adrMap, stable)
    }
  })
}

export default docInteractionsMarkdownPlugin

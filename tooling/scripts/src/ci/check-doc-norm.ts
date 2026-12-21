/**
 * 文档站「规范」门禁：docType / 历史字眼 / 文字墙 / 巨表 / 页长 / 代码块 / 可达性 / plans 回潮。
 * 规则与阈值见 `apps/docs/src/zh-CN/content/start/{doc-types,contributing}.md`；本文件是机械执行面。
 * 现有 docs 门禁只查形态与真实性，这一条补「现行页不写历史 / 不砌墙 / 不返潮」。
 * 存量用 per-file baseline 棘轮：`actual > baseline` 判红，`actual < baseline` 只提示收紧；
 * `--report` 只读、`--write-baseline` 收紧。冻结区（adr/archive/research/review/report/plan）豁免内容规则。
 * 不判：内容真假、`lastVerified` 过期、该不该删页、会腐烂的计数（见 `apps/docs/AGENTS.md` 约定 8）。
 */

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

/** 中文内容根（仓库相对）；文档站其余目录不参与本门禁。 */
export const DOCS_ZH_ROOT = 'apps/docs/src/zh-CN'

/** 基线文件（仓库相对）。只在过渡期存在；清零后删除本文件与读取逻辑。 */
export const BASELINE_FILE = 'tooling/scripts/src/ci/doc-norm-baseline.json'

/** 13 类 docType。 */
export const DOC_TYPES = [
  'architecture',
  'reference',
  'flow',
  'error-code',
  'testing',
  'guide',
  'roadmap',
  'plan',
  'report',
  'review',
  'adr',
  'research',
  'archive',
] as const

export type DocType = (typeof DOC_TYPES)[number]

/** 现行类：历史词 / 文字墙 / 页长 / 代码块受检。 */
export const ACTIVE_TYPES: readonly DocType[] = [
  'architecture',
  'reference',
  'flow',
  'error-code',
  'testing',
  'guide',
  'roadmap',
]

/** 允许历史叙述（冻结 / 过程类）。 */
export const HISTORY_ALLOWED_TYPES: readonly DocType[] = [
  'adr',
  'research',
  'review',
  'report',
  'archive',
  'plan',
]

export type Stability = 'stable' | 'iterating' | 'frozen'

export const STABILITY_BY_DOC_TYPE: Record<DocType, Stability> = {
  architecture: 'stable',
  reference: 'iterating',
  flow: 'iterating',
  'error-code': 'iterating',
  testing: 'iterating',
  guide: 'iterating',
  roadmap: 'iterating',
  plan: 'iterating',
  report: 'frozen',
  review: 'frozen',
  adr: 'frozen',
  research: 'frozen',
  archive: 'frozen',
}

/**
 * 非经常改动的「稳定章节」：这些目录里的 `architecture` / `reference` 页默认按 stable 管理，
 * 历史词 / 过程词走硬门禁（不进 baseline、不接受 `history-ok`）。规则见 `content/start/doc-types.md`。
 */
export const STABLE_SECTIONS = [
  'content/monorepo/',
  'content/backend/',
  'content/frontend/',
  'content/shared/',
] as const

/** 稳定硬门禁覆盖的 docType（`testing` 章由 baseline 从 0 起算拦新增，不并入本硬闸）。 */
export const STABLE_SCOPE_TYPES: readonly DocType[] = ['architecture', 'reference']

/** 稳定页额外禁止的过程词（WIP / 未提交等）；普通现行页不套用。 */
export const STABLE_PROCESS_PATTERNS: readonly RegExp[] = [
  /\bWIP\b/gi,
  /未提交|未\s*push|待合并|未发布/g,
]

/** 基线里逐文件计数的规则键。 */
export const RULE_KEYS = [
  'frontmatter',
  'history',
  'paragraphWall',
  'tableCell',
  'tableRow',
  'pageSize',
  'codeBlock',
  'unreachable',
  'suppression',
] as const

export type RuleKey = (typeof RULE_KEYS)[number]

export type RuleCounts = Partial<Record<RuleKey, number>>

/** 阈值（非空白字符，除非另注）。改这里就是改门禁，同步改 `content/start/doc-types.md`。 */
export const LIMITS = {
  paragraph: 400,
  listItem: 400,
  tableCell: 250,
  tableRow: 500,
  pageLines: 800,
  pageChars: 20_000,
  codeBlockLines: 80,
  /** error-code / testing 可申请 sizeException，上限放宽到这里。 */
  exceptionPageChars: 30_000,
  exceptionPageLines: 1_200,
  /** plans/ 活跃计划上限（防回潮）。 */
  plansMax: 8,
} as const

/** 每页最多允许的 `history-ok` 豁免数；超过只提示（月度抽检），不判红。 */
export const SUPPRESSION_SOFT_LIMIT = 5

const H1_RE = /^#{1,6}\s/
const LIST_ITEM_RE = /^\s{0,3}(?:[-*+]|\d+[.)])\s+/
const TABLE_ROW_RE = /^\s*\|/
const BLOCKQUOTE_RE = /^\s{0,3}>/
const CONTAINER_RE = /^\s{0,3}:::/
const HTML_BLOCK_RE = /^\s{0,3}</
const THEMATIC_RE = /^\s{0,3}[-*_](?:\s*[-*_]){2,}\s*$/
const LINK_REF_DEF_RE = /^\s{0,3}\[[^\]]+\]:\s*\S+/
const INLINE_CODE_RE = /`+[^`]*`+/g
const LINK_TARGET_RE = /\]\([^)]*\)/g
const URL_RE = /https?:\/\/[^\s)>]+/g
const HTML_TAG_RE = /<\/?[a-z][^>]*>/gi

/** N2 历史字眼 / 日期串（保守优先，宁少勿多；误报用 `history-ok` 豁免）。 */
export const HISTORY_PATTERNS: readonly RegExp[] = [
  /Round\s*\d+/gi,
  /第\s*\d+\s*轮/g,
  /R\d+\s*(?:追记|收口|落地)/g,
  /20\d{2}[-/.年]\d{1,2}(?:[-/.月]\d{1,2})?/g,
  /此前|之前|曾经|曾|后来|当时|上一轮|本轮|本次|现已|旧版|旧实现|旧口径|追记|历史上|已废弃|已下线|已移除/g,
]

/** N8：ADR 索引只做登记表，不享受 ADR 的历史豁免。 */
const ADR_INDEX_PATTERNS: readonly RegExp[] = [
  /追记/g,
  /Round\s*\d+/gi,
  /R\d+\s*(?:追记|收口|落地)/g,
  /20\d{2}[-/.年]\d{1,2}(?:[-/.月]\d{1,2})?/g,
]

const SUPPRESS_RE = /^\s*<!--\s*doc-norm:\s*history-ok\b(.*?)-->\s*$/
const OWNER_SLUG_RE = /^[a-z][a-z0-9-]*$/
const DATE_ISO_RE = /^\d{4}-\d{2}-\d{2}$/

/** GFM 表格分隔行（逐格判断，不用一条会回溯的正则）。 */
export function isTableSeparator(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('|')) return false
  const cells = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|')
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell.trim()))
}

// ── 路径与类型 ────────────────────────────────────────────────────────────

const SECTION_TYPE: Record<string, DocType> = {
  adr: 'adr',
  archive: 'archive',
  'industry-research': 'research',
  review: 'review',
  reports: 'report',
  plans: 'plan',
  roadmap: 'roadmap',
  start: 'guide',
  flows: 'flow',
  errors: 'error-code',
  testing: 'testing',
  frontend: 'reference',
  backend: 'reference',
  monorepo: 'reference',
  shared: 'reference',
}

export function isSiteShell(relPath: string): boolean {
  const p = relPath.replace(/\\/g, '/')
  return p === 'index.md' || p === 'support.md' || p.startsWith('announcement/')
}

/** 路径默认 docType（`content/` 下按分区；legacy 三区按 archive；站点壳页 null）。 */
export function defaultDocType(relPath: string): DocType | null {
  const p = relPath.replace(/\\/g, '/')
  if (isSiteShell(p)) return null
  if (p.startsWith('component/') || p.startsWith('guide/') || p.startsWith('record/'))
    return 'archive'
  if (p === 'content/introduction.md' || p === 'content.md') return 'guide'
  const section = /^content\/([^/]+)\//.exec(p)?.[1]
  return section === undefined ? null : (SECTION_TYPE[section] ?? null)
}

export function isDocType(value: string): value is DocType {
  return (DOC_TYPES as readonly string[]).includes(value)
}

export function isActiveType(docType: DocType): boolean {
  return ACTIVE_TYPES.includes(docType)
}

export function isHistoryAllowed(docType: DocType): boolean {
  return HISTORY_ALLOWED_TYPES.includes(docType)
}

export function isStableSection(relPath: string): boolean {
  const p = relPath.replace(/\\/g, '/')
  return STABLE_SECTIONS.some((section) => p.startsWith(section))
}

/**
 * 稳定页 = 稳定章节里的 `architecture` / `reference` 页，且没有显式 `stability: iterating`。
 * 显式 iterating 是唯一出口（必须带 `stabilityReason`，由 N1 校验），退出硬门禁但仍受 baseline 约束。
 */
export function isStablePage(relPath: string, docType: DocType | null, fm: Frontmatter): boolean {
  if (docType === null || !STABLE_SCOPE_TYPES.includes(docType)) return false
  if (!isStableSection(relPath)) return false
  return (fm.data.stability ?? '').trim() !== 'iterating'
}

/** 有效 stability：稳定章节的 architecture / reference 默认 stable，其余按 docType 推导。 */
export function derivedStability(relPath: string, docType: DocType): Stability {
  if (isStableSection(relPath) && STABLE_SCOPE_TYPES.includes(docType)) return 'stable'
  return STABILITY_BY_DOC_TYPE[docType]
}

// ── frontmatter ──────────────────────────────────────────────────────────

export interface Frontmatter {
  /** 是否存在闭合的 `---` 块 */
  hasBlock: boolean
  /** 解析错误（缺闭合 / 非 `key: value` 行）；null 表示正常 */
  error: string | null
  data: Record<string, string>
  /** 正文第一行的 0-based 下标（无 frontmatter 时为 0） */
  bodyStart: number
}

/** 只解析扁平标量 YAML（`key: value`）—— 文档站的 frontmatter 约定只有标量，不引 YAML 依赖。 */
export function parseFrontmatter(text: string): Frontmatter {
  const lines = text.split(/\r?\n/)
  const empty: Frontmatter = { hasBlock: false, error: null, data: {}, bodyStart: 0 }
  if ((lines[0] ?? '').trim() !== '---') return empty
  let close = -1
  for (let i = 1; i < lines.length; i += 1) {
    if ((lines[i] ?? '').trim() === '---') {
      close = i
      break
    }
  }
  if (close < 0)
    return { hasBlock: false, error: 'frontmatter 没有闭合的 `---`', data: {}, bodyStart: 0 }

  const data: Record<string, string> = {}
  let error: string | null = null
  for (let i = 1; i < close; i += 1) {
    const raw = lines[i] ?? ''
    if (raw.trim() === '' || raw.trim().startsWith('#')) continue
    const colon = raw.indexOf(':')
    const key = colon > 0 ? raw.slice(0, colon) : ''
    if (colon <= 0 || !/^[a-z][\w-]*$/i.test(key)) {
      error ??= `frontmatter 第 ${i + 1} 行不是 \`key: value\` 标量：${raw.trim().slice(0, 40)}`
      continue
    }
    let value = raw.slice(colon + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    data[key] = value
  }
  return { hasBlock: true, error, data, bodyStart: close + 1 }
}

export function isValidIsoDate(value: string): boolean {
  if (!DATE_ISO_RE.test(value)) return false
  const [y, m, d] = value.split('-').map(Number) as [number, number, number]
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

// ── 通用文本清洗 ─────────────────────────────────────────────────────────

interface CodeBlock {
  startLine: number
  lines: number
}

/**
 * 把围栏代码块与 HTML 注释屏蔽成空行（保留行号），并记录代码块行数。
 * 返回后的 `masked` 与原文等长，可直接按行号定位。
 */
export function maskCodeAndComments(
  lines: readonly string[],
  bodyStart: number,
): { masked: string[]; codeBlocks: CodeBlock[] } {
  const masked = lines.map((raw, i) => (i < bodyStart ? '' : raw))
  const codeBlocks: CodeBlock[] = []
  let fence: { char: string; len: number; start: number } | null = null

  for (let i = bodyStart; i < lines.length; i += 1) {
    const raw = lines[i] ?? ''
    if (fence !== null) {
      const close = /^\s*(`{3,}|~{3,})\s*$/.exec(raw)
      masked[i] = ''
      if (close !== null) {
        const run = close[1] ?? ''
        if ((run[0] ?? '') === fence.char && run.length >= fence.len) {
          codeBlocks.push({ startLine: fence.start, lines: i - fence.start - 1 })
          fence = null
        }
      }
      continue
    }
    const open = /^\s*(`{3,}|~{3,})/.exec(raw)
    if (open !== null) {
      const run = open[1] ?? ''
      fence = { char: run[0] ?? '`', len: run.length, start: i }
      masked[i] = ''
      continue
    }
    masked[i] = raw
  }
  // 未闭合的围栏：按「到文件尾都是代码」处理，避免把代码里的历史词算进正文。
  if (fence !== null)
    codeBlocks.push({ startLine: fence.start, lines: lines.length - fence.start - 1 })

  // HTML 注释（跨行）：屏蔽内容但保留行号。
  let inComment = false
  for (let i = bodyStart; i < masked.length; i += 1) {
    let s = masked[i] ?? ''
    if (s === '') {
      if (inComment) masked[i] = ''
      continue
    }
    let result = ''
    let cursor = 0
    while (cursor < s.length) {
      if (inComment) {
        const end = s.indexOf('-->', cursor)
        if (end < 0) {
          cursor = s.length
          break
        }
        cursor = end + 3
        inComment = false
        continue
      }
      const start = s.indexOf('<!--', cursor)
      if (start < 0) {
        result += s.slice(cursor)
        break
      }
      result += s.slice(cursor, start)
      inComment = true
      cursor = start + 4
    }
    s = result
    masked[i] = s
  }

  return { masked, codeBlocks }
}

/** 去掉行内码 / 链接目标 / URL / HTML 标签，只留「正文」用于历史词与段落长度。 */
export function stripInline(text: string): string {
  return text
    .replace(INLINE_CODE_RE, '')
    .replace(LINK_TARGET_RE, ']')
    .replace(URL_RE, '')
    .replace(HTML_TAG_RE, '')
}

function countChars(text: string): number {
  return text.replace(/\s/g, '').length
}

export function countHistory(text: string): number {
  let count = 0
  for (const pattern of HISTORY_PATTERNS) {
    const matches = text.match(pattern)
    count += matches?.length ?? 0
  }
  return count
}

/** 稳定页硬门禁口径：历史 / 日期词 + WIP / 未提交等过程词。 */
export function countStableHistory(text: string): number {
  let count = countHistory(text)
  for (const pattern of STABLE_PROCESS_PATTERNS) {
    pattern.lastIndex = 0
    count += text.match(pattern)?.length ?? 0
  }
  return count
}

// ── 单文件分析 ───────────────────────────────────────────────────────────

export interface NormFinding {
  rule: RuleKey | 'adrIndex' | 'plans' | 'historyStable'
  line?: number
  message: string
}

export interface FileNormResult {
  /** 相对 `DOCS_ZH_ROOT` 的 posix 路径 */
  file: string
  docType: DocType | null
  siteShell: boolean
  /** 是否受稳定页历史词硬门禁约束 */
  stable: boolean
  /** 稳定页硬门禁命中数（不进 baseline；另计入 counts.history 便于报表） */
  stableHistory: number
  counts: RuleCounts
  findings: NormFinding[]
  suppressions: number
  chars: number
  lines: number
}

interface HistorySuppression {
  /** 被豁免的行（0-based） */
  suppressed: boolean[]
  invalidComments: number[]
}

function applyHistorySuppressions(
  rawLines: readonly string[],
  masked: readonly string[],
  bodyStart: number,
  codeBlocks: readonly CodeBlock[],
): HistorySuppression {
  const suppressed = rawLines.map(() => false)
  const invalidComments: number[] = []
  for (let i = bodyStart; i < rawLines.length; i += 1) {
    if ((masked[i] ?? '').trim() !== '') continue
    if (codeBlocks.some((b) => i > b.startLine && i <= b.startLine + b.lines)) continue
    const raw = rawLines[i] ?? ''
    const match = SUPPRESS_RE.exec(raw)
    if (match === null) continue
    const attrs = match[1] ?? ''
    const reason = /reason\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(attrs)
    const value = (reason?.[1] ?? reason?.[2] ?? '').trim()
    if (value.length < 4) {
      invalidComments.push(i + 1)
      continue
    }
    let j = i + 1
    while (j < rawLines.length && (rawLines[j] ?? '').trim() === '') j += 1
    while (j < rawLines.length && (rawLines[j] ?? '').trim() !== '') {
      suppressed[j] = true
      j += 1
    }
  }
  return { suppressed, invalidComments }
}

function stripForHistory(line: string): string {
  let s = line
  if (LINK_REF_DEF_RE.test(s)) return ''
  if (isTableSeparator(s)) return ''
  s = s.replace(INLINE_CODE_RE, '')
  s = s.replace(LINK_TARGET_RE, ']')
  s = s.replace(URL_RE, '')
  s = s.replace(HTML_TAG_RE, '')
  return s
}

function measureWalls(
  masked: readonly string[],
  bodyStart: number,
): { paragraphWall: number; tableCell: number; tableRow: number; findings: NormFinding[] } {
  const findings: NormFinding[] = []
  let paragraphWall = 0
  let tableCell = 0
  let tableRow = 0

  // 列表项 / 段落：按块累积；表格 / 标题 / 引用 / 容器 / 分隔线 / 代码（已屏蔽）/ 链接定义都不参与。
  let mode: 'prose' | 'list' | null = null
  let buffer: string[] = []
  let blockStart = 0

  const flush = (): void => {
    if (mode === null || buffer.length === 0) {
      mode = null
      buffer = []
      return
    }
    const text = stripInline(buffer.join(''))
    const length = countChars(text)
    const limit = mode === 'prose' ? LIMITS.paragraph : LIMITS.listItem
    if (length > limit) {
      paragraphWall += 1
      findings.push({
        rule: 'paragraphWall',
        line: blockStart + 1,
        message: `${mode === 'prose' ? '段落' : '列表项'} ${length} 字（上限 ${limit}）`,
      })
    }
    mode = null
    buffer = []
  }

  for (let i = bodyStart; i < masked.length; i += 1) {
    const raw = masked[i] ?? ''
    const trimmed = raw.trim()
    if (trimmed === '') {
      flush()
      continue
    }
    if (TABLE_ROW_RE.test(raw)) {
      flush()
      if (isTableSeparator(raw)) continue
      const cells = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|')
      for (const cell of cells) {
        const length = countChars(cell)
        if (length > LIMITS.tableCell) {
          tableCell += 1
          findings.push({
            rule: 'tableCell',
            line: i + 1,
            message: `表格单元格 ${length} 字（上限 ${LIMITS.tableCell}）`,
          })
        }
      }
      if (raw.length > LIMITS.tableRow) {
        tableRow += 1
        findings.push({
          rule: 'tableRow',
          line: i + 1,
          message: `表格行 ${raw.length} 字符（上限 ${LIMITS.tableRow}）`,
        })
      }
      continue
    }
    if (
      H1_RE.test(raw) ||
      BLOCKQUOTE_RE.test(raw) ||
      CONTAINER_RE.test(raw) ||
      HTML_BLOCK_RE.test(raw) ||
      THEMATIC_RE.test(raw) ||
      LINK_REF_DEF_RE.test(raw)
    ) {
      flush()
      continue
    }
    const listMatch = LIST_ITEM_RE.exec(raw)
    if (listMatch !== null) {
      flush()
      mode = 'list'
      buffer = [raw.slice(listMatch[0].length)]
      blockStart = i
      continue
    }
    // 4 空格缩进且不在列表里 ⇒ 缩进代码块，跳过。
    if (mode !== 'list' && /^(?: {4}|\t)/.test(raw)) {
      flush()
      continue
    }
    if (mode === 'list') {
      buffer.push(raw)
      continue
    }
    if (mode === null) {
      mode = 'prose'
      buffer = []
      blockStart = i
    }
    buffer.push(raw)
  }
  flush()

  return { paragraphWall, tableCell, tableRow, findings }
}

function analyzeFrontmatter(
  relPath: string,
  fm: Frontmatter,
  pathType: DocType | null,
): {
  docType: DocType | null
  findings: NormFinding[]
  frontmatterCount: number
} {
  const findings: NormFinding[] = []
  let count = 0
  const add = (message: string): void => {
    count += 1
    findings.push({ rule: 'frontmatter', message })
  }

  if (fm.error !== null) add(fm.error)
  const fmType = fm.data.docType
  let docType = pathType
  if (fmType !== undefined && fmType !== '') {
    if (isDocType(fmType)) docType = fmType
    else add(`docType 非法：\`${fmType}\`（允许 ${DOC_TYPES.join(' / ')}）`)
  }

  const activeOrPlan = docType !== null && (isActiveType(docType) || docType === 'plan')
  if (activeOrPlan) {
    // 现行页与 plan：docType + owner 必填（存量页由 baseline 承接）。
    if (!fm.hasBlock) {
      add('缺 frontmatter：现行页 / plan 必须写 `docType` 与 `owner`')
    } else {
      if (fmType === undefined || fmType === '') add('frontmatter 缺 `docType`')
      if ((fm.data.owner ?? '').trim() === '') add('frontmatter 缺 `owner`（区域 / 角色 slug）')
    }
  } else if (fm.hasBlock && fmType !== undefined && fmType !== '' && !isDocType(fmType)) {
    // 已在上面记过非法 docType，避免重复计数。
  }

  if (fm.hasBlock) {
    const owner = (fm.data.owner ?? '').trim()
    if (owner !== '' && !OWNER_SLUG_RE.test(owner)) {
      add(`owner 不是合法 slug：\`${owner}\`（小写字母 / 数字 / 连字符）`)
    }
    if (docType !== null) {
      const derived = derivedStability(relPath, docType)
      const stated = (fm.data.stability ?? '').trim()
      if (stated !== '') {
        if (stated !== 'stable' && stated !== 'iterating' && stated !== 'frozen') {
          add(`stability 非法：\`${stated}\`（stable / iterating / frozen）`)
        } else if (stated !== derived) {
          const reason = (fm.data.stabilityReason ?? '').trim()
          if (reason.length < 4)
            add(`stability=${stated} 与 docType 推导的 ${derived} 不一致，且缺 stabilityReason`)
        }
      }
      const lastVerified = (fm.data.lastVerified ?? '').trim()
      if (lastVerified !== '') {
        if (derived !== 'iterating')
          add(`\`lastVerified\` 只用于 iterating 类型（${docType} 是 ${derived}）`)
        else if (!isValidIsoDate(lastVerified))
          add(`lastVerified 不是合法日期：\`${lastVerified}\`（YYYY-MM-DD）`)
      }
      const sizeException = (fm.data.sizeException ?? '').trim()
      if (sizeException !== '') {
        if (sizeException !== 'true') add('sizeException 只能是 true（需要时配合 sizeReason）')
        else if (docType !== 'error-code' && docType !== 'testing') {
          add('sizeException 只允许 error-code / testing')
        } else if ((fm.data.sizeReason ?? '').trim().length < 4) {
          add('sizeException 必须同时写 sizeReason')
        }
      }
    } else {
      const lastVerified = (fm.data.lastVerified ?? '').trim()
      if (lastVerified !== '') add('无法确定 docType，不能使用 lastVerified')
    }
  }

  return { docType, findings, frontmatterCount: count }
}

/**
 * 分析一篇 markdown。纯函数：只吃路径与文本，便于单测直接喂 fixture。
 * `relPath` 相对 `apps/docs/src/zh-CN`。
 */
export function analyzeMarkdown(relPath: string, text: string): FileNormResult {
  const file = relPath.replace(/\\/g, '/')
  const rawLines = text.split(/\r?\n/)
  const chars = countChars(text)
  const lineCount = rawLines.length
  if (isSiteShell(file)) {
    return {
      file,
      docType: null,
      siteShell: true,
      stable: false,
      stableHistory: 0,
      counts: {},
      findings: [],
      suppressions: 0,
      chars,
      lines: lineCount,
    }
  }
  const fm = parseFrontmatter(text)
  const siteShell = isSiteShell(file)
  const pathType = defaultDocType(file)
  const fmResult = analyzeFrontmatter(file, fm, pathType)
  const docType = fmResult.docType
  const active = docType !== null && isActiveType(docType)
  const stablePage = isStablePage(file, docType, fm)
  const counts: RuleCounts = {}
  const findings: NormFinding[] = [...fmResult.findings]
  if (fmResult.frontmatterCount > 0) counts.frontmatter = fmResult.frontmatterCount
  let suppressions = 0
  let stableHistory = 0

  if (docType !== null && (active || docType === 'plan')) {
    if (siteShell) {
      // 壳页不参与（默认路径不会落到这里）
    } else if (active) {
      const { masked, codeBlocks } = maskCodeAndComments(rawLines, fm.bodyStart)
      if (stablePage) {
        // N10 稳定页硬门禁：历史 / 日期 / 过程词直接判红；不读 baseline、不认 history-ok。
        for (let i = fm.bodyStart; i < masked.length; i += 1) {
          const cleaned = stripForHistory(masked[i] ?? '')
          if (cleaned.trim() === '') continue
          const hit = countStableHistory(cleaned)
          if (hit === 0) continue
          stableHistory += hit
          findings.push({
            rule: 'historyStable',
            line: i + 1,
            message: `稳定页历史 / 过程字眼 ${hit} 处：${cleaned.trim().slice(0, 50)}`,
          })
        }
        for (let i = fm.bodyStart; i < rawLines.length; i += 1) {
          if (codeBlocks.some((b) => i > b.startLine && i <= b.startLine + b.lines)) continue
          if (!SUPPRESS_RE.test(rawLines[i] ?? '')) continue
          findings.push({
            rule: 'historyStable',
            line: i + 1,
            message:
              '稳定页不允许 `doc-norm: history-ok` 豁免：改写为现行事实，或把历史迁到 ADR / report / archive',
          })
        }
        if (stableHistory > 0) counts.history = stableHistory
      } else {
        const suppression = applyHistorySuppressions(rawLines, masked, fm.bodyStart, codeBlocks)
        if (suppression.invalidComments.length > 0) {
          counts.suppression = suppression.invalidComments.length
          for (const lineNo of suppression.invalidComments) {
            findings.push({
              rule: 'suppression',
              line: lineNo,
              message: '`doc-norm: history-ok` 缺 reason（≥4 字符）',
            })
          }
        }

        // N2 历史字眼
        let history = 0
        for (let i = fm.bodyStart; i < masked.length; i += 1) {
          const base = masked[i] ?? ''
          if (base.trim() === '') continue
          const cleaned = stripForHistory(base)
          if (cleaned.trim() === '') continue
          const hit = countHistory(cleaned)
          if (hit === 0) continue
          if (suppression.suppressed[i] === true) {
            suppressions += hit
            continue
          }
          history += hit
          findings.push({
            rule: 'history',
            line: i + 1,
            message: `历史字眼 ${hit} 处：${cleaned.trim().slice(0, 50)}`,
          })
        }
        if (history > 0) counts.history = history
      }

      // N3 / N4 段落墙、巨表
      const walls = measureWalls(masked, fm.bodyStart)
      if (walls.paragraphWall > 0) counts.paragraphWall = walls.paragraphWall
      if (walls.tableCell > 0) counts.tableCell = walls.tableCell
      if (walls.tableRow > 0) counts.tableRow = walls.tableRow
      findings.push(...walls.findings)

      // N6 代码块长度
      const longBlocks = codeBlocks.filter((b) => b.lines > LIMITS.codeBlockLines)
      if (longBlocks.length > 0) {
        counts.codeBlock = longBlocks.length
        for (const block of longBlocks) {
          findings.push({
            rule: 'codeBlock',
            line: block.startLine + 1,
            message: `代码块 ${block.lines} 行（上限 ${LIMITS.codeBlockLines}）`,
          })
        }
      }
    }

    // N5 页长（现行页与 plan 都看；plan 通常不大）
    if (!siteShell) {
      const exception =
        (docType === 'error-code' || docType === 'testing') &&
        fm.data.sizeException === 'true' &&
        (fm.data.sizeReason ?? '').trim().length >= 4
      const maxChars = exception ? LIMITS.exceptionPageChars : LIMITS.pageChars
      const maxLines = exception ? LIMITS.exceptionPageLines : LIMITS.pageLines
      if (chars > maxChars || lineCount > maxLines) {
        counts.pageSize = 1
        findings.push({
          rule: 'pageSize',
          message: `页面 ${lineCount} 行 / ${chars} 字（上限 ${maxLines} 行 / ${maxChars} 字）`,
        })
      }
    }
  }

  return {
    file,
    docType,
    siteShell,
    stable: stablePage,
    stableHistory,
    counts,
    findings,
    suppressions,
    chars,
    lines: lineCount,
  }
}

// ── 可达性（N7）──────────────────────────────────────────────────────────

export function siteKey(relPath: string): string {
  const p = relPath.replace(/\\/g, '/').replace(/\.md$/, '')
  if (p === 'index') return '/'
  if (p.endsWith('/index')) return `/${p.slice(0, -'/index'.length)}`
  return `/${p}`
}

export function normalizeLinkKey(fromRel: string, rawLink: string): string | null {
  let target = rawLink.trim()
  if (target === '' || target.startsWith('#')) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) return null
  target = target.replace(/[?#].*$/, '')
  if (target === '') return null
  let resolved: string
  if (target.startsWith('/')) {
    resolved = target
  } else {
    const fromDir = path.posix.dirname(`/${fromRel.replace(/\\/g, '/')}`)
    resolved = path.posix.resolve(fromDir, target)
  }
  resolved = path.posix.normalize(resolved).replace(/\/+$/, '')
  if (resolved === '' || resolved === '.') return '/'
  if (resolved.endsWith('/index')) resolved = resolved.slice(0, -'/index'.length)
  if (resolved.endsWith('.md')) resolved = resolved.slice(0, -3)
  return resolved === '' ? '/' : resolved
}

/** 从 markdown 提取内部链接目标（去重、排序，保证确定性）。 */
export function extractLinkTargets(fromRel: string, text: string): string[] {
  const out = new Set<string>()
  // 行内链接 / 图片；图片不算可达性入口。
  const inlineRe = /(!?)\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g
  let match = inlineRe.exec(text)
  while (match !== null) {
    if (match[1] !== '!') {
      const key = normalizeLinkKey(fromRel, match[2] ?? '')
      if (key !== null) out.add(key)
    }
    match = inlineRe.exec(text)
  }
  // 引用式链接定义：`[label]: target`
  const refRe = /^\s{0,3}\[[^\]]+\]:\s*(\S+)/gm
  match = refRe.exec(text)
  while (match !== null) {
    const key = normalizeLinkKey(fromRel, match[1] ?? '')
    if (key !== null) out.add(key)
    match = refRe.exec(text)
  }
  return [...out].sort()
}

/** 从 VitePress 配置里抽 `link: '...'`（nav + sidebar 都算入口）。 */
export function configLinksOf(configText: string): string[] {
  const out = new Set<string>()
  const re = /\blink:\s*['"]([^'"]+)['"]/g
  let match = re.exec(configText)
  while (match !== null) {
    const link = match[1] ?? ''
    if (link.startsWith('/')) out.add(link)
    match = re.exec(configText)
  }
  return [...out].sort()
}

export interface ReachabilityResult {
  reachable: Set<string>
  unreachable: string[]
  orphanKeys: string[]
}

/**
 * 从配置链接（sidebar/nav）出发，沿 markdown 内部链接 BFS。
 * 站点壳页（首页 / support / announcement）不要求可达。
 */
export function computeReachability(
  files: readonly string[],
  readText: (relPath: string) => string,
  configText: string,
): ReachabilityResult {
  const keyToFiles = new Map<string, string[]>()
  for (const file of files) {
    const key = siteKey(file)
    const list = keyToFiles.get(key) ?? []
    list.push(file)
    keyToFiles.set(key, list)
  }
  const queue: string[] = []
  const seen = new Set<string>()
  for (const link of configLinksOf(configText)) {
    const key = normalizeLinkKey('index.md', link)
    if (key === null || seen.has(key)) continue
    seen.add(key)
    queue.push(key)
  }
  const reachable = new Set<string>()
  while (queue.length > 0) {
    const key = queue.shift() as string
    const matched = keyToFiles.get(key) ?? []
    for (const file of matched) {
      if (reachable.has(file)) continue
      reachable.add(file)
      for (const link of extractLinkTargets(file, readText(file))) {
        if (seen.has(link)) continue
        if (!keyToFiles.has(link)) continue
        seen.add(link)
        queue.push(link)
      }
    }
  }
  const unreachable = files.filter((file) => !isSiteShell(file) && !reachable.has(file)).sort()
  return { reachable, unreachable, orphanKeys: [] }
}

// ── N8 ADR 索引 / N9 plans ────────────────────────────────────────────────

function stripFencedAndComments(text: string): string {
  const lines = text.split(/\r?\n/)
  const { masked } = maskCodeAndComments(lines, 0)
  return masked.join('\n')
}

/** N8：`content/adr/index.md` 只能是登记表（形态说明 + 表 + 一行部分取代备注）。 */
export function adrIndexFindings(text: string): string[] {
  // 与 N2 同口径：链接目标 / 行内码 / URL 不算「正文里的日期」。
  const stripped = stripFencedAndComments(text)
    .split('\n')
    .map((line) => stripForHistory(line))
    .join('\n')
  const hits: string[] = []
  for (const pattern of ADR_INDEX_PATTERNS) {
    pattern.lastIndex = 0
    const matches = stripped.match(pattern)
    if (matches !== null) hits.push(...matches)
  }
  return hits
}

export interface PlansResult {
  planFiles: string[]
  violations: string[]
}

/** N9：plans 活跃 ≤8、每个计划都在 index 里被链接、index 的 `/content/plans/` 链接都存在。 */
export function checkPlans(
  files: readonly string[],
  readText: (relPath: string) => string,
): PlansResult {
  const violations: string[] = []
  const plans = files
    .filter(
      (f) => f.startsWith('content/plans/') && f.endsWith('.md') && f !== 'content/plans/index.md',
    )
    .filter((f) => {
      // 旧 URL 指针（`docType: archive`）不计入活跃计划；活跃计划 = docType 为 plan（显式或路径默认）。
      const fmType = parseFrontmatter(readText(f)).data.docType
      return fmType === undefined || fmType === '' || fmType === 'plan'
    })
    .sort()
  if (plans.length > LIMITS.plansMax) {
    violations.push(
      `content/plans/ 有 ${plans.length} 篇活跃计划（上限 ${LIMITS.plansMax}）—— 完成即删（Git 历史即归档）或压成 archive 摘要。`,
    )
  }
  const indexFile = 'content/plans/index.md'
  const indexText = files.includes(indexFile) ? readText(indexFile) : ''
  const linked = new Set(extractLinkTargets(indexFile, indexText))
  for (const plan of plans) {
    if (!linked.has(siteKey(plan)))
      violations.push(`${plan} 未被 plans/index.md 链接（活跃计划必须登记）`)
  }
  const known = new Set(files.map((f) => siteKey(f)))
  for (const target of linked) {
    if (target.startsWith('/content/plans/') && target !== '/content/plans' && !known.has(target)) {
      violations.push(`plans/index.md 链接指向不存在的计划：${target}`)
    }
  }
  return { planFiles: plans, violations }
}

// ── baseline ─────────────────────────────────────────────────────────────

export interface BaselineFile {
  version: number
  note?: string
  files: Record<string, RuleCounts>
}

export interface BaselineDiffItem {
  file: string
  rule: RuleKey
  actual: number
  baseline: number
}

export interface BaselineDiff {
  added: BaselineDiffItem[]
  stale: BaselineDiffItem[]
  obsoleteFiles: string[]
}

/** 只许升红（实际 > 基线）；实际 < 基线只记 stale，不阻断。 */
export function diffBaseline(
  actual: ReadonlyMap<string, RuleCounts>,
  baseline: BaselineFile,
): BaselineDiff {
  const added: BaselineDiffItem[] = []
  const stale: BaselineDiffItem[] = []
  const files = [...new Set([...actual.keys(), ...Object.keys(baseline.files)])].sort()
  for (const file of files) {
    const a = actual.get(file) ?? {}
    const b = baseline.files[file] ?? {}
    for (const rule of RULE_KEYS) {
      const ac = a[rule] ?? 0
      const bc = b[rule] ?? 0
      if (ac > bc) added.push({ file, rule, actual: ac, baseline: bc })
      else if (ac < bc) stale.push({ file, rule, actual: ac, baseline: bc })
    }
  }
  const obsoleteFiles = Object.keys(baseline.files)
    .filter((f) => !actual.has(f))
    .sort()
  return { added, stale, obsoleteFiles }
}

export function emptyBaseline(): BaselineFile {
  return {
    version: 1,
    note: '文档规范过渡基线：只挡新增违规（稳定页历史词走硬门禁，不在此豁免）；收紧用 `pnpm walnut lint:doc-norm --write-baseline`。',
    files: {},
  }
}

export function serializeBaseline(actual: ReadonlyMap<string, RuleCounts>): string {
  const files: Record<string, RuleCounts> = {}
  for (const file of [...actual.keys()].sort()) {
    const counts = actual.get(file) ?? {}
    const ordered: RuleCounts = {}
    let any = false
    for (const rule of RULE_KEYS) {
      const n = counts[rule] ?? 0
      if (n > 0) {
        ordered[rule] = n
        any = true
      }
    }
    if (any) files[file] = ordered
  }
  const baseline: BaselineFile = { ...emptyBaseline(), files }
  return `${JSON.stringify(baseline, null, 2)}\n`
}

// ── 扫描与主流程 ─────────────────────────────────────────────────────────

export function listDocsFiles(): string[] {
  const root = path.join(REPO_ROOT, DOCS_ZH_ROOT)
  if (!fs.existsSync(root)) throw new PreconditionError(`找不到文档内容目录：${DOCS_ZH_ROOT}`)
  const files: string[] = []
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && entry.name.endsWith('.md')) {
        files.push(path.relative(root, full).replace(/\\/g, '/'))
      }
    }
  }
  walk(root)
  return files.sort()
}

export interface DocNormRun {
  results: FileNormResult[]
  actual: Map<string, RuleCounts>
  unreachable: string[]
  adrIndexHits: string[]
  plans: PlansResult
  activeCount: number
  frozenCount: number
  shellCount: number
  /** 受稳定页历史词硬门禁约束的页数 */
  stableCount: number
  /** 稳定章节里显式 `stability: iterating`（退出硬门禁）的页数 */
  stableOptOutCount: number
  stableHistory: number
}

export function runDocNorm(
  files: readonly string[] = listDocsFiles(),
  readText: (relPath: string) => string = (relPath) =>
    fs.readFileSync(path.join(REPO_ROOT, DOCS_ZH_ROOT, relPath), 'utf8'),
  configText: string = fs.readFileSync(
    path.join(REPO_ROOT, 'apps/docs/.vitepress/config/zh.ts'),
    'utf8',
  ),
): DocNormRun {
  const results = files.map((file) => analyzeMarkdown(file, readText(file)))
  const reach = computeReachability(files, readText, configText)

  const actual = new Map<string, RuleCounts>()
  for (const result of results) {
    const counts: RuleCounts = { ...result.counts }
    if (reach.unreachable.includes(result.file)) counts.unreachable = 1
    actual.set(result.file, counts)
  }

  const adrIndexHits = files.includes('content/adr/index.md')
    ? adrIndexFindings(readText('content/adr/index.md'))
    : []
  const plans = checkPlans(files, readText)

  return {
    results,
    actual,
    unreachable: reach.unreachable,
    adrIndexHits,
    plans,
    activeCount: results.filter((r) => r.docType !== null && isActiveType(r.docType)).length,
    frozenCount: results.filter(
      (r) => r.docType !== null && !isActiveType(r.docType) && r.docType !== 'plan',
    ).length,
    shellCount: results.filter((r) => r.siteShell).length,
    stableCount: results.filter((r) => r.stable).length,
    stableOptOutCount: results.filter(
      (r) =>
        isStableSection(r.file) &&
        r.docType !== null &&
        STABLE_SCOPE_TYPES.includes(r.docType) &&
        !r.stable,
    ).length,
    stableHistory: results.reduce((sum, r) => sum + r.stableHistory, 0),
  }
}

function loadBaseline(): BaselineFile {
  const full = path.join(REPO_ROOT, BASELINE_FILE)
  if (!fs.existsSync(full)) return emptyBaseline()
  try {
    const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as BaselineFile
    if (parsed.version !== 1 || typeof parsed.files !== 'object' || parsed.files === null) {
      throw new Error('version 必须为 1 且 files 为对象')
    }
    return parsed
  } catch (error) {
    throw new PreconditionError(
      `基线文件无法解析（${BASELINE_FILE}）：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

function totalsOf(actual: ReadonlyMap<string, RuleCounts>): Record<RuleKey, number> {
  const totals = Object.fromEntries(RULE_KEYS.map((k) => [k, 0])) as Record<RuleKey, number>
  for (const counts of actual.values()) {
    for (const rule of RULE_KEYS) totals[rule] += counts[rule] ?? 0
  }
  return totals
}

function topFiles(
  actual: ReadonlyMap<string, RuleCounts>,
  rule: RuleKey,
  n: number,
): Array<[string, number]> {
  return [...actual.entries()]
    .map(([file, counts]): [string, number] => [file, counts[rule] ?? 0])
    .filter(([, value]) => value > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n)
}

function printReport(run: DocNormRun, baseline: BaselineFile): void {
  const totals = totalsOf(run.actual)
  out(`文档规范报告（只读）`)
  out(
    `  现行页 ${run.activeCount} 篇 ｜ 冻结 / 过程页 ${run.frozenCount} 篇 ｜ 站点壳页 ${run.shellCount} 篇 ｜ 扫描 ${run.results.length} 篇`,
  )
  out(
    `  N10 稳定页硬门禁（monorepo/backend/frontend/shared 的 architecture/reference 默认 stable；不认 baseline / history-ok）：稳定页 ${run.stableCount} 篇，命中 ${run.stableHistory} 处 ｜ 显式 iterating ${run.stableOptOutCount} 篇`,
  )
  out('')
  out('  规则读数（现行页；baseline 棘轮计数）：')
  const labels: Record<RuleKey, string> = {
    frontmatter: 'N1 frontmatter 契约',
    history: 'N2 历史字眼 / 日期串',
    paragraphWall: 'N3 段落 / 列表项墙',
    tableCell: 'N4 表格大单元格',
    tableRow: 'N4 表格宽行',
    pageSize: 'N5 页长超限',
    codeBlock: 'N6 代码块超长',
    unreachable: 'N7 不可达页面',
    suppression: 'history-ok 豁免无 reason',
  }
  for (const rule of RULE_KEYS) {
    out(`  ${String(totals[rule]).padStart(5)}  ${labels[rule]}`)
  }
  out('')

  const focus: RuleKey[] = [
    'history',
    'paragraphWall',
    'tableCell',
    'tableRow',
    'pageSize',
    'codeBlock',
    'frontmatter',
  ]
  for (const rule of focus) {
    const top = topFiles(run.actual, rule, 5)
    if (top.length === 0) continue
    out(`  ${labels[rule]} Top ${top.length}：`)
    for (const [file, value] of top) out(`    ${String(value).padStart(4)}  ${file}`)
  }
  out('')

  const missingFm = run.results.filter(
    (r) =>
      r.docType !== null &&
      (isActiveType(r.docType) || r.docType === 'plan') &&
      (r.counts.frontmatter ?? 0) > 0,
  )
  out(
    `  缺 / 不合规 frontmatter 的现行页与 plan：${missingFm.length} 篇（存量由 baseline 承接，新页必填）`,
  )
  const iterating = run.results.filter(
    (r) => r.docType !== null && !r.stable && isActiveType(r.docType),
  )
  const verified = iterating.filter((r) => readLastVerified(r.file) !== null)
  out(
    `  iterating 页 ${iterating.length} 篇，其中带 lastVerified ${verified.length} 篇（仅报表，不做内容门禁）`,
  )
  out(`  history-ok 豁免：${run.results.reduce((sum, r) => sum + r.suppressions, 0)} 处命中被抑制`)
  const stableHits = run.results
    .filter((r) => r.stable && r.stableHistory > 0)
    .sort((a, b) => b.stableHistory - a.stableHistory || a.file.localeCompare(b.file))
  if (stableHits.length > 0) {
    out(`  N10 稳定页命中（${stableHits.length} 篇，硬红）：`)
    for (const r of stableHits.slice(0, 15))
      out(`    ${String(r.stableHistory).padStart(4)}  ${r.file}`)
  }
  if (run.unreachable.length > 0) {
    out(`  N7 不可达页面（${run.unreachable.length}）：`)
    for (const f of run.unreachable) out(`    - ${f}`)
  } else {
    out('  N7 可达性：无孤儿页')
  }
  out(
    `  N8 adr/index.md：${run.adrIndexHits.length === 0 ? '仅登记表' : `命中 ${run.adrIndexHits.length} 处（${run.adrIndexHits.slice(0, 5).join(' / ')}）`}`,
  )
  out(
    `  N9 plans/：${run.plans.planFiles.length} 篇活跃计划（上限 ${LIMITS.plansMax}），${run.plans.violations.length === 0 ? '索引对齐' : `${run.plans.violations.length} 处违规`}`,
  )
  for (const v of run.plans.violations) out(`    - ${v}`)

  const diff = diffBaseline(run.actual, baseline)
  out('')
  out(
    `  baseline：新增违规 ${diff.added.length} 项 ｜ 可收紧 ${diff.stale.length} 项 ｜ 过期文件 ${diff.obsoleteFiles.length} 个`,
  )
  for (const item of diff.stale.slice(0, 10)) {
    out(`    可收紧 ${item.file} [${item.rule}] ${item.baseline} → ${item.actual}`)
  }
  if (diff.added.length > 0) {
    out('  新增违规（默认运行会判红）：')
    for (const item of diff.added.slice(0, 20)) {
      out(`    ✗ ${item.file} [${item.rule}] ${item.actual} > 基线 ${item.baseline}`)
    }
  }
  out('')
  out('报告模式不判红；硬闸用 `pnpm walnut lint:doc-norm`（或 `--report` 产基线后收紧）。')
}

function readLastVerified(relPath: string): string | null {
  try {
    const text = fs.readFileSync(path.join(REPO_ROOT, DOCS_ZH_ROOT, relPath), 'utf8')
    const value = (parseFrontmatter(text).data.lastVerified ?? '').trim()
    return value === '' ? null : value
  } catch {
    return null
  }
}

export function main(): void {
  const args = process.argv.slice(2)
  const report = args.includes('--report')
  const writeBaseline = args.includes('--write-baseline')
  if (report && writeBaseline)
    throw new PreconditionError('--report 与 --write-baseline 不能同时使用')

  const run = runDocNorm()

  if (report) {
    printReport(run, loadBaseline())
    return
  }

  if (writeBaseline) {
    const target = path.join(REPO_ROOT, BASELINE_FILE)
    fs.writeFileSync(target, serializeBaseline(run.actual), 'utf8')
    const totals = totalsOf(run.actual)
    const covered = [...run.actual.values()].filter((c) =>
      Object.values(c).some((v) => (v ?? 0) > 0),
    ).length
    out(`已写入基线：${BASELINE_FILE}`)
    out(`  覆盖 ${covered} 个文件；合计 ${Object.values(totals).reduce((a, b) => a + b, 0)} 项。`)
    return
  }

  const baseline = loadBaseline()
  out(
    `文档规范校验：受检现行页 ${run.activeCount} 篇（另有冻结 / 过程页 ${run.frozenCount} 篇、壳页 ${run.shellCount} 篇）`,
  )
  const hardFailures: string[] = []
  if (run.adrIndexHits.length > 0) {
    hardFailures.push(
      `N8 content/adr/index.md 出现追记 / 轮次 / 日期（${run.adrIndexHits.length} 处）：${run.adrIndexHits.slice(0, 6).join(' / ')}`,
    )
  }
  for (const v of run.plans.violations) hardFailures.push(`N9 ${v}`)
  const invalid = run.results.filter((r) => (r.counts.suppression ?? 0) > 0)
  for (const r of invalid) {
    hardFailures.push(`N2 ${r.file} 的 history-ok 注释缺 reason（${r.counts.suppression} 处）`)
  }
  // N10 稳定页历史词硬门禁：不吃 baseline、不吃 history-ok，出现即红。
  const stableFindings = run.results.flatMap((r) =>
    r.findings.filter((f) => f.rule === 'historyStable').map((f) => ({ file: r.file, ...f })),
  )
  for (const f of stableFindings.slice(0, 40)) {
    hardFailures.push(`N10 ${f.file}${f.line !== undefined ? `:${f.line}` : ''} ${f.message}`)
  }
  if (stableFindings.length > 40) {
    hardFailures.push(
      `N10 另有 ${stableFindings.length - 40} 处稳定页命中未列出；跑 \`pnpm walnut lint:doc-norm --report\` 看全量`,
    )
  }

  const diff = diffBaseline(run.actual, baseline)
  if (diff.added.length > 0) {
    for (const item of diff.added) {
      lineErr(
        'violation',
        `${item.file}  [${item.rule}] 实际 ${item.actual} > 基线 ${item.baseline}`,
      )
    }
  }
  if (hardFailures.length > 0) {
    for (const message of hardFailures) lineErr('violation', message)
  }
  if (diff.added.length > 0 || hardFailures.length > 0) {
    err('')
    err(
      '处置：现行页去历史化 / 拆墙 / 拆页；历史与证据放 ADR、report、archive。稳定页（N10）必须改写或显式迁 iterating；历史词不进 baseline。规则见 `apps/docs/src/zh-CN/content/start/contributing.md`。',
    )
    throw new ViolationError(
      `文档规范校验失败：新增违规 ${diff.added.length} 项，硬规则 ${hardFailures.length} 项（明细见上）`,
    )
  }

  line('ok', '无新增违规（baseline 棘轮通过）')
  if (diff.stale.length > 0 || diff.obsoleteFiles.length > 0) {
    out(
      `  基线可收紧：${diff.stale.length} 项计数低于基线${diff.obsoleteFiles.length > 0 ? `、${diff.obsoleteFiles.length} 个文件已不在` : ''}；改好后跑 \`pnpm walnut lint:doc-norm --write-baseline\`。`,
    )
  }
  out(
    '  报告：`pnpm walnut lint:doc-norm --report`；收紧基线：`pnpm walnut lint:doc-norm --write-baseline`。',
  )
}

/** 供单测构造配置文本的最小 helper（与真实 zh.ts 的 link 写法一致）。 */
export function fixtureConfig(links: readonly string[]): string {
  return links.map((link) => `{ text: 'x', link: '${link}' }`).join('\n')
}

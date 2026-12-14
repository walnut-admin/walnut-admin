/**
 * 本地规则：注释里不许有 emoji（纯文字），三个预设共用。
 *
 * emoji 在非 UTF-8 代码页的终端里必然乱码（Windows 中文环境实测中文正常、emoji 坏），
 * 且会污染 diff / 日志、无法检索；没有任何东西在查它，所以必须机器守。
 *
 * 只查注释、不查字符串（CLI 图标与用例里的逐字断言是刻意收窄）；只收真正的 emoji 区
 * 与变体选择符 / 零宽连接符 —— `→` / `⇒` / `≤` / `·` 等排版符号不算 emoji。
 * 规则可自动修复（删掉 emoji 并吃掉一个空格）。
 */
import type { Rule } from 'eslint'

/**
 * emoji 判定面：手写 Unicode 区块（见 `EMOJI_RUN`），刻意不用 `\p{Extended_Pictographic}` ——
 * 后者把 `↔` 这类排版箭头也算 emoji，会大面积误报。
 * 同一份区块也用在 `pnpm lint:emoji` 的跨文件门禁（`tooling/scripts/src/lib/emoji-ranges.ts`），
 * 改一边要改另一边，两边用例钉住同一份语料。
 * 变体选择符 / 零宽连接符有意放进字符类：只匹配图形字符会漏掉「emoji 形态」那一位；
 * 因此豁免 `no-misleading-character-class`（与 `regexp/prefer-character-class` 冲突，取字符类）。
 * 示例字符不要写进注释，否则会被本规则自己命中。
 */

// 注：`eslint-disable-next-line` 必须贴着**正则字面量那一行**（不是 `const` 那一行）——
// oxfmt 会把字面量换行到下一行，写在 `const` 上方会让指令落空（格式化后实测）。
/** 匹配 emoji 串（含紧跟的一个空格），用于自动修复；豁免理由同上 */
const EMOJI_RUN =
  // eslint-disable-next-line no-misleading-character-class -- 同上
  /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{23E9}-\u{23FA}\uFE0F\u200D]+ ?/gu

/**
 * **不是 emoji 的排版符号**：版权、注册商标、商标。
 *
 * 它们**落在 `\p{Extended_Pictographic}` 里**（Unicode 把版权符号也标成了带 Emoji 属性的字符，
 * 配上变体选择符确实能当 emoji 用），但在本仓的用法是**法律声明**那一类。实测代价：规则第一版
 * 把它们当 emoji 删掉了 —— `apps/admin/src/store/types.d.ts` 的 JSDoc `@default Copyright © …`
 * 被改，**随仓库提交的生成物** `.vscode/settings-dev.schema.json` 随之漂移。这三个符号在终端里
 * 显示正常、也从不乱码，所以直接豁免，而不是靠 `eslint-disable` 到处兜。
 */
const NOT_EMOJI = /^[\u00A9\u00AE\u2122\s]+$/u

/** 命中的片段里剔除「纯排版符号」的那些 */
function realHits(raw: string): RegExpMatchArray[] {
  return [...raw.matchAll(EMOJI_RUN)].filter((m) => !NOT_EMOJI.test(m[0]))
}

/** 报错时把命中的字符列出来（最多 3 个），便于定位 */
function describe(matches: readonly string[]): string {
  return [...new Set(matches.map((m) => m.trim()))].slice(0, 3).join(' ')
}

const noEmojiInComments: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    fixable: 'code',
    docs: {
      description: 'Disallow emoji in comments (plain text only)',
    },
    schema: [],
    messages: {
      emoji:
        '注释里不许用 emoji（纯文字）：{{chars}}。它们在非 UTF-8 代码页的终端里会显示成乱码，也会污染 diff 与日志；排版符号（→ ⇒ ≤）不受影响。',
    },
  },

  create(context) {
    const sourceCode = context.sourceCode

    return {
      Program() {
        for (const comment of sourceCode.getAllComments()) {
          // 用**原文**（含 `//` / `/* */` / `#` 这些定界符）来算范围，修起来与语言无关
          const raw = sourceCode.getText(comment as never)
          const base = comment.range?.[0] ?? 0
          const hits = realHits(raw).map((m) => m[0])
          if (hits.length === 0) continue

          context.report({
            loc: comment.loc as never,
            messageId: 'emoji',
            data: { chars: describe(hits) },
            fix: (fixer) => {
              const ranges: [number, number][] = []
              for (const m of realHits(raw)) {
                const start = m.index ?? 0
                // `EMOJI_RUN` 已经吃掉一个**尾随**空格；没有尾随空格时（emoji 在行尾）改吃一个**前导**
                // 空格 —— 否则修复会留下一串多余空格，等于换了个形态的脏。
                const from = m[0].endsWith(' ') || raw[start - 1] !== ' ' ? start : start - 1
                ranges.push([base + from, base + start + m[0].length])
              }
              return ranges.map(([f, t]) => fixer.removeRange([f, t]))
            },
          })
        }
      },
    }
  },
}

/** 不算临时信息的区段：稳定链接、版权年份与登记元数据（先遮掉再匹配，索引保持不变） */
const MASKED_PATTERNS: RegExp[] = [
  /https?:\/\/[^\s"'`）)，。；]+/g,
  /apps\/docs\/src\/zh-CN\/content\/[\w./#?=&%-]+/g,
  // 版权年份：© 2020、Copyright 2020、© 2020-2024、© 2020-present
  /(?:©|\(c\)|Copyright)\s*20\d{2}(?:\s*[-–—]\s*(?:20\d{2}|present))?/gi,
  // dependency-exceptions.yaml 例外登记元数据（机器读取，security:reconcile 校验复核期限）：
  // `review-by: YYYY-MM-DD` 是结构化字段，不是叙述性的实施日期
  /\breview-by\s*[:：]\s*\d{4}-\d{2}-\d{2}\b/g,
]

/** 把稳定链接与版权年份替换成等长空格：后续正则的索引保持不变 */
function maskNonTemporary(raw: string): string {
  let masked = raw
  for (const pattern of MASKED_PATTERNS) {
    masked = masked.replace(pattern, (match) => ' '.repeat(match.length))
  }
  return masked
}

/**
 * 临时信息判定表。
 *
 * 每条都收窄过误报面：`P2P` 因前后都是单词字符不命中；`P` + 两位数留给百分位指标；
 * 裸年份只认本世纪前三十年（RSA 位数这类技术数值不算年份）。
 */
const TEMPORARY_PATTERNS: { pattern: RegExp; label: string }[] = [
  // 优先级标签（P + 数字）：P2P 不命中，P95/P99 留给延迟百分位
  { pattern: /\bP(?:\d|[1-4]\d)\b/g, label: '优先级标签' },
  { pattern: /AUTHZ-\d+/g, label: '安全审查编号' },
  // 决策编号（D + 数字）：前后是单词字符时不算
  { pattern: /\bD\d+\b/g, label: '决策编号' },
  { pattern: /第\s*[\d一二三四五六七八九十百]+\s*[批轮]/g, label: '批次 / 轮次' },
  { pattern: /批次\s*\d+/g, label: '批次' },
  { pattern: /\bBatch\s+\d+\b/gi, label: '批次' },
  // 实施日期：连字符 / 斜杠 / 中文年月日写法
  {
    pattern: /\b20\d{2}\s*[-/年]\s*(?:20\d{2}|\d{1,2})(?:\s*[-/月]\s*\d{1,2}\s*日?)?/g,
    label: '实施日期',
  },
  // 裸年份只认本世纪前三十年（RSA 位数这类技术数值不算）
  { pattern: /\b20[12]\d\b/g, label: '年份' },
]

interface TemporaryHit {
  index: number
  value: string
  label: string
}

/** 收集一条注释里的临时信息；重叠的命中只留最长的那个（整段日期优先于其中的裸年份） */
function findTemporaryInfo(raw: string): TemporaryHit[] {
  const masked = maskNonTemporary(raw)
  const hits: TemporaryHit[] = []
  for (const { pattern, label } of TEMPORARY_PATTERNS) {
    for (const match of masked.matchAll(pattern)) {
      hits.push({ index: match.index ?? 0, value: match[0], label })
    }
  }
  hits.sort((a, b) => a.index - b.index || b.value.length - a.value.length)
  const kept: TemporaryHit[] = []
  let coveredUntil = -1
  for (const hit of hits) {
    if (hit.index < coveredUntil) continue
    kept.push(hit)
    coveredUntil = hit.index + hit.value.length
  }
  return kept
}

const noTemporaryComment: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Disallow temporary markers (priority IDs, review IDs, batch numbers, dates) in comments',
    },
    schema: [],
    messages: {
      temporary:
        '注释里出现了临时信息（{{labels}}）：{{hits}}。请改成稳定的「为什么 / 约束」表述；稳定的 ADR / 文档链接不受影响。',
    },
  },

  create(context) {
    const sourceCode = context.sourceCode

    return {
      Program() {
        for (const comment of sourceCode.getAllComments()) {
          const raw = sourceCode.getText(comment as never)
          const hits = findTemporaryInfo(raw)
          if (hits.length === 0) continue
          const labels = [...new Set(hits.map((hit) => hit.label))].join(' / ')
          const values = [...new Set(hits.map((hit) => hit.value.trim()))].join(' ')
          context.report({
            loc: comment.loc as never,
            messageId: 'temporary',
            data: { labels, hits: values },
          })
        }
      },
    }
  },
}

interface CommentLineLimits {
  file: number
  function: number
  local: number
}

const DEFAULT_COMMENT_LIMITS: CommentLineLimits = { file: 10, function: 6, local: 3 }

interface AstNode {
  type: string
  loc?: { start: { line: number }; end: { line: number } }
  [key: string]: unknown
}

/** 会成为「函数 / 方法注释」的声明：注释紧邻这些节点的起始行时按函数阈值 */
function isFunctionDocTarget(node: AstNode): boolean {
  const isFunction = (value: unknown): boolean => {
    const candidate = value as AstNode | null | undefined
    return (
      candidate?.type === 'FunctionExpression' ||
      candidate?.type === 'ArrowFunctionExpression' ||
      candidate?.type === 'FunctionDeclaration'
    )
  }
  switch (node.type) {
    case 'FunctionDeclaration':
    case 'TSDeclareFunction':
    case 'TSMethodSignature':
    case 'MethodDefinition':
    case 'TSAbstractMethodDefinition':
      return true
    case 'PropertyDefinition':
    case 'TSAbstractPropertyDefinition':
    case 'Property':
      return isFunction(node.value)
    case 'VariableDeclaration':
      return (
        Array.isArray(node.declarations) &&
        node.declarations.some((d) => isFunction((d as AstNode)?.init))
      )
    case 'ExportDefaultDeclaration':
      return isFunction(node.declaration)
    default:
      return false
  }
}

/** 收集函数 / 方法声明的起始行；用 visitorKeys 遍历，避免 parent 循环 */
function collectFunctionDocLines(
  sourceCode: Parameters<Rule.RuleModule['create']>[0]['sourceCode'],
): Set<number> {
  const lines = new Set<number>()
  const visitorKeys = sourceCode.visitorKeys as Record<string, readonly string[]>
  function visit(node: AstNode): void {
    if (isFunctionDocTarget(node) && node.loc) lines.add(node.loc.start.line)
    for (const key of visitorKeys[node.type] ?? []) {
      const value = node[key]
      if (Array.isArray(value)) {
        for (const child of value) {
          if (child && typeof child === 'object') visit(child as AstNode)
        }
      } else if (value && typeof value === 'object') {
        visit(value as AstNode)
      }
    }
  }
  visit(sourceCode.ast as unknown as AstNode)
  return lines
}

/** 注释是否独占一行（行尾注释不参与「连续 // 组」的合并） */
function isStandaloneComment(
  sourceCode: Parameters<Rule.RuleModule['create']>[0]['sourceCode'],
  comment: { range?: [number, number] },
): boolean {
  const start = comment.range?.[0] ?? 0
  const lineStart = sourceCode.text.lastIndexOf('\n', start - 1) + 1
  return sourceCode.text.slice(lineStart, start).trim() === ''
}

const commentMaxLines: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Limit comment block sizes: file/module blocks 10 lines, function/method docs 6, local // groups 3',
    },
    schema: [
      {
        type: 'object',
        properties: {
          file: { type: 'integer', minimum: 1 },
          function: { type: 'integer', minimum: 1 },
          local: { type: 'integer', minimum: 1 },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      tooLong:
        '{{kind}}有 {{lines}} 行，超过 {{limit}} 行上限。注释只写「为什么 / 约束」；细节放文档，用 `// LINK: apps/docs/src/zh-CN/content/...` 指路。',
    },
  },

  create(context) {
    const sourceCode = context.sourceCode
    const options = (context.options[0] ?? {}) as Partial<CommentLineLimits>
    const limits: CommentLineLimits = { ...DEFAULT_COMMENT_LIMITS, ...options }

    return {
      Program() {
        const comments = sourceCode.getAllComments()
        const functionDocLines = collectFunctionDocLines(sourceCode)
        const firstStatementLine =
          sourceCode.ast.body.length === 0
            ? Number.POSITIVE_INFINITY
            : Math.min(
                ...sourceCode.ast.body.map(
                  (node) => node.loc?.start.line ?? Number.POSITIVE_INFINITY,
                ),
              )

        /** 块注释：紧邻函数按函数阈值，否则按文件 / 模块阈值 */
        for (const comment of comments) {
          if (comment.type !== 'Block') continue
          const raw = sourceCode.getText(comment as never)
          if (!raw.startsWith('/*')) continue
          const startLine = comment.loc?.start.line
          const endLine = comment.loc?.end.line
          if (startLine === undefined || endLine === undefined) continue
          const lineCount = endLine - startLine + 1
          const isFunctionDoc = functionDocLines.has(endLine + 1)
          const limit = isFunctionDoc ? limits.function : limits.file
          if (lineCount <= limit) continue
          context.report({
            loc: comment.loc as never,
            messageId: 'tooLong',
            data: {
              kind: isFunctionDoc ? '函数 / 方法注释' : '文件 / 模块级块注释',
              lines: String(lineCount),
              limit: String(limit),
            },
          })
        }

        /** 连续 // 组：同一缩进不参与判断，只看「相邻行 + 都独占一行」 */
        let group: typeof comments = []
        const flush = (): void => {
          const first = group[0]
          if (first === undefined) return
          const firstLine = first.loc?.start.line ?? Number.POSITIVE_INFINITY
          const isHeader = firstLine < firstStatementLine
          const limit = isHeader ? limits.file : limits.local
          if (group.length > limit) {
            context.report({
              loc: first.loc as never,
              messageId: 'tooLong',
              data: {
                kind: isHeader ? '文件头 // 注释组' : '局部 // 注释组',
                lines: String(group.length),
                limit: String(limit),
              },
            })
          }
          group = []
        }

        for (const comment of comments) {
          if (comment.type !== 'Line') {
            flush()
            continue
          }
          const raw = sourceCode.getText(comment as never)
          if (!raw.startsWith('//') || !isStandaloneComment(sourceCode, comment)) {
            flush()
            continue
          }
          const previous = group.at(-1)
          const previousEnd = previous?.loc?.end.line
          const currentStart = comment.loc?.start.line
          if (
            previous !== undefined &&
            previousEnd !== undefined &&
            currentStart !== undefined &&
            previousEnd + 1 !== currentStart
          ) {
            flush()
          }
          group.push(comment)
        }
        flush()
      },
    }
  },
}

const plugin: { rules: Record<string, Rule.RuleModule> } = {
  rules: {
    'no-emoji': noEmojiInComments,
    'no-temporary-comment': noTemporaryComment,
    'comment-max-lines': commentMaxLines,
  },
}

/**
 * 三个预设共用的一段：把规则挂到 `walnut-comment` 命名空间下并对所有文件生效。
 *
 * 三条规则都是 `error`：注释面是硬门禁，存量清零后不再接受新债务。
 * 判据与改写口径见 `apps/docs/src/zh-CN/content/monorepo/comment-conventions.md`。
 */
export function commentPolicyConfig() {
  return {
    plugins: { 'walnut-comment': plugin },
    rules: {
      'walnut-comment/no-emoji': 'error' as const,
      'walnut-comment/no-temporary-comment': 'error' as const,
      'walnut-comment/comment-max-lines': 'error' as const,
    },
  }
}

export { commentMaxLines, noEmojiInComments, noTemporaryComment }

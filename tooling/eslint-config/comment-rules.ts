/**
 * 本地规则：**注释里不许有 emoji**（纯文字）。三个预设共用的一段。
 *
 * ## 为什么要有它
 *
 * emoji 在**非 UTF-8 代码页**的终端里必然显示成乱码（Windows 中文环境实测：`` 打成
 * `鈿狅笍`、`` 打成 `鉁?`），而它们又不像中文那样有稳定的双字节表示 —— `` 是
 * `U+26A0 U+FE0F`（基础字符 + **变体选择符**），`` 之类更是在基本平面之外（代理对）。
 * 于是同一份文件在「能正确显示中文」的管道里，emoji 照样会坏 —— 本次实测就是这样：
 * 中文没坏、emoji 坏了，看起来像「注释写成了乱码」。
 *
 * 代价还不止显示：emoji 会污染 `git diff`（一行里混入不可见码点）、进日志/截图后无法检索，
 * 而且**没有任何东西在查它** —— 靠人记是记不住的（本次先手工清了一遍自己的，紧接着又写回去一个）。
 *
 * ## 判据：只查注释，不查字符串
 *
 * 这是刻意的收窄：CLI 的输出图标（`tooling/scripts/src/lib/log.ts` 的 `ok: ''`）、
 * 用例里对文档的逐字断言（发版电池表的 ``）、以及文档站正文里的标记，都**不在本规则范围内**
 * （它们不是注释；文档站那份是 markdown，本仓 eslint 也刻意不 lint markdown）。
 *
 * ## 刻意**不**算 emoji 的字符（否则会大面积误报）
 *
 * 本仓注释大量使用排版符号：`→`（U+2192）、`⇒`（U+21D2）、`≤`、`≠`、`·`、`—`；它们都是
 * 基本平面里的普通符号，在终端里显示正常、也从来不是 emoji。所以范围只收**真正的 emoji 区**
 * 与**变体选择符 / 零宽连接符**。
 *
 * `fixable`：能自动修（删掉 emoji，顺带吃掉紧跟的一个空格），所以存量可以一条命令清干净。
 */
import type { Rule } from 'eslint'

/**
 * emoji 判定面：`\p{Extended_Pictographic}`（图形字符，覆盖基本平面内外的主流 emoji）
 * 加上变体选择符与零宽连接符。
 *
 * 刻意**不含** `U+2190–U+21FF`（箭头 `→` `⇒`）与 `U+2200–U+22FF`（数学算子 `≤` `≠`）等排版符号
 * —— 它们不是 emoji，本仓注释大量在用，误报会把这条规则变成噪声源。
 *
 * 判定面是**手写的 Unicode 区块**（见下面 `EMOJI_RUN`），刻意**不用** `\p{Extended_Pictographic}` ——
 * 后者宽得多：它把 `↔` 这类排版箭头也算 emoji（本仓注释在用），误报会让规则变成噪声源。
 * 同一份区块也用在 `pnpm lint:emoji` 那条跨文件类型的门禁里
 * （`tooling/scripts/src/lib/emoji-ranges.ts`，那份文件顶部写了为什么是两份实现）。
 * **改一边要改另一边**，两边各有一条用例钉住同一份"该报/不该报"的语料。
 *
 * 这里也刻意**不把示例字符写进注释**：写了会被本规则自己命中（第一次跑 `lint:fix` 时正是这样，
 * 文档块里的示例字符被自己的 autofix 删成了空反引号）。要查具体字符请按码点搜。
 *
 * 变体选择符与零宽连接符是**有意放进字符类的** —— 它们常与图形字符粘在一起出现，只匹配图形字符
 * 会漏掉「emoji 形态」那一位（那一位正是终端乱码的元凶）。因此这里豁免 `no-misleading-character-class`：
 * 那条规则防的是「无意中把组合字符写进类」，而这里是明确的意图（同时 `regexp/prefer-character-class`
 * 要求用字符类而不是择一分支 —— 两条规则在此冲突，取了字符类这一侧）。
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

/** 不算临时信息的区段：稳定链接与版权年份（先遮掉再匹配，索引保持不变） */
const MASKED_PATTERNS: RegExp[] = [
  /https?:\/\/[^\s"'`）)，。；]+/g,
  /apps\/docs\/src\/zh-CN\/content\/[\w./#?=&%-]+/g,
  // 版权年份：© 2020、Copyright 2020、© 2020-2024、© 2020-present
  /(?:©|\(c\)|Copyright)\s*20\d{2}(?:\s*[-–—]\s*(?:20\d{2}|present))?/gi,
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
 * 两条新规则先以 `warn` 接入：存量临时信息 / 超长注释太多，直接 `error` 会让全仓 lint
 * 立刻变红。清完存量（计划见 docs 的 comment-conventions）后改成 `error`。
 */
export function commentPolicyConfig() {
  return {
    plugins: { 'walnut-comment': plugin },
    rules: {
      'walnut-comment/no-emoji': 'error' as const,
      'walnut-comment/no-temporary-comment': 'warn' as const,
      'walnut-comment/comment-max-lines': 'warn' as const,
    },
  }
}

export { commentMaxLines, noEmojiInComments, noTemporaryComment }

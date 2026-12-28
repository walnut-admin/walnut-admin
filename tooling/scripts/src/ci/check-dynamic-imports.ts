/**
 * `pnpm lint:dynamic-imports` —— `apps/**` 的**手写运行时代码**里不许出现「拼出来的」动态 import。
 *
 * ## 为什么需要它
 *
 * 修掉了一个活了 4 个月的线上缺陷：`apps/admin/src/components/UI/Form/.../componentMap.ts`
 * 用四个工厂按「目录名 == 组件名」拼路径（`import(…${key}/index.ts)`）。三个组件被搬进
 * `@walnut/ui` 之后，路径仍指向 `apps/admin/src/components/UI/` —— 结果：
 *
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { lsFilesWithUntracked } from '../lib/git.ts'
import { err, line, lineErr, out } from '../lib/log.ts'

/** 会写 `import()` 的源码后缀 */
const SCANNED_EXT = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue']

/** 扫描面：相对仓库根的前缀 */
const SCOPED_PREFIXES = ['apps/']

/** 扫描面的三类例外（理由见文件头表格） */
const EXCLUDED_PATH: readonly { pattern: RegExp; why: string }[] = [
  { pattern: /\.(?:spec|test)\.[cm]?[jt]sx?$/, why: '测试按路径动态加载夹具' },
  { pattern: /^apps\/[^/]+\/build\//, why: '构建期 Node 工具，不进产物' },
  { pattern: /\/public\//, why: '原样搬运的第三方静态资产' },
]

/** 豁免：仓库相对路径 → 理由（空表 = 更严） */
export const ALLOWED: Record<string, string> = {
  // Round19 录制脚本（gitignored 产物链路的运行时导入）：s04 的页面 chunk 路径只有运行期
  // 才能从构建产物推出；其余 4 处是 `@weapp-vite/miniprogram-automator` 的入口
  // （node_modules 内的包路径），只能运行时经 `pathToFileURL` 解析 —— 均不进构建图。
  'apps/e2e/scripts/round19-recording/record-s04-qr-deny.ts':
    '录制脚本运行时从 stage 产物目录解析页面 chunk（pathToFileURL）',
  'apps/e2e/scripts/round19-recording/record-s06-miniapp-password.ts':
    '录制脚本运行时解析 @weapp-vite/miniprogram-automator 入口（node_modules 包路径）',
  'apps/e2e/scripts/round19-recording/record-s10-miniapp-channel.ts':
    '同上：automator 入口运行时解析',
  'apps/e2e/scripts/round19-recording/record-s13-four-end-concurrency.ts':
    '同上：automator 入口运行时解析',
  'apps/e2e/scripts/round19-recording/record-s19-miniapp-dynamic-menu.ts':
    '同上：automator 入口运行时解析',
}

export type FindingKind = 'template' | 'non-literal'

export interface DynamicImportFinding {
  file: string
  /** 1 起算 */
  line: number
  kind: FindingKind
  /** 出事那行（截断到 140 字符），给人定位用 */
  snippet: string
}

export interface Masked {
  /** 注释被抹成等长空白后的源码（字符串 / 模板 / 正则字面量原样保留） */
  text: string
  /** `true` = 该下标处在字符串 / 模板 / 正则字面量的**正文**里（不含定界符本身） */
  inStringBody: boolean[]
}

/**
 * 这些字符之后出现的 `/` 是正则字面量的起点（不是除号）。
 *
 * `<` / `>` 刻意不进表：TSX 的闭合标签 `</div>` 会让 `/` 前一个字是 `<`，
 * 把标签正文当正则消费掉会制造大片假阴性；而 `<` 后接正则（`a < /re/`）本身极罕见。
 */
const REGEX_PREFIX_CHARS = new Set([
  '(',
  '[',
  '{',
  '=',
  ',',
  ':',
  ';',
  '!',
  '&',
  '|',
  '?',
  '+',
  '-',
  '*',
  '%',
  '^',
  '~',
])

/** 这些关键字之后的 `/` 是正则起点（`return /re/`、`typeof /re/` …） */
const REGEX_PREFIX_WORDS = new Set([
  'return',
  'typeof',
  'case',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'instanceof',
  'do',
  'else',
  'yield',
  'await',
  'throw',
])

/** `index` 处的 `/` 是否正则字面量起点（向前看一个有效 token 的启发式） */
function isRegexStart(src: string, index: number): boolean {
  let prev = index - 1
  while (prev >= 0 && /\s/.test(src[prev]!)) prev -= 1
  if (prev < 0) return true
  const c = src[prev]!
  if (REGEX_PREFIX_CHARS.has(c)) return true
  if (!/[\w$]/.test(c)) return false
  let start = prev
  while (start > 0 && /[\w$]/.test(src[start - 1]!)) start -= 1
  return REGEX_PREFIX_WORDS.has(src.slice(start, prev + 1))
}

/**
 * 一次遍历同时产出两样东西：抹掉注释的文本 + 「正文位置」掩码。
 *
 * 为什么要掩码：说明符本身就在引号/模板里，所以字符串**必须保留**（否则要查的东西被自己抹掉了）；
 * 但反过来，字符串正文里出现的 `import()`（例如一句 ESLint message）又不是代码 —— 靠掩码区分。
 */
export function maskSource(src: string): Masked {
  const chars = src.split('')
  const inStringBody = Array.from({ length: src.length }).fill(false) as boolean[]
  let state:
    | 'code'
    | 'line'
    | 'block'
    | 'single'
    | 'double'
    | 'template'
    | 'regex'
    | 'regex-class' = 'code'
  let i = 0

  while (i < src.length) {
    const c = src[i]!
    const next = src[i + 1]

    if (state === 'code') {
      if (c === '/' && next === '/') {
        chars[i] = ' '
        chars[i + 1] = ' '
        state = 'line'
        i += 2
        continue
      }
      if (c === '/' && next === '*') {
        chars[i] = ' '
        chars[i + 1] = ' '
        state = 'block'
        i += 2
        continue
      }
      if (c === '/' && isRegexStart(src, i)) {
        state = 'regex'
        i += 1
        continue
      }
      if (c === "'") {
        state = 'single'
        i += 1
        continue
      }
      if (c === '"') {
        state = 'double'
        i += 1
        continue
      }
      if (c === '`') {
        state = 'template'
        i += 1
        continue
      }
      i += 1
      continue
    }

    if (state === 'regex' || state === 'regex-class') {
      if (c === '\\') {
        inStringBody[i] = true
        if (i + 1 < src.length) inStringBody[i + 1] = true
        i += 2
        continue
      }
      // 正则不能跨行：遇到换行说明启发式猜错了（其实是除号），退回代码态
      if (c === '\n') {
        state = 'code'
        i += 1
        continue
      }
      if (state === 'regex' && c === '[') {
        state = 'regex-class'
        inStringBody[i] = true
        i += 1
        continue
      }
      if (state === 'regex-class' && c === ']') {
        state = 'regex'
        inStringBody[i] = true
        i += 1
        continue
      }
      if (state === 'regex' && c === '/') {
        state = 'code'
        i += 1
        continue
      }
      inStringBody[i] = true
      i += 1
      continue
    }

    if (state === 'line') {
      if (c === '\n') {
        state = 'code'
        i += 1
        continue
      }
      chars[i] = ' '
      i += 1
      continue
    }

    if (state === 'block') {
      if (c === '*' && next === '/') {
        chars[i] = ' '
        chars[i + 1] = ' '
        state = 'code'
        i += 2
        continue
      }
      if (c !== '\n') chars[i] = ' '
      i += 1
      continue
    }

    // 字符串 / 模板内部
    if (c === '\\') {
      i += 2
      continue
    }
    if (
      (state === 'single' && c === "'") ||
      (state === 'double' && c === '"') ||
      (state === 'template' && c === '`')
    ) {
      state = 'code'
      i += 1
      continue
    }
    inStringBody[i] = true
    i += 1
  }

  return { text: chars.join(''), inStringBody }
}

/** 抹注释（等长空白、保留行号），字符串与模板原样 —— 供门禁与用例共用 */
export function stripComments(src: string): string {
  return maskSource(src).text
}

/** 从模板字面量起始反引号之后，找到配对的收尾反引号下标（不处理嵌套，够用） */
export function templateEnd(src: string, openIndex: number): number {
  for (let i = openIndex + 1; i < src.length; i++) {
    if (src[i] === '\\') {
      i += 1
      continue
    }
    if (src[i] === '`') return i
  }
  return src.length
}

/** 扫一段源码文本（纯函数，供门禁与用例共用） */
export function scanSource(file: string, text: string): DynamicImportFinding[] {
  const { text: masked, inStringBody } = maskSource(text)
  const findings: DynamicImportFinding[] = []
  const re = /\bimport\s*\(/g

  // 用 for(;;) + 显式 break 而不是 while((m = re.exec(...)) !== null)：
  // 循环体里有多个 continue，靠尾部推进会让 continue 跳过推进 ⇒ 死循环；
  // 而带赋值的 while 条件又会被 no-cond-assign 拦。
  for (;;) {
    const match = re.exec(masked)
    if (match === null) break

    // 命中点本身在字符串正文里 ⇒ 那是数据，不是代码
    if (inStringBody[match.index]) continue

    // `obj.import(x)` 是**属性访问**，不是动态 import（`import` 前面隔着空白是一个 `.`）
    let prev = match.index - 1
    while (prev >= 0 && /\s/.test(masked[prev]!)) prev -= 1
    if (prev >= 0 && masked[prev] === '.') continue

    let cursor = match.index + match[0].length
    while (cursor < masked.length && /\s/.test(masked[cursor]!)) cursor += 1
    const head = masked[cursor]

    if (head === "'" || head === '"') continue

    if (head === '`') {
      const body = masked.slice(cursor + 1, templateEnd(masked, cursor))
      if (!body.includes('${')) continue
      findings.push(findingAt(file, masked, match.index, 'template'))
      continue
    }

    findings.push(findingAt(file, masked, match.index, 'non-literal'))
  }

  return findings
}

function findingAt(
  file: string,
  masked: string,
  index: number,
  kind: FindingKind,
): DynamicImportFinding {
  const before = masked.slice(0, index)
  const line = before.split('\n').length
  const lineStart = before.lastIndexOf('\n') + 1
  const lineEnd = masked.indexOf('\n', index)
  const snippet = masked
    .slice(lineStart, lineEnd === -1 ? masked.length : lineEnd)
    .trim()
    .slice(0, 140)
  return { file, line, kind, snippet }
}

/** 扫描面：被 git 跟踪、落盘存在、且不在三类例外里的 `apps/**` 源码 */
export function listScannedFiles(repoRoot: string): string[] {
  // 用 `lsFilesWithUntracked` 而不是裸 `git ls-files`：后者只读**索引** ⇒ 新建但还没 `git add`
  // 的源文件不参与扫描，于是"写完先本地跑一遍"得到的是假绿，`git add` 之后同一份代码才变红。
  // `--exclude-standard` 仍然生效（dist / node_modules 不会被卷进来），与 `check-doc-refs` 同一口径。
  return lsFilesWithUntracked('*')
    .filter((f) => SCOPED_PREFIXES.some((p) => f.startsWith(p)))
    .filter((f) => SCANNED_EXT.some((ext) => f.endsWith(ext)))
    .filter((f) => !EXCLUDED_PATH.some((e) => e.pattern.test(f)))
    .filter((f) => existsSync(join(repoRoot, f)))
    .sort()
}

export function collectFindings(
  repoRoot: string,
  files: string[] = listScannedFiles(repoRoot),
): DynamicImportFinding[] {
  const findings: DynamicImportFinding[] = []
  for (const file of files) {
    if (file in ALLOWED) continue
    findings.push(...scanSource(file, readFileSync(join(repoRoot, file), 'utf8')))
  }
  return findings
}

export function main(): void {
  const repoRoot = process.cwd()
  const files = listScannedFiles(repoRoot)
  if (files.length === 0)
    throw new PreconditionError('扫描面为空（apps/ 下 0 个源码文件）—— 拒绝把「扫不到东西」当绿灯')

  out(
    `动态 import 检查：${files.length} 个 apps/ 下的手写运行时代码；豁免 ${Object.keys(ALLOWED).length} 条`,
  )

  const findings = collectFindings(repoRoot, files)
  if (findings.length === 0) {
    line('ok', '没有拼出来的动态 import（说明符都是字面量或纯模板字面量）')
    return
  }

  for (const f of findings.slice(0, 40)) {
    const label = f.kind === 'template' ? '模板插值' : '非字面量'
    lineErr('violation', `${f.file}:${f.line}  [${label}]  ${f.snippet}`)
  }
  if (findings.length > 40) err(`… 另有 ${findings.length - 40} 处`)

  err('')
  err(
    '为什么禁：拼出来的模块说明符在 tsc 与 vite build 里都不报错，只在运行期抛 Unknown variable dynamic import。',
  )
  err("修法：改成字面量说明符（import('@/components/UI/Switch')），或用一个显式注册表把路径写死；")
  err(
    '     确实无法静态化（构建期工具 / 测试夹具 / 第三方资产）时，先看文件头的扫描面表格，再考虑 ALLOWED。',
  )
  throw new ViolationError(`有 ${findings.length} 处拼出来的动态 import（明细见上）`)
}

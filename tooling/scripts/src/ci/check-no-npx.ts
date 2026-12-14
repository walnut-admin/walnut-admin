/**
 * `pnpm walnut lint:no-npx` —— 可执行面不许 `npx` / `npm <子命令>`：只许 `pnpm exec` / `pnpm dlx` / `node`。
 *
 * npx 是 npm 的 CLI、pnpm 不接管；npm 11 在 pnpm 的符号链接布局下会把路径解析错（pagefind 实测）。
 * 扫描面刻意窄：package.json 只扫 scripts；workflow / lefthook / turbo / Dockerfile / shell / toml /
 * ts|js|vue 源码；`.md`、issue 模板、锁文件、agent 配置目录不扫。注释行按扩展名跳过（说明文字不算调用）。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { ViolationError } from '../lib/errors.ts'
import { err, line, lineErr, out } from '../lib/log.ts'

/** 注释语法分派：`json` = 逐行扫、不跳注释（JSON 没有注释） */
export type CommentSyntax = 'slash' | 'hash' | 'json' | 'none'

/** TS / JS / Vue / JSONC：行注释与块注释、以及 SFC 里的 HTML 注释 */
const SLASH_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.vue', '.jsonc'])

/** YAML / TOML / shell / PowerShell：`#` 注释 */
const HASH_EXTS = new Set(['.yml', '.yaml', '.toml', '.sh', '.bash', '.zsh', '.ps1'])

/** 实际会被扫描的源码 / 配置扩展名（YAML 单独判：只有 `.github/workflows` 下的进扫描面） */
const SCANNED_EXTS = new Set([...SLASH_EXTS, '.toml', '.sh', '.bash', '.zsh', '.ps1'])

/**
 * 自身豁免：源码与用例**必然**含着 `npx` / `npm` 字面量（正则、提示文案、测试样本）。
 *
 * 这两条路径就是本门禁的全部；除此之外没有任何豁免。
 */
const SELF_EXEMPT: ReadonlySet<string> = new Set([
  'tooling/scripts/src/ci/check-no-npx.ts',
  'tooling/scripts/src/ci/__tests__/check-no-npx.test.ts',
])

/** agent 工具的本地配置目录：不属于仓库自己的可执行面 */
const EXCLUDED_PREFIXES: readonly string[] = ['.claude/', '.agents/', '.zcode/']

/** 取扩展名（小写；没有扩展名返回空串） */
function extOf(file: string): string {
  const base = file.split('/').pop() ?? file
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? '' : base.slice(dot).toLowerCase()
}

function baseOf(file: string): string {
  return file.split('/').pop() ?? file
}

/**
 * 一个被跟踪文件是否在扫描面里。
 *
 * `package.json` 单独解析（只认 `scripts`），其余按扩展名 / 固定文件名判断。
 */
export function isCandidateFile(file: string): boolean {
  if (SELF_EXEMPT.has(file)) return false
  if (EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix))) return false

  const base = baseOf(file)
  if (base === 'package.json' || base === 'turbo.json' || base === 'lefthook.yml') return true
  // 没有扩展名的 Dockerfile 家族（Dockerfile / Dockerfile.dev / Dockerfile.server…）
  if (base.startsWith('Dockerfile')) return true
  // 其他 YAML 只有 workflow 进扫描面：ISSUE_TEMPLATE 里是给用户的 npx 文案，不算仓库的可执行面
  if (/\.ya?ml$/i.test(base)) return file.startsWith('.github/workflows/')
  return SCANNED_EXTS.has(extOf(file))
}

/** 注释语法（没列到的扩展名一律 `none`，即逐行全扫） */
export function syntaxOf(file: string): CommentSyntax {
  const base = baseOf(file)
  // package.json 只扫 scripts 值（见 checkPackageScripts），不会被逐行扫；这里给 json 只为语义完整
  if (base === 'package.json' || base === 'turbo.json') return 'json'
  if (base.startsWith('Dockerfile')) return 'hash'
  const ext = extOf(file)
  if (SLASH_EXTS.has(ext)) return 'slash'
  if (HASH_EXTS.has(ext)) return 'hash'
  return 'none'
}

/** 一行是不是整行注释（只认整行；行尾注释宁可漏报不误报，判据与 check-emoji 同一条） */
export function isComment(src: string, syntax: CommentSyntax): boolean {
  const t = src.trim()
  switch (syntax) {
    case 'hash':
      return t.startsWith('#')
    case 'slash':
      return t.startsWith('//') || t.startsWith('/*') || t.startsWith('*') || t.startsWith('<!--')
    default:
      return false
  }
}

/**
 * 命中模式（两条，共用一份）：
 * - `npx` / `npx.cmd` **作为命令调用**：后面跟着一个像包名 / 旗标的 token；前面不能紧贴
 *   `-` / `:` / `/`（否则 `lint:no-npx` / `walnut-check-no-npx` 这类**门禁自己的 id** 会误报），
 *   也不能紧贴 `pnpm` 的 `p`（`\b` 本身已排除 —— `pnpm` 里的 `npm` 前面没有词边界）；
 * - `npm` 后面跟一个**会改变仓库状态**的子命令（裸 `npm` / `npm --version` 之类不拦）。
 *
 * 「像一个命令调用」= 空白之后是包名 / 旗标 / 版本范围，或者行尾就结束。这样中文说明里的
 * 「npx 是 npm 的 CLI」「禁止 npx / npm」不会被当成调用（`是`、`/` 都不是命令 token）。
 */
const NPX_CALL = String.raw`(?<![\w/.:-])npx(?:\.cmd)?(?=\s+[@\w.~-]|\s*$)`
export const NPX_PATTERNS: readonly RegExp[] = [
  new RegExp(NPX_CALL),
  /\bnpm(?:\.cmd)?\s+(?:run|exec|install|ci|add|remove|update|publish|pack|link|init|audit|config|--prefix)\b/,
]

/** 一行里第一个命中的片段（没有返回 `null`） */
export function matchLine(src: string): string | null {
  for (const pattern of NPX_PATTERNS) {
    const matched = pattern.exec(src)
    if (matched !== null) return matched[0]
  }
  return null
}

export interface NpxFinding {
  file: string
  line: number
  /** 命中的那一行（trim 后截断，便于定位） */
  snippet: string
}

function snippetOf(src: string): string {
  return src.trim().slice(0, 160)
}

/** 找 `"<name>"` 在源码里的行号（找不到回落到 1；JSON 可能一行多键，只求给人一个位置） */
function lineOfKey(lines: readonly string[], name: string): number {
  const needle = `"${name}"`
  const index = lines.findIndex((src) => src.includes(needle))
  return index === -1 ? 1 : index + 1
}

/**
 * `package.json`：**只解析 `scripts` 的值**。
 *
 * 不逐行扫整份 JSON —— `description` / `packageManager` 里出现 `npm` 是说明，不是执行点。
 * 坏 JSON 不归这里报（有别的门禁管），返回空。
 */
function checkPackageScripts(file: string, text: string): NpxFinding[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  const scripts = (parsed as { scripts?: Record<string, unknown> } | null)?.scripts
  if (scripts === null || typeof scripts !== 'object') return []

  const lines = text.split(/\r?\n/)
  const findings: NpxFinding[] = []
  for (const [name, value] of Object.entries(scripts)) {
    if (typeof value !== 'string') continue
    for (const src of value.split(/\r?\n/)) {
      if (matchLine(src) === null) continue
      findings.push({
        file,
        line: lineOfKey(lines, name),
        snippet: snippetOf(`${name}: ${src}`),
      })
    }
  }
  return findings
}

/** 扫一份文件内容（纯函数：用例不需要真实仓库，也不需要 git） */
export function checkText(file: string, text: string): NpxFinding[] {
  // 扫描面只有一处判据：不在面上的文件（Markdown / issue 模板 / 锁文件…）直接不扫
  if (!isCandidateFile(file)) return []
  if (baseOf(file) === 'package.json') return checkPackageScripts(file, text)

  const syntax = syntaxOf(file)
  const findings: NpxFinding[] = []
  for (const [index, src] of text.split(/\r?\n/).entries()) {
    if (isComment(src, syntax)) continue
    if (matchLine(src) === null) continue
    findings.push({ file, line: index + 1, snippet: snippetOf(src) })
  }
  return findings
}

/** 读一个文件并扫描 */
export function checkFile(repoRoot: string, file: string): NpxFinding[] {
  return checkText(file, readFileSync(join(repoRoot, file), 'utf8'))
}

/**
 * 被跟踪文件里落在扫描面上的那些（`git ls-files` 读的是索引，天然排除 node_modules / dist）。
 *
 * 同 check-emoji：批量改造进行中（删了文件还没提交）索引里仍有已消失的路径，
 * 所以要再按工作区存在性过滤一次，否则 readFileSync 会 ENOENT 崩掉。
 */
export function listCandidateFiles(repoRoot: string): string[] {
  const outText = execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' })
  return outText
    .split('\0')
    .filter(Boolean)
    .filter(isCandidateFile)
    .filter((file) => existsSync(join(repoRoot, file)))
    .sort()
}

/** 按给定文件清单扫（测试与门禁共用；`checkFile` 的唯一区别是枚举来源） */
export function collectFindingsFrom(repoRoot: string, files: readonly string[]): NpxFinding[] {
  const findings: NpxFinding[] = []
  for (const file of files) findings.push(...checkFile(repoRoot, file))
  return findings
}

/** 全仓扫描（供门禁与用例共用） */
export function collectFindings(repoRoot: string): NpxFinding[] {
  return collectFindingsFrom(repoRoot, listCandidateFiles(repoRoot))
}

export function main(): void {
  const repoRoot = process.cwd()
  const files = listCandidateFiles(repoRoot)
  out(
    `no-npx 检查：${files.length} 个被跟踪的可执行面文件（package.json 只扫 scripts，注释行按扩展名跳过）`,
  )

  const findings = collectFindingsFrom(repoRoot, files)
  if (findings.length === 0) {
    line('ok', '没有 npx / npm 调用（可执行面只走 pnpm exec / pnpm dlx / node）')
    return
  }

  for (const finding of findings.slice(0, 40))
    lineErr('violation', `${finding.file}:${finding.line}  ${finding.snippet}`)
  if (findings.length > 40) err(`… 另有 ${findings.length - 40} 处`)

  err(
    '\nnpx 是 npm 的 CLI，pnpm 不会接管它；npm 11 在 pnpm 的符号链接布局下会把路径解析错' +
      '（实测 `pagefind` 被解析成 apps/pagefind/lib/runner/bin.cjs）。`npm run|exec|install|ci|…` ' +
      '也不认 pnpm 的 workspace 语义。',
  )
  err(
    '修法：本地依赖用 `pnpm exec <bin>`；临时包用 `pnpm dlx <pkg>`；要绕开路径解析就直接 `node <abs path>`。',
  )
  throw new ViolationError(`有 ${findings.length} 处 npx / npm 调用（明细见上）`)
}

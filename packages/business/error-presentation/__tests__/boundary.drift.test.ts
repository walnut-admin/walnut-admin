import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * `@walnut/error-presentation` 边界红线（源码扫描，不含测试文件）：
 *
 * - **只依赖 `@walnut/contract`**：非相对 import 只允许 `@walnut/contract`（可带子路径）；
 *   不得 import UI / 路由 / store / request / 任一 SDK / platform-web / 平台 API / node:*。
 * - **不含 UI / 网络 / 副作用**：无 DOM 全局、无 fetch/XHR/WebSocket、无 wx、无 console、无
 *   定时器、无 `Date.now` / `Math.random` / `new Date`（保证 resolver 确定性）。
 * - **无模块级可变状态**：顶层只有 const（无 `let` / `var`），没有可变单例。
 * - **无文案实现**：不 import i18n / vue-i18n；copy 只放 key + 中文 fallback（校验见 validate.ts）。
 */

const PACKAGE_ROOT = join(import.meta.dirname, '..')
const SRC_DIR = join(PACKAGE_ROOT, 'src')

interface SourceFile {
  /** 相对 src 的 posix 路径 */
  file: string
  text: string
}

function listSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue
      listSourceFiles(full, out)
    } else if (
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.d.ts')
    ) {
      out.push(full)
    }
  }
  return out
}

function relPosix(root: string, file: string): string {
  return file
    .slice(root.length + 1)
    .split('\\')
    .join('/')
}

/** 去掉注释但保留字符串字面量（避免注释里的示例词造成误报）。 */
function stripComments(text: string): string {
  let out = ''
  let i = 0
  let quote: string | null = null
  while (i < text.length) {
    const ch = text[i]!
    const next = text[i + 1]
    if (quote !== null) {
      out += ch
      if (ch === '\\') {
        out += next ?? ''
        i += 2
        continue
      }
      if (ch === quote) quote = null
      i += 1
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      out += ch
      i += 1
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1
      i += 2
      continue
    }
    out += ch
    i += 1
  }
  return out
}

function collectImports(code: string): string[] {
  const specs: string[] = []
  const re = /\bfrom\s*['"]([^'"]+)['"]/g
  for (const match of code.matchAll(re)) {
    if (match[1] !== undefined) specs.push(match[1])
  }
  const sideEffect = /\bimport\s*['"]([^'"]+)['"]/g
  for (const match of code.matchAll(sideEffect)) {
    if (match[1] !== undefined) specs.push(match[1])
  }
  return specs
}

const SOURCE_FILES: SourceFile[] = listSourceFiles(SRC_DIR)
  .sort()
  .map((full) => ({ file: relPosix(SRC_DIR, full), text: readFileSync(full, 'utf8') }))

const CODE_FILES: SourceFile[] = SOURCE_FILES.map(({ file, text }) => ({
  file,
  text: stripComments(text),
}))

describe('依赖边界：仅 @walnut/contract（+ 自身相对模块）', () => {
  it('非相对 import 只允许 @walnut/contract（可带子路径）', () => {
    const offenders: string[] = []
    for (const { file, text } of SOURCE_FILES) {
      for (const spec of collectImports(stripComments(text))) {
        if (spec.startsWith('./') || spec.startsWith('../')) continue
        if (spec === '@walnut/contract' || spec.startsWith('@walnut/contract/')) continue
        offenders.push(`${file}: ${spec}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('没有动态 import / require / 副作用 import', () => {
    const offenders: string[] = []
    for (const { file, text } of CODE_FILES) {
      if (/\bimport\s*\(/.test(text)) offenders.push(`${file}: dynamic import()`)
      if (/\brequire\s*\(/.test(text)) offenders.push(`${file}: require()`)
    }
    expect(offenders).toEqual([])
  })

  it('源码至少包含预期模块（防空扫描假绿）', () => {
    const files = SOURCE_FILES.map(({ file }) => file)
    expect(files).toEqual(
      expect.arrayContaining([
        'base.ts',
        'index.ts',
        'overrides.ts',
        'resolve.ts',
        'session-end.ts',
        'terminal-copy.ts',
        'types.ts',
        'validate.ts',
        'vocabulary.ts',
      ]),
    )
  })

  it('package.json 的 dependencies 只有 @walnut/contract；无 UI / SDK / request 依赖', () => {
    const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    expect(Object.keys(manifest.dependencies ?? {})).toEqual(['@walnut/contract'])
    const banned = [
      '@walnut/request',
      '@walnut/client',
      '@walnut/http',
      '@walnut/auth-sdk',
      '@walnut/sign-sdk',
      '@walnut/session-key-sdk',
      '@walnut/device-identity-sdk',
      '@walnut/ui',
      '@walnut/ui-composite',
      'vue',
      'vue-router',
      'pinia',
      'naive-ui',
      'vue-i18n',
      'axios',
    ]
    const allDeps = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })
    for (const dependency of banned) expect(allDeps, dependency).not.toContain(dependency)
  })
})

describe('无 UI / 网络 / 平台 API / 副作用全局', () => {
  const BANNED_GLOBALS: readonly [label: string, pattern: RegExp][] = [
    ['window', /\bwindow\b/],
    ['document', /\bdocument\b/],
    ['navigator', /\bnavigator\b/],
    ['localStorage', /\blocalStorage\b/],
    ['sessionStorage', /\bsessionStorage\b/],
    ['fetch(', /\bfetch\s*\(/],
    ['XMLHttpRequest', /\bXMLHttpRequest\b/],
    ['WebSocket', /\bWebSocket\b/],
    ['process', /\bprocess\b/],
    ['console', /\bconsole\s*[.(]/],
    ['setTimeout', /\bsetTimeout\b/],
    ['setInterval', /\bsetInterval\b/],
    ['Date.now', /\bDate\s*\.\s*now\b/],
    ['new Date', /\bnew\s+Date\b/],
    ['Math.random', /\bMath\s*\.\s*random\b/],
    ['performance', /\bperformance\b/],
    ['wx', /\bwx\b/],
    ['Vue reactivity api', /\b(?:ref|reactive|computed|watch|onMounted)\s*\(/],
  ]

  it('源码（去注释后）不出现任何 DOM / 网络 / 平台 / 计时 / 随机全局', () => {
    const offenders: string[] = []
    for (const { file, text } of CODE_FILES) {
      for (const [label, pattern] of BANNED_GLOBALS) {
        if (pattern.test(text)) offenders.push(`${file}: ${label}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('无模块级可变状态：顶层没有 let / var（模块级只有 const）', () => {
    const offenders: string[] = []
    for (const { file, text } of CODE_FILES) {
      for (const line of text.split('\n')) {
        if (/^(?:export\s+)?(?:let|var)\s/.test(line)) offenders.push(`${file}: ${line.trim()}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('不 import i18n / 路由 / store / UI 实现（只在文案里引用 key）', () => {
    const banned = /(vue-i18n|vue-router|pinia|naive-ui|@walnut\/ui|@walnut\/hoc|i18n)/i
    const offenders: string[] = []
    for (const { file, text } of SOURCE_FILES) {
      for (const spec of collectImports(stripComments(text))) {
        if (banned.test(spec)) offenders.push(`${file}: ${spec}`)
      }
    }
    expect(offenders).toEqual([])
  })
})

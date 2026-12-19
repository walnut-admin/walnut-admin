import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import {
  RESPONSE_SIGN_HKDF_INFO_PREFIX as CONTRACT_RESPONSE_SIGN_HKDF_INFO_PREFIX,
  RESPONSE_SIGN_RAW_PREFIX as CONTRACT_RESPONSE_SIGN_RAW_PREFIX,
} from '@walnut/contract/response-sign'
import { SIGN_V2_EPOCH_MS } from '@walnut/utils/sign-raw'
import { describe, expect, it } from 'vitest'
import {
  RESPONSE_SIGN_EPOCH_MS,
  RESPONSE_SIGN_HKDF_INFO_PREFIX,
  RESPONSE_SIGN_RAW_PREFIX,
} from '../src/response-sign'

/**
 * `@walnut/request` 边界红线（源码扫描，不含测试文件）：ADR 0052 的「request 零 import sign-sdk」
 * 有且只有一个例外 —— `src/response-sign.ts` 可消费 sign-sdk 的纯无状态 crypto 原语（sha256 /
 * hmac / hkdf / base64 / utf8），因为响应验签要在不引入 session/auth SDK、不依赖 WebCrypto/DOM
 * 的前提下自己算 HMAC。不得借这个口子带入 session / auth signer、transport 或状态；其它 request
 * 源码仍零 sign-sdk；`response-sign.ts` 不得 import axios / @walnut/http / auth SDK / node:*，不读
 * DOM 全局。新增消费点、把原语换成有状态 API 或偷读 window / axios 都会红，迫使 review 显式扩例外
 * 并同步 ADR 0052。
 */

const PACKAGE_ROOT = join(import.meta.dirname, '..')
const SRC_DIR = join(PACKAGE_ROOT, 'src')

const SIGN_SDK = '@walnut/sign-sdk'
const SIGN_SDK_ALLOWED_FILE = 'response-sign.ts'
/** `response-sign.ts` 可从 sign-sdk 取用的纯原语（新增一个都要改这里 + ADR 0052）。 */
const SIGN_SDK_ALLOWED_PRIMITIVES = [
  'base64ToBytes',
  'hkdfSha256',
  'hmacSha256Bytes',
  'sha256Bytes',
  'utf8Bytes',
] as const

/** 只允许出现在 transport 适配器（axios.ts）里的模块；helper / runtime 不得直接依赖。 */
const TRANSPORT_ONLY_MODULES = new Set([
  'axios',
  '@walnut/http/instance',
  '@walnut/http/replay',
  '@walnut/http/types',
])
/** `response-sign.ts` 不得 import 的模块（会绕过「纯无状态 helper」的边界）。 */
const RESPONSE_SIGN_BANNED_SPECIFIER =
  /^(?:axios|@walnut\/http(?:\/|$)|@walnut\/auth-sdk(?:\/|$)|@walnut\/client(?:\/|$)|@walnut\/storage-sdk(?:\/|$)|@walnut\/crypto-sdk(?:\/|$)|@walnut\/request(?:\/|$)|node:|vue(?:\/|$)|@vue\/|pinia(?:\/|$)|vue-router(?:\/|$))/
/** `response-sign.ts` 非注释代码里不得出现的 DOM / 网络全局。 */
const DOM_GLOBAL_PATTERN =
  /\b(?:window|document|navigator|localStorage|sessionStorage|XMLHttpRequest|fetch|WebSocket|HTMLElement)\b/

interface SourceFile {
  /** 相对 src 的 posix 路径（如 `response-sign.ts` / `runtime.ts`） */
  file: string
  text: string
}

interface ModuleImport {
  specifier: string
  /** 从该模块导入的具名符号（default / `* as ns` 也归一成占位名） */
  imported: string[]
}

function isTestFile(name: string): boolean {
  return name.endsWith('.test.ts') || name.endsWith('.spec.ts')
}

function listSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue
      listSourceFiles(full, out)
    } else if (entry.name.endsWith('.ts') && !isTestFile(entry.name)) {
      out.push(full)
    }
  }
  return out
}

/** 去掉注释但保留字符串字面量（import 说明符要用到）；行尾注释同样去掉。 */
function stripComments(text: string): string {
  let out = ''
  let index = 0
  let quote: string | null = null
  while (index < text.length) {
    const char = text[index]!
    const next = text[index + 1]
    if (quote !== null) {
      out += char
      if (char === '\\') {
        out += next ?? ''
        index += 2
        continue
      }
      if (char === quote) quote = null
      index += 1
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char
      out += char
      index += 1
      continue
    }
    if (char === '/' && next === '/') {
      while (index < text.length && text[index] !== '\n') index += 1
      continue
    }
    if (char === '/' && next === '*') {
      index += 2
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) index += 1
      index += 2
      continue
    }
    out += char
    index += 1
  }
  return out
}

/** 把字符串字面量内容抹成空格（保留换行），用于标识符扫描（避免 `'epoch-out-of-window'` 误报 window）。 */
function maskStringLiterals(code: string): string {
  let out = ''
  let index = 0
  let quote: string | null = null
  while (index < code.length) {
    const char = code[index]!
    if (quote === null) {
      out += char
      if (char === "'" || char === '"' || char === '`') quote = char
      index += 1
      continue
    }
    if (char === '\\') {
      out += '  '
      index += 2
      continue
    }
    if (char === quote) {
      out += char
      quote = null
      index += 1
      continue
    }
    out += char === '\n' ? '\n' : ' '
    index += 1
  }
  return out
}

/** 把 `{ a, type b as c }` / `* as ns` / 默认导入归一成被导入的符号名列表。 */
function parseImportedSymbols(clause: string): string[] {
  const brace = /\{([\s\S]*?)\}/.exec(clause)
  if (brace !== null) {
    return brace[1]!
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '')
      .map((part) =>
        part
          .replace(/^type\s+/, '')
          .split(/\s+as\s+/)[0]!
          .trim(),
      )
      .filter((part) => part !== '')
  }
  const star = /\*\s+as\s+(\w+)/.exec(clause)
  if (star !== null) return [`*:${star[1]}`]
  const defaultName = clause.trim()
  return defaultName === '' ? [] : [`default:${defaultName}`]
}

/**
 * 抽取静态 import / export-from / 动态 import() / require() 的模块说明符（跨行 import 也覆盖）。
 * 静态语句按「语句起点 → 第一个引号」切片解析（不写带 `[\s\S]*?` + `\s+` 的贪婪正则，
 * 避免 ESLint regexp/no-super-linear-backtracking，也避免把普通字符串误当说明符）。
 */
function extractModuleImports(text: string): ModuleImport[] {
  const code = stripComments(text)
  const refs: ModuleImport[] = []

  const statementStart = /(?:^|[;\n])[ \t]*(import|export)(?=[\s{*'"])/g
  for (const matched of code.matchAll(statementStart)) {
    const keywordStart = (matched.index ?? 0) + matched[0].length - matched[1]!.length
    const chunk = code.slice(keywordStart, keywordStart + 4000)
    const quoteIndex = chunk.search(/['"]/)
    if (quoteIndex < 0) continue
    const before = chunk.slice(0, quoteIndex)
    if (matched[1] === 'export' && !/\bfrom[ \t]*$/.test(before)) continue
    const specifier = /^['"]([^'"]+)['"]/.exec(chunk.slice(quoteIndex))
    if (specifier === null) continue
    const clause = before
      .replace(/^(?:import|export)[ \t]+/, '')
      .replace(/^type[ \t]+/, '')
      .replace(/[ \t]+from[ \t]*$/, '')
    refs.push({
      specifier: specifier[1]!,
      imported: matched[1] === 'import' ? parseImportedSymbols(clause) : [],
    })
  }

  for (const matched of code.matchAll(/\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    refs.push({ specifier: matched[1]!, imported: [] })
  }
  return refs
}

function isSignSdkSpecifier(specifier: string): boolean {
  return specifier === SIGN_SDK || specifier.startsWith(`${SIGN_SDK}/`)
}

const sourceFiles: SourceFile[] = listSourceFiles(SRC_DIR)
  .map((full) => ({
    file: relative(SRC_DIR, full).replaceAll('\\', '/'),
    text: readFileSync(full, 'utf8'),
  }))
  .sort((left, right) => left.file.localeCompare(right.file))

const byFile = new Map(sourceFiles.map((entry) => [entry.file, entry] as const))

function signSdkImports(entry: SourceFile): ModuleImport[] {
  return extractModuleImports(entry.text).filter((ref) => isSignSdkSpecifier(ref.specifier))
}

describe('@walnut/request 边界红线：sign-sdk 唯一例外 + 无传输/会话/DOM 依赖', () => {
  it('扫描面非空且覆盖预期基线文件（目录 / 后缀口径改坏时守卫必须红，而不是空集放行）', () => {
    expect(sourceFiles.length).toBeGreaterThanOrEqual(15)
    for (const file of [
      'response-sign.ts',
      'runtime.ts',
      'axios.ts',
      'fetch.ts',
      'types.ts',
      'code-policy.ts',
    ]) {
      expect(byFile.has(file), `扫描面缺少基线源码 ${file}`).toBe(true)
    }
    // 扫描器自检：多行 import / 动态 import 都能被识别（否则「零 sign-sdk」可能只是没扫到）。
    expect(
      extractModuleImports(
        "import {\n  a,\n  b as c,\n} from '@walnut/sign-sdk'\nconst x = await import('axios')",
      ),
    ).toEqual([
      { specifier: '@walnut/sign-sdk', imported: ['a', 'b'] },
      { specifier: 'axios', imported: [] },
    ])
    expect(extractModuleImports("const z = 1 // import('@walnut/sign-sdk')")).toEqual([])
  })

  it('sign-sdk 唯一允许的消费点是 response-sign.ts，且只取 5 个纯无状态 crypto 原语', () => {
    const consumers = sourceFiles
      .filter((entry) => signSdkImports(entry).length > 0)
      .map((entry) => entry.file)
    expect(consumers).toEqual([SIGN_SDK_ALLOWED_FILE])

    const allowed = byFile.get(SIGN_SDK_ALLOWED_FILE)!
    const refs = signSdkImports(allowed)
    expect(refs.length).toBe(1)
    expect(refs[0]!.specifier).toBe(SIGN_SDK)
    expect([...refs[0]!.imported].sort()).toEqual([...SIGN_SDK_ALLOWED_PRIMITIVES].sort())
  })

  it('其它 request 源码零 sign-sdk（不得带入 session / auth signer 或 transport 状态）', () => {
    const offenders = sourceFiles
      .filter((entry) => entry.file !== SIGN_SDK_ALLOWED_FILE)
      .flatMap((entry) => signSdkImports(entry).map((ref) => `${entry.file} -> ${ref.specifier}`))
    expect(offenders).toEqual([])
  })

  it('response-sign.ts 不 import axios / @walnut/http / auth SDK / node:* / UI，也不读 DOM 全局', () => {
    const entry = byFile.get(SIGN_SDK_ALLOWED_FILE)!
    const banned = extractModuleImports(entry.text)
      .filter((ref) => RESPONSE_SIGN_BANNED_SPECIFIER.test(ref.specifier))
      .map((ref) => ref.specifier)
    expect(banned).toEqual([])

    const code = maskStringLiterals(stripComments(entry.text))
    expect(code.match(DOM_GLOBAL_PATTERN) ?? []).toEqual([])
    expect(code.match(/\baxios\b/) ?? []).toEqual([])
    // 自检：注释里提 axios 不算违规（文件头在讲 transport 交出原始文本），但代码里出现要抓。
    expect(stripComments('// axios 负责传输\nconst ok = 1')).not.toMatch(/\baxios\b/)
    expect(stripComments('const client = axios.create()')).toMatch(/\baxios\b/)
  })

  it('axios / @walnut/http 只允许出现在 axios.ts transport 适配器里', () => {
    const offenders = sourceFiles.flatMap((entry) =>
      entry.file === 'axios.ts'
        ? []
        : extractModuleImports(entry.text)
            .filter((ref) => TRANSPORT_ONLY_MODULES.has(ref.specifier))
            .map((ref) => `${entry.file} -> ${ref.specifier}`),
    )
    expect(offenders).toEqual([])
    // 正对照：axios.ts 确实被扫到了（否则上面的空数组可能只是匹配口径失效）。
    expect(
      extractModuleImports(byFile.get('axios.ts')!.text).some((ref) => ref.specifier === 'axios'),
    ).toBe(true)
  })

  it('响应签名常量与共享契约 / canonical sign-v2 同源（副本不得漂移）', () => {
    expect(RESPONSE_SIGN_RAW_PREFIX).toBe(CONTRACT_RESPONSE_SIGN_RAW_PREFIX)
    expect(RESPONSE_SIGN_HKDF_INFO_PREFIX).toBe(CONTRACT_RESPONSE_SIGN_HKDF_INFO_PREFIX)
    expect(RESPONSE_SIGN_EPOCH_MS).toBe(SIGN_V2_EPOCH_MS)
  })
})

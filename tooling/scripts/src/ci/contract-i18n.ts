/**
 * `pnpm walnut contract:i18n` —— i18n 生成物 parity 门禁，C12 从 server 的
 * `apps/api/test/architecture/i18n-generated.drift.spec.ts` 迁入。
 *
 * `apps/server/libs/types/src/i18n.generated.d.ts` 由 `nestjs-i18n` 的类型生成器从
 * `apps/server/apps/api/src/i18n/` 的 JSON 产出，是 `I18nPath` 的唯一真源 —— 但它**没有
 * 任何守卫**：新增 / 删除 JSON 键后忘了重新生成（或生成后没提交），`t('response.40402')`
 * 之类就会在类型层面消失（若有人用 `as never` 绕过，运行期直接回 key 原文）。历史上这份
 * 生成物长期漂移 50+ 键，没有任何红过。
 *
 * 判据（双向，与原 spec 一一对应）：
 * - 生成物有、JSON 没有 → 生成物过期（或 JSON 被删键没重生成）；
 * - JSON 有、生成物没有 → 生成物缺键（新键不可被类型消费）；
 * - 两个语言目录（zh_CN / en_US）**各自**与生成物全等 —— 同时钉住语言间键集一致；
 * - response namespace 与 contract 响应码同源：两个语言都必须覆盖全部业务码（除 20000）
 *   —— 生成物 parity 管不到「两边同时缺一个码」的情况。
 *
 * 迁入时的唯一口径变化：contract 响应码从**运行期 import** 改为**源码解析**
 * （`response-code.ts` 的 `WalnutAdminConstAppResponseCode = { KEY: 数字 }`）—— 与 D11
 * 「tooling 侧用源码解析获取 contract 运行时值，不 import dist」一致。
 *
 * 解析口径：
 * - JSON 用 `JSON.parse` 展平成叶子路径（**用段数组序列化**比较：`{"a.b": "x"}` 与
 *   `{"a": {"b": "x"}}` 在类型层面是两种形态，生成物里前者是一个带点的键）；
 * - `.d.ts` 用递归下降解析 `export type I18nTranslations = { … }` 的对象字面量
 *   （只认 `"key": string;` / 嵌套对象；变量引用 / 交叉类型直接 fail，不静默漏）；
 * - 值必须是字符串叶子：数组 / 数字 / 布尔 / null 一律判红（i18n 只交付字符串）。
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { ViolationError } from '../lib/errors.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'
import { stripComments } from './route-scan.ts'

export const I18N_ROOT = 'apps/server/apps/api/src/i18n'
export const I18N_GENERATED_FILE = 'apps/server/libs/types/src/i18n.generated.d.ts'
/** contract 响应码的源码路径（不 import 运行时：只读数字字面量对象） */
export const CONTRACT_RESPONSE_CODE_FILE = 'packages/platform-any/contract/src/response-code.ts'
/** 业务码约定：5 位数字（前三位 HTTP 语义 + 后两位细分）。解析时逐个校验，不靠正则静默漏掉。 */
const BUSINESS_CODE_PATTERN = /^\d{5}$/

/** 解析器遇到「不支持的形态 / 无法解析的输入」时抛这个（改代码就能过，不是脚本崩了） */
export class I18nScanError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'I18nScanError'
  }
}

function fail(message: string): never {
  throw new I18nScanError(message)
}

/**
 * 从 contract 源码解析「需要翻译的业务错误码」（除 SUCCESS）。
 *
 * 与 i18n 其余判据同一口径：找不到常量块 / 一个码都没解析到 ⇒ 抛（空码表会让
 * 「错误码翻译覆盖」永远通过）。SUCCESS 的码值从**解析结果**取（不再硬编码 20000）：
 * 码表改值时这里跟着走，不会出现「硬编码的旧成功码被当成错误码要求翻译」。
 */
export function parseTranslatedErrorCodes(text: string): string[] {
  const stripped = stripComments(text)
  const block = /export const WalnutAdminConstAppResponseCode\s*=\s*\{([\s\S]*?)\}\s*as const/.exec(
    stripped,
  )?.[1]
  if (block === undefined)
    throw new I18nScanError(
      `${CONTRACT_RESPONSE_CODE_FILE} 里找不到 \`export const WalnutAdminConstAppResponseCode = { … } as const\``,
    )

  // 先按「任意整数」收键值，再逐个校验位数：写错成 4 位 / 6 位时 fail loudly，
  // 而不是让 `\d{5}` 静默跳过该键（那会让「翻译覆盖」少一个码却仍然绿）。
  const entries = [...block.matchAll(/\b([A-Z][A-Z0-9_]*)\s*:\s*(\d+)\b/g)].map((match) => ({
    key: match[1]!,
    code: Number(match[2]),
  }))
  for (const entry of entries) {
    if (!BUSINESS_CODE_PATTERN.test(String(entry.code)))
      throw new I18nScanError(
        `${CONTRACT_RESPONSE_CODE_FILE} 的 ${entry.key}: ${entry.code} 不是 5 位业务码` +
          '（约定：前三位 HTTP 语义 + 后两位细分）',
      )
  }

  const successCode = entries.find((entry) => entry.key === 'SUCCESS')?.code
  if (successCode === undefined)
    throw new I18nScanError(
      `${CONTRACT_RESPONSE_CODE_FILE} 里找不到 SUCCESS 码 —— 无法判定哪个码不要求翻译`,
    )

  const codes = entries
    .filter((entry) => entry.key !== 'SUCCESS' && entry.code !== successCode)
    .map((entry) => String(entry.code))

  if (codes.length === 0)
    throw new I18nScanError(
      `${CONTRACT_RESPONSE_CODE_FILE} 里没有解析到任何业务错误码 —— 空码表会让翻译覆盖判据失效`,
    )

  return codes
}

/** 读取真实仓库的待翻译错误码（用例的默认值；夹具根目录自带一份 response-code.ts） */
export function loadTranslatedErrorCodes(repoRoot = REPO_ROOT): readonly string[] {
  return parseTranslatedErrorCodes(
    readFileSync(join(repoRoot, CONTRACT_RESPONSE_CODE_FILE), 'utf8'),
  )
}

/** 缺翻译的错误码（纯函数；真实断言与篡改自测共用同一实现） */
export function collectUncoveredResponseCodes(
  keys: ReadonlySet<string>,
  codes: readonly string[] = loadTranslatedErrorCodes(),
): string[] {
  return codes.filter((code) => !keys.has(code))
}

/** 段数组 → 稳定可比较的键（`\u0000` 不会出现在键名里，避免点号歧义） */
function serializePath(segments: readonly string[]): string {
  return segments.join('\u0000')
}

export function pathSegmentsOf(serialized: string): string[] {
  return serialized.split('\u0000')
}

export interface II18nJsonLeaf {
  /** 段数组序列化后的键 */
  key: string
  /** 原始段（报错用） */
  segments: string[]
}

/** 展平一条 JSON：叶子必须是字符串，对象递归，其它类型直接判红 */
export function flattenI18nJson(
  value: unknown,
  label: string,
  segments: string[] = [],
): II18nJsonLeaf[] {
  if (typeof value === 'string')
    return segments.length === 0 ? [] : [{ key: serializePath(segments), segments: [...segments] }]

  if (value === null || typeof value !== 'object' || Array.isArray(value))
    fail(
      `${label} 的键 ${segments.join('.') || '<root>'} 必须是字符串叶子` +
        `（收到 ${Array.isArray(value) ? 'array' : typeof value}）—— i18n 只交付字符串`,
    )

  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    flattenI18nJson(child, label, [...segments, key]),
  )
}

interface IGeneratedParserState {
  text: string
  index: number
  label: string
}

function skipWhitespace(state: IGeneratedParserState): void {
  while (state.index < state.text.length && /\s/.test(state.text[state.index] ?? '')) state.index++
}

function readQuotedKey(state: IGeneratedParserState): string {
  const { text } = state
  if (text[state.index] !== '"')
    fail(
      `${state.label}: 在位置 ${state.index} 期望双引号键（生成物格式变化了？）—— ` +
        `实际 ${JSON.stringify(text.slice(state.index, state.index + 24))}`,
    )

  let key = ''
  state.index++
  for (; state.index < text.length; state.index++) {
    const char = text[state.index]
    if (char === '\\') {
      key += text[state.index + 1] ?? ''
      state.index++
      continue
    }
    if (char === '"') {
      state.index++
      return key
    }
    key += char
  }

  fail(`${state.label}: 字符串键没有闭合`)
}

/** 解析 `{ … }`；返回全部叶子路径的段数组 */
function parseGeneratedObject(state: IGeneratedParserState, prefix: string[] = []): string[][] {
  skipWhitespace(state)
  if (state.text[state.index] !== '{') fail(`${state.label}: 在位置 ${state.index} 期望 \`{\``)

  state.index++
  const leaves: string[][] = []

  for (;;) {
    skipWhitespace(state)
    if (state.text[state.index] === '}') {
      state.index++
      return leaves
    }

    const key = readQuotedKey(state)
    skipWhitespace(state)
    if (state.text[state.index] !== ':')
      fail(`${state.label}: 键 ${JSON.stringify(key)} 后缺少 \`:\``)
    state.index++
    skipWhitespace(state)

    if (state.text[state.index] === '{') {
      leaves.push(...parseGeneratedObject(state, [...prefix, key]))
    } else {
      // 叶子：必须是 `string`（生成器只写 string；联合 / 交叉 / 变量引用一律 fail）
      const rest = state.text.slice(state.index)
      const match = /^string\b/.exec(rest)
      if (match === null)
        fail(
          `${state.label}: 键 ${JSON.stringify(key)} 的类型不是 \`string\`（生成物形态变化了？）—— ` +
            `实际 ${JSON.stringify(rest.slice(0, 32))}`,
        )
      state.index += match[0].length
      leaves.push([...prefix, key])
    }

    skipWhitespace(state)
    if (state.text[state.index] === ';' || state.text[state.index] === ',') state.index++
  }
}

/** 解析生成物：返回 namespace → 叶子键集（序列化后的路径） */
export function parseGeneratedI18n(text: string): Map<string, Set<string>> {
  const state: IGeneratedParserState = {
    text: stripComments(text),
    index: 0,
    label: 'i18n.generated.d.ts',
  }

  const declaration = /export type I18nTranslations\s*=\s*/.exec(state.text)
  if (declaration === null) fail('i18n.generated.d.ts 里找不到 `export type I18nTranslations = …`')

  state.index = (declaration.index ?? 0) + declaration[0].length
  skipWhitespace(state)
  if (state.text[state.index] !== '{') fail('I18nTranslations 不是对象字面量（生成物形态变化了？）')

  // 顶层对象的每个成员是一个 namespace
  state.index++
  const result = new Map<string, Set<string>>()

  for (;;) {
    skipWhitespace(state)
    if (state.text[state.index] === '}') break

    const namespace = readQuotedKey(state)
    skipWhitespace(state)
    if (state.text[state.index] !== ':')
      fail(`i18n.generated.d.ts: namespace ${JSON.stringify(namespace)} 后缺少 \`:\``)
    state.index++
    skipWhitespace(state)
    if (state.text[state.index] !== '{')
      fail(`i18n.generated.d.ts: namespace ${JSON.stringify(namespace)} 不是对象`)

    const leaves = parseGeneratedObject(state, [])
    result.set(namespace, new Set(leaves.map(serializePath)))

    skipWhitespace(state)
    if (state.text[state.index] === ';' || state.text[state.index] === ',') state.index++
  }

  if (result.size === 0) fail('i18n.generated.d.ts 解析到 0 个 namespace')

  return result
}

/** 读取一个语言目录下的全部 namespace JSON（文件 → 叶子键集） */
export function loadLocaleNamespaces(
  localeDir: string,
  repoRoot = REPO_ROOT,
): Map<string, Set<string>> {
  const label = relative(repoRoot, localeDir).split('\\').join('/')
  if (!existsSync(localeDir)) fail(`${label} 不存在（i18n 语言目录被移动 / 改名了？）`)

  const result = new Map<string, Set<string>>()
  for (const file of readdirSync(localeDir)
    .filter((name) => name.endsWith('.json'))
    .sort()) {
    const namespace = file.replace(/\.json$/, '')
    const text = readFileSync(join(localeDir, file), 'utf8')
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      fail(`${label}/${file} 不是合法 JSON：${(error as Error).message}`)
    }

    const leaves = flattenI18nJson(parsed, `${label}/${file}`)
    if (leaves.length === 0) fail(`${label}/${file} 解析到 0 个字符串叶子`)

    result.set(namespace, new Set(leaves.map((leaf) => leaf.key)))
  }

  return result
}

/** 双向 diff（纯函数；篡改自测与真实断言共用） */
export function diffKeySets(
  leftLabel: string,
  left: ReadonlySet<string>,
  rightLabel: string,
  right: ReadonlySet<string>,
): string[] {
  const problems: string[] = []
  for (const key of [...left].sort())
    if (!right.has(key))
      problems.push(`${leftLabel} 有、${rightLabel} 没有：${pathSegmentsOf(key).join('.')}`)
  for (const key of [...right].sort())
    if (!left.has(key))
      problems.push(`${rightLabel} 有、${leftLabel} 没有：${pathSegmentsOf(key).join('.')}`)
  return problems
}

export interface II18nFinding {
  file: string
  detail: string
}

/** 语种目录（顺序即报告顺序） */
export const LOCALES = ['zh_CN', 'en_US'] as const

export interface ILocaleData {
  zh_CN: Map<string, Set<string>>
  en_US: Map<string, Set<string>>
}

/**
 * 收集全部问题（纯函数式：给个仓库根就能跑，便于用例拿临时目录构造反例）。
 *
 * `errorCodes` 缺省从 `repoRoot` 的 contract 源码解析（夹具根目录自带一份
 * response-code.ts —— 判定来源不借用真实仓库）。
 */
export function collectFindings(
  repoRoot = REPO_ROOT,
  errorCodes: readonly string[] = loadTranslatedErrorCodes(repoRoot),
): II18nFinding[] {
  const generated = parseGeneratedI18n(readFileSync(join(repoRoot, I18N_GENERATED_FILE), 'utf8'))
  const localeData = {
    zh_CN: loadLocaleNamespaces(join(repoRoot, I18N_ROOT, 'zh_CN'), repoRoot),
    en_US: loadLocaleNamespaces(join(repoRoot, I18N_ROOT, 'en_US'), repoRoot),
  } satisfies ILocaleData

  const findings: II18nFinding[] = []
  const add = (file: string, detail: string): void => {
    findings.push({ file, detail })
  }

  // 基础面非空（生成物 / JSON 任一解析为空时必须报警）
  if (generated.size === 0) add(I18N_GENERATED_FILE, '生成物的 namespace 数为 0')
  for (const locale of LOCALES) {
    const data = localeData[locale]
    if (data.size === 0) add(`${I18N_ROOT}/${locale}`, `${locale} 的 namespace 数为 0`)
    // response 是全站错误码的翻译面，必须至少百级键
    if ((data.get('response')?.size ?? 0) <= 10)
      add(`${I18N_ROOT}/${locale}/response.json`, `${locale} 的 response 键数偏少（≤ 10）`)
  }

  // namespace 集合全等（生成物 ↔ 每个语言目录）
  const generatedNamespaces = new Set(generated.keys())
  for (const locale of LOCALES) {
    const namespaces = new Set(localeData[locale].keys())
    for (const problem of diffKeySets(
      'i18n.generated.d.ts',
      generatedNamespaces,
      locale,
      namespaces,
    ))
      add(
        `${I18N_ROOT}/${locale}`,
        `${locale} 的 namespace 与生成物不一致（新增 / 删除了 JSON 文件却没重新生成？）：${problem}`,
      )
  }

  // 每个 namespace 的键集与生成物全等（两个语言各自比）
  for (const [namespace, generatedKeys] of [...generated.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    for (const locale of LOCALES) {
      const jsonKeys = localeData[locale].get(namespace)
      if (jsonKeys === undefined) continue // namespace 缺整份文件由上一段报
      for (const problem of diffKeySets(
        `${locale}/${namespace}.json`,
        jsonKeys,
        `i18n.generated.d.ts#${namespace}`,
        generatedKeys,
      ))
        add(`${I18N_ROOT}/${locale}/${namespace}.json`, problem)
    }
  }

  // 错误码翻译覆盖：response namespace 的键集必须覆盖 contract 响应码 enum 的每一个业务码
  // —— 缺一个就是运行期把 i18n key 原文吐给用户。原实现只比 zh vs en，两个语言同时缺同一个
  // 码时全绿（C4 review P2-1）。
  if (errorCodes.length <= 10) add(CONTRACT_RESPONSE_CODE_FILE, 'contract 错误码数偏少（≤ 10）')
  for (const locale of LOCALES) {
    const keys = localeData[locale].get('response') ?? new Set<string>()
    for (const code of collectUncoveredResponseCodes(keys, errorCodes))
      add(
        `${I18N_ROOT}/${locale}/response.json`,
        `缺少错误码 ${code} 的翻译（页面会显示 i18n key 原文）—— 补 JSON 后重新生成 i18n.generated.d.ts`,
      )
  }

  // 原双语一致断言保留：两个语言必须有同一套 response 键
  const zhResponse = localeData.zh_CN.get('response') ?? new Set<string>()
  const enResponse = localeData.en_US.get('response') ?? new Set<string>()
  for (const problem of diffKeySets(
    'zh_CN/response.json',
    zhResponse,
    'en_US/response.json',
    enResponse,
  ))
    add(`${I18N_ROOT}/zh_CN/response.json`, problem)

  return findings
}

export function main(): void {
  const repoRoot = REPO_ROOT
  out('i18n 生成物 parity：apps/server/apps/api/src/i18n/* ↔ libs/types/src/i18n.generated.d.ts')

  let findings: II18nFinding[]
  let generated: Map<string, Set<string>>
  let errorCodes: readonly string[]
  try {
    generated = parseGeneratedI18n(readFileSync(join(repoRoot, I18N_GENERATED_FILE), 'utf8'))
    errorCodes = loadTranslatedErrorCodes(repoRoot)
    findings = collectFindings(repoRoot, errorCodes)
  } catch (error) {
    if (error instanceof I18nScanError)
      throw new ViolationError(`i18n 解析器无法解析输入（改代码 / 重新生成）：${error.message}`)
    throw error
  }

  out(
    `  生成物 ${generated.size} 个 namespace / contract 错误码 ${errorCodes.length} 个 / 语言 zh_CN + en_US`,
  )

  if (findings.length === 0) {
    line(
      'ok',
      'i18n JSON 与生成物双向全等（两种语言各自比）、zh_CN / en_US 的 response 都覆盖 contract 全部业务码',
    )
    return
  }

  for (const finding of findings) lineErr('violation', `${finding.file}\n    ${finding.detail}`)
  err(
    '\n生成物是 I18nPath 的唯一真源：改完 JSON 要重新跑生成（nestjs-i18n 插件）并提交；' +
      '两个语言必须同键集，且 response 覆盖 contract 的全部业务码。',
  )
  throw new ViolationError(`i18n parity 有 ${findings.length} 处问题（明细见上）`)
}

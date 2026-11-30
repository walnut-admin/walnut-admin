import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { stripComments } from './route-scan'

/**
 * i18n 生成物 parity 守卫（C4 / C0 review 挂账转正）。
 *
 * `apps/server/libs/types/src/i18n.generated.d.ts` 由 `nestjs-i18n` 的类型生成器从
 * `apps/api/src/i18n/` 的 JSON 产出，是 `I18nPath` 的唯一真源 —— 但它**没有任何守卫**：
 * 新增 / 删除 JSON 键后忘了重新生成（或生成后没提交），`t('response.40402')` 之类就会
 * 在类型层面消失（若有人用 `as never` 绕过，运行期直接回 key 原文）。历史上这份生成物
 * 长期漂移 50+ 键，没有任何红过。
 *
 * 判据（双向）：
 * - 生成物有、JSON 没有 → 生成物过期（或 JSON 被删键没重生成）；
 * - JSON 有、生成物没有 → 生成物缺键（新键不可被类型消费）；
 * - 两个语言目录（zh_CN / en_US）**各自**与生成物全等 —— 同时钉住语言间键集一致。
 * - response namespace 与 contract 响应码 enum 同源：两个语言都必须覆盖全部业务码
 *   （除 20000）—— 生成物 parity 管不到「两边同时缺一个码」的情况。
 *
 * 解析口径（照 check-seed 的源码/文件解析手法）：
 * - JSON 用 `JSON.parse` 展平成叶子路径（**用段数组序列化**比较：`{"a.b": "x"}` 与
 *   `{"a": {"b": "x"}}` 在类型层面是两种形态，生成物里前者是一个带点的键）；
 * - `.d.ts` 用递归下降解析 `export type I18nTranslations = { … }` 的对象字面量
 *   （只认 `"key": string;` / 嵌套对象；变量引用 / 交叉类型直接 fail，不静默漏）；
 * - 值必须是字符串叶子：数组 / 数字 / 布尔 / null 一律判红（i18n 只交付字符串）。
 */

export const I18N_ROOT = join(process.cwd(), 'apps/api/src/i18n')
export const I18N_GENERATED_FILE = join(process.cwd(), 'libs/types/src/i18n.generated.d.ts')

/**
 * 全站业务错误码（contract 响应码 enum 去掉 20000 SUCCESS）—— response namespace 的
 * 翻译面必须**逐码覆盖**它。生成物 parity 只保证「JSON ↔ d.ts 一致」，两个语言都缺同一个
 * 码时照样全绿；这里把「码表 → 翻译」这条真正的运行期依赖钉住。
 */
export const TRANSLATED_ERROR_CODES: readonly string[] = Object.values(
  WalnutAdminConstAppResponseCode,
)
  .filter((code) => code !== WalnutAdminConstAppResponseCode.SUCCESS)
  .map(String)

/** 缺翻译的错误码（纯函数；真实断言与篡改自测共用同一实现） */
export function collectUncoveredResponseCodes(
  keys: ReadonlySet<string>,
  codes: readonly string[] = TRANSLATED_ERROR_CODES,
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
    expect.fail(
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
    expect.fail(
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

  expect.fail(`${state.label}: 字符串键没有闭合`)
}

/** 解析 `{ … }`；返回全部叶子路径的段数组 */
function parseGeneratedObject(state: IGeneratedParserState, prefix: string[] = []): string[][] {
  skipWhitespace(state)
  if (state.text[state.index] !== '{')
    expect.fail(`${state.label}: 在位置 ${state.index} 期望 \`{\``)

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
      expect.fail(`${state.label}: 键 ${JSON.stringify(key)} 后缺少 \`:\``)
    state.index++
    skipWhitespace(state)

    if (state.text[state.index] === '{') {
      leaves.push(...parseGeneratedObject(state, [...prefix, key]))
    } else {
      // 叶子：必须是 `string`（生成器只写 string；联合 / 交叉 / 变量引用一律 fail）
      const rest = state.text.slice(state.index)
      const match = /^string\b/.exec(rest)
      if (match === null)
        expect.fail(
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
  if (declaration === null)
    expect.fail('i18n.generated.d.ts 里找不到 `export type I18nTranslations = …`')

  state.index = (declaration.index ?? 0) + declaration[0].length
  skipWhitespace(state)
  if (state.text[state.index] !== '{')
    expect.fail('I18nTranslations 不是对象字面量（生成物形态变化了？）')

  // 顶层对象的每个成员是一个 namespace
  state.index++
  const result = new Map<string, Set<string>>()

  for (;;) {
    skipWhitespace(state)
    if (state.text[state.index] === '}') break

    const namespace = readQuotedKey(state)
    skipWhitespace(state)
    if (state.text[state.index] !== ':')
      expect.fail(`i18n.generated.d.ts: namespace ${JSON.stringify(namespace)} 后缺少 \`:\``)
    state.index++
    skipWhitespace(state)
    if (state.text[state.index] !== '{')
      expect.fail(`i18n.generated.d.ts: namespace ${JSON.stringify(namespace)} 不是对象`)

    const leaves = parseGeneratedObject(state, [])
    result.set(namespace, new Set(leaves.map(serializePath)))

    skipWhitespace(state)
    if (state.text[state.index] === ';' || state.text[state.index] === ',') state.index++
  }

  if (result.size === 0) expect.fail('i18n.generated.d.ts 解析到 0 个 namespace')

  return result
}

/** 读取一个语言目录下的全部 namespace JSON（文件 → 叶子键集） */
export function loadLocaleNamespaces(localeDir: string): Map<string, Set<string>> {
  const label = relative(process.cwd(), localeDir).split('\\').join('/')
  if (!existsSync(localeDir)) expect.fail(`${label} 不存在（i18n 语言目录被移动 / 改名了？）`)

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
      expect.fail(`${label}/${file} 不是合法 JSON：${(error as Error).message}`)
    }

    const leaves = flattenI18nJson(parsed, `${label}/${file}`)
    if (leaves.length === 0) expect.fail(`${label}/${file} 解析到 0 个字符串叶子`)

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

describe('i18n 生成物 parity（apps/api/src/i18n/* ↔ libs/types/src/i18n.generated.d.ts）', () => {
  const generated = parseGeneratedI18n(readFileSync(I18N_GENERATED_FILE, 'utf8'))
  const locales = ['zh_CN', 'en_US'] as const
  const localeData = new Map(
    locales.map((locale) => [locale, loadLocaleNamespaces(join(I18N_ROOT, locale))]),
  )

  it('基础面非空（生成物 / JSON 任一解析为空时必须报警）', () => {
    expect(generated.size, '生成物的 namespace 数').toBeGreaterThan(0)
    for (const locale of locales) {
      const data = localeData.get(locale)!
      expect(data.size, `${locale} 的 namespace 数`).toBeGreaterThan(0)
      // response 是全站错误码的翻译面，必须至少百级键
      expect(data.get('response')?.size ?? 0, `${locale} 的 response 键数`).toBeGreaterThan(10)
    }
  })

  it('namespace 集合全等（生成物 ↔ 每个语言目录）', () => {
    const generatedNamespaces = new Set(generated.keys())
    for (const locale of locales) {
      const namespaces = new Set(localeData.get(locale)!.keys())
      expect(
        diffKeySets('i18n.generated.d.ts', generatedNamespaces, locale, namespaces),
        `${locale} 的 namespace 与生成物不一致（新增 / 删除了 JSON 文件却没重新生成？）`,
      ).toEqual([])
    }
  })

  it('每个 namespace 的键集与生成物全等（两个语言各自比）', () => {
    const problems: string[] = []
    for (const [namespace, generatedKeys] of [...generated.entries()].sort(([left], [right]) =>
      left.localeCompare(right),
    )) {
      for (const locale of locales) {
        const jsonKeys = localeData.get(locale)!.get(namespace)
        if (jsonKeys === undefined) continue // namespace 缺整份文件由上一用例报
        problems.push(
          ...diffKeySets(
            `${locale}/${namespace}.json`,
            jsonKeys,
            `i18n.generated.d.ts#${namespace}`,
            generatedKeys,
          ),
        )
      }
    }

    expect(
      problems,
      'i18n JSON 与生成物键集漂移：改完 JSON 后重新跑生成（nestjs-i18n 插件），' +
        '并提交 i18n.generated.d.ts',
    ).toEqual([])
  })

  it('篡改自测：从生成物里删掉一个键后必须报缺（证明双向 diff 不是空转）', () => {
    const generatedText = readFileSync(I18N_GENERATED_FILE, 'utf8')
    const tamperedText = generatedText.replace(/\n\s*"40402": string;/, '')
    expect(tamperedText, '篡改锚点没命中（生成物里 40402 键被移除了？同步本自测）').not.toBe(
      generatedText,
    )

    const tampered = parseGeneratedI18n(tamperedText)
    const problems = diffKeySets(
      'i18n.generated.d.ts#response',
      tampered.get('response')!,
      'zh_CN/response.json',
      localeData.get('zh_CN')!.get('response')!,
    )
    expect(
      problems.some((problem) =>
        problem.includes('zh_CN/response.json 有、i18n.generated.d.ts#response 没有：40402'),
      ),
      `删掉 40402 后必须报「JSON 有、生成物没有」，实际：${problems.join(' | ')}`,
    ).toBe(true)
  })

  it('篡改自测：JSON 多出一个键（生成物没有）也必须报红', () => {
    const jsonKeys = localeData.get('zh_CN')!.get('index')!
    const tampered = new Set([...jsonKeys, serializePath(['brandNewKey'])])
    const problems = diffKeySets(
      'zh_CN/index.json',
      tampered,
      'i18n.generated.d.ts#index',
      generated.get('index')!,
    )
    expect(
      problems.some((problem) => problem.includes('brandNewKey')),
      `多出 brandNewKey 后必须报红，实际：${problems.join(' | ')}`,
    ).toBe(true)
  })

  it('错误码翻译覆盖：zh_CN / en_US 的 response.json 都覆盖 contract 全部错误码（除 20000）', () => {
    // 真正的判据是「码表 ⊆ 翻译」：response namespace 的键集必须覆盖 contract 响应码
    // enum 的每一个业务码 —— 缺一个就是运行期把 i18n key 原文吐给用户。原实现只比
    // zh vs en，两个语言同时缺同一个码时全绿（spec 名不副实，C4 review P2-1）。
    expect(TRANSLATED_ERROR_CODES.length, 'contract 错误码数（除 20000）').toBeGreaterThan(10)

    for (const locale of locales) {
      const keys = localeData.get(locale)!.get('response')!
      expect(
        collectUncoveredResponseCodes(keys),
        `${locale}/response.json 缺少这些错误码的翻译（页面会显示 i18n key 原文）—— ` +
          '补 JSON 后重新生成 i18n.generated.d.ts',
      ).toEqual([])
    }

    // 原双语一致断言保留：两个语言必须有同一套 response 键
    expect(
      diffKeySets(
        'zh_CN/response.json',
        localeData.get('zh_CN')!.get('response')!,
        'en_US/response.json',
        localeData.get('en_US')!.get('response')!,
      ),
    ).toEqual([])
  })

  it('篡改自测：从 zh_CN/response.json 删掉一个错误码键后必须报缺翻译', () => {
    const anchor = String(WalnutAdminConstAppResponseCode.NOT_FOUND_ROUTE_NOT_FOUND)
    const tampered = new Set(localeData.get('zh_CN')!.get('response'))
    expect(tampered.has(anchor), `篡改锚点 ${anchor} 不在 zh_CN/response.json 里`).toBe(true)
    tampered.delete(anchor)

    const missing = collectUncoveredResponseCodes(tampered)
    expect(
      missing,
      `删掉 ${anchor} 后必须报缺翻译，实际：${missing.join(' | ') || '（空）'}`,
    ).toContain(anchor)
  })
})

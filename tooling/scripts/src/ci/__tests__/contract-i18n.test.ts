/**
 * `contract-i18n`（`pnpm walnut contract:i18n`）的用例 —— C12 从 server 的
 * `i18n-generated.drift.spec.ts` 迁移并改写为「夹具目录 + 纯函数」形态。
 *
 * 覆盖：生成物 ↔ 双语 JSON 的双向全等、contract 业务码的翻译覆盖、以及解析失败
 * （非字符串叶子 / 生成物形态变化 / 空码表）必须 fail loudly。夹具是一棵最小仓库树。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import {
  collectFindings,
  collectUncoveredResponseCodes,
  CONTRACT_RESPONSE_CODE_FILE,
  diffKeySets,
  I18N_GENERATED_FILE,
  I18N_ROOT,
  I18nScanError,
  loadTranslatedErrorCodes,
  parseGeneratedI18n,
  parseTranslatedErrorCodes,
  pathSegmentsOf,
} from '../contract-i18n.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** 12 个业务码（> 10：判据的下限是百级 translation 面，夹具也要越过下限） */
const CODES = Array.from({ length: 12 }, (_, index) => String(40000 + index))

const CONTRACT = `export const WalnutAdminConstAppResponseCode = {
  SUCCESS: 20000,
${CODES.map((code) => `  CODE_${code}: ${code},`).join('\n')}
} as const
`

const GENERATED = `export type I18nTranslations = {
  "index": {
    "hello": string;
  };
  "response": {
${CODES.map((code) => `    "${code}": string;`).join('\n')}
  };
}
`

/** response namespace 的 JSON 体（值随意，判据只比键集） */
function responseJson(codes: readonly string[] = CODES): string {
  return `${JSON.stringify(Object.fromEntries(codes.map((code) => [code, `msg ${code}`])), null, 2)}\n`
}

interface FixtureOptions {
  generated?: string
  contract?: string
  zhIndex?: string
  enIndex?: string
  zhResponse?: string
  enResponse?: string
}

function makeRepo(options: FixtureOptions = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'walnut-contract-i18n-'))
  roots.push(root)
  const write = (rel: string, content: string): void => {
    const file = join(root, rel)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
  }

  write(CONTRACT_RESPONSE_CODE_FILE, options.contract ?? CONTRACT)
  write(I18N_GENERATED_FILE, options.generated ?? GENERATED)
  write(`${I18N_ROOT}/zh_CN/index.json`, options.zhIndex ?? `{ "hello": "你好" }\n`)
  write(`${I18N_ROOT}/en_US/index.json`, options.enIndex ?? `{ "hello": "hello" }\n`)
  write(`${I18N_ROOT}/zh_CN/response.json`, options.zhResponse ?? responseJson())
  write(`${I18N_ROOT}/en_US/response.json`, options.enResponse ?? responseJson())
  return root
}

describe('contract-i18n —— 真实仓库', () => {
  it('本仓当前零问题（这条会在 JSON / 生成物 / contract 码表漂移时先红）', () => {
    expect(collectFindings(REPO_ROOT)).toEqual([])
  })

  it('扫描面规模有下限（生成物 / 双语 response / 码表都不是空集）', () => {
    expect(loadTranslatedErrorCodes(REPO_ROOT).length).toBeGreaterThan(10)
    const generated = parseGeneratedI18n(readFileSync(join(REPO_ROOT, I18N_GENERATED_FILE), 'utf8'))
    expect(generated.size).toBeGreaterThan(0)
    expect(generated.get('response')?.size ?? 0).toBeGreaterThan(10)
  })
})

describe('contract-i18n —— 夹具正对照', () => {
  it('最小合法树（双语 JSON 与生成物全等 + response 覆盖全部业务码）零问题', () => {
    expect(collectFindings(makeRepo())).toEqual([])
  })
})

describe('contract-i18n —— 夹具反例（每条判据都要能红）', () => {
  it('生成物缺一个键 ⇒ 报「JSON 有、生成物没有」', () => {
    const details = collectFindings(
      makeRepo({
        generated: GENERATED.replace(`    "${CODES[0]}": string;\n`, ''),
      }),
    ).map((finding) => finding.detail)

    expect(
      details.some((detail) =>
        detail.includes(`zh_CN/response.json 有、i18n.generated.d.ts#response 没有：${CODES[0]}`),
      ),
    ).toBe(true)
  })

  it('json 多出一个键（生成物没有）⇒ 报红', () => {
    const details = collectFindings(
      makeRepo({ zhIndex: `{ "hello": "你好", "brandNewKey": "x" }\n` }),
    ).map((finding) => finding.detail)

    expect(details.some((detail) => detail.includes('brandNewKey'))).toBe(true)
  })

  it('zh_CN/response.json 缺一个业务码 ⇒ 报「缺翻译」（不是只比双语一致）', () => {
    const details = collectFindings(
      makeRepo({ zhResponse: responseJson(CODES.filter((code) => code !== CODES[5])) }),
    ).map((finding) => finding.detail)

    expect(details.some((detail) => detail.includes(`缺少错误码 ${CODES[5]} 的翻译`))).toBe(true)
  })

  it('非字符串叶子（数字 / 数组）⇒ 解析 fail loudly', () => {
    expect(() => collectFindings(makeRepo({ zhIndex: `{ "hello": 42 }\n` }))).toThrow(I18nScanError)
    expect(() => collectFindings(makeRepo({ zhIndex: `{ "hello": ["x"] }\n` }))).toThrow(
      I18nScanError,
    )
  })

  it('生成物叶子不是 string（形态变化）⇒ 解析 fail loudly', () => {
    expect(() =>
      collectFindings(
        makeRepo({ generated: GENERATED.replace('"hello": string;', '"hello": number;') }),
      ),
    ).toThrow(I18nScanError)
  })

  it('contract 响应码块缺失 / 解析为空 ⇒ fail loudly（空码表会让覆盖判据永远通过）', () => {
    expect(() => parseTranslatedErrorCodes('export const X = {} as const\n')).toThrow(I18nScanError)
    expect(() =>
      parseTranslatedErrorCodes(
        `export const WalnutAdminConstAppResponseCode = { SUCCESS: 20000 } as const\n`,
      ),
    ).toThrow(I18nScanError)
  })

  it('业务码不是 5 位 / 缺 SUCCESS 键 ⇒ fail loudly（不靠正则静默跳过）', () => {
    expect(() =>
      parseTranslatedErrorCodes(
        `export const WalnutAdminConstAppResponseCode = {\n  SUCCESS: 20000,\n  BAD_REQUEST: 4000,\n} as const\n`,
      ),
    ).toThrow(/不是 5 位业务码/)
    expect(() =>
      parseTranslatedErrorCodes(
        `export const WalnutAdminConstAppResponseCode = {\n  BAD_REQUEST: 40000,\n} as const\n`,
      ),
    ).toThrow(/找不到 SUCCESS/)
  })
})

describe('i18n 单点判据', () => {
  it('diffKeySets 双向报告，且点号歧义用段数组序列化拆开', () => {
    expect(diffKeySets('a', new Set(['x\u0000y']), 'b', new Set())).toEqual(['a 有、b 没有：x.y'])
    expect(pathSegmentsOf('x\u0000y')).toEqual(['x', 'y'])
  })

  it('collectUncoveredResponseCodes 只报缺的码（显式给码表，不读真实仓库）', () => {
    expect(collectUncoveredResponseCodes(new Set(['40000']), ['40000', '40001'])).toEqual(['40001'])
  })
})

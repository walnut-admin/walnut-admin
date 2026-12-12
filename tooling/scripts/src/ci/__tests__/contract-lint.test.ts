/**
 * `contract:lint` 的机械审计：allowlist 的形态、findings 与 allowlist 的交差、Spectral JSON 的解析。
 *
 * 为什么不在这里跑一遍真 Spectral：那会把单测变成「依赖 devDependency 可执行」的集成测试，
 * 而真跑由命令自己承担（prepush 的 contract-lint 段 + CI 的 openapi job）。这里只钉
 * **判据本身**——判据写错（例如 allowlist 匹配退化成前缀匹配）时，真跑的绿灯会撒谎。
 */

import type { ContractAllowlist, SpectralFinding } from '../contract-lint.ts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import {
  ALLOWLIST_FILE,
  findingKey,
  parseAllowlist,
  parseFindings,
  partitionFindings,
  RULESET_FILE,
} from '../contract-lint.ts'

const allowlistDoc = JSON.parse(
  readFileSync(path.join(REPO_ROOT, ALLOWLIST_FILE), 'utf8'),
) as unknown

function allowlist(overrides: Partial<ContractAllowlist> = {}): ContractAllowlist {
  return {
    version: 1,
    reasons: { 'rule-a': '这是一条足够长的理由，用来证明放行是有依据的，不是敷衍。' },
    allow: ['rule-a|paths./x.get'],
    ...overrides,
  }
}

const finding = (code: string, jsonPath: Array<string | number>): SpectralFinding => ({
  code,
  path: jsonPath,
  message: 'm',
  severity: 0,
})

describe('findingKey —— allowlist 键的唯一拼法', () => {
  it('code 与 JSONPath（用 . 连接）拼成稳定键', () => {
    expect(findingKey({ code: 'rule-a', path: ['paths', '/x', 'get'] })).toBe('rule-a|paths./x.get')
    expect(findingKey({ code: 'oas3-schema', path: ['paths', '/x', 'schema', 'allOf', 0] })).toBe(
      'oas3-schema|paths./x.schema.allOf.0',
    )
  })
})

describe('partitionFindings —— 三面交差', () => {
  it('命中的进 allowed、未命中的进 unexpected、没命中的 allowlist 键进 unusedKeys', () => {
    const list = allowlist({
      allow: ['rule-a|paths./x.get', 'rule-a|paths./gone.get'],
    })
    const result = partitionFindings(
      [finding('rule-a', ['paths', '/x', 'get']), finding('rule-b', ['paths', '/y', 'post'])],
      list,
    )
    expect(result.allowed.map(findingKey)).toEqual(['rule-a|paths./x.get'])
    expect(result.unexpected.map(findingKey)).toEqual(['rule-b|paths./y.post'])
    expect(result.unusedKeys).toEqual(['rule-a|paths./gone.get'])
  })

  it('**不是**前缀匹配：同一操作上另一个位置的 finding 不会被顺带放行', () => {
    const list = allowlist({ allow: ['rule-a|paths./x.get'] })
    const result = partitionFindings(
      [finding('rule-a', ['paths', '/x', 'get', 'operationId'])],
      list,
    )
    expect(result.allowed).toEqual([])
    expect(result.unexpected).toHaveLength(1)
  })

  it('code 相同路径不同 / 路径相同 code 不同都不算命中', () => {
    const list = allowlist()
    expect(partitionFindings([finding('rule-a', ['paths', '/y', 'get'])], list).allowed).toEqual([])
    expect(partitionFindings([finding('rule-b', ['paths', '/x', 'get'])], list).allowed).toEqual([])
  })

  it('空 findings 时 allowlist 全部记成 unusedKeys（只提示、不判红）', () => {
    const result = partitionFindings([], allowlist())
    expect(result.unexpected).toEqual([])
    expect(result.unusedKeys).toEqual(['rule-a|paths./x.get'])
  })
})

describe('parseAllowlist —— 门禁判据的形态校验', () => {
  it('仓库里的 allowlist 能被解析，且每条 allow 的 code 都有理由', () => {
    const parsed = parseAllowlist(allowlistDoc)
    expect(parsed.allow.length).toBeGreaterThan(0)
    const codes = new Set(parsed.allow.map((key) => key.split('|')[0]!))
    for (const code of codes) expect(parsed.reasons[code]).toBeTruthy()
  })

  it('version 不是 1 ⇒ 前置条件不满足（不是静默当成空表）', () => {
    expect(() => parseAllowlist({ ...allowlist(), version: 2 })).toThrow(/version/)
  })

  it('理由太短 ⇒ 判红（allowlist 的理由不许敷衍）', () => {
    expect(() => parseAllowlist(allowlist({ reasons: { 'rule-a': '短' } }))).toThrow(/理由太短/)
  })

  it('allow 引用了没有理由的 code ⇒ 判红', () => {
    expect(() =>
      parseAllowlist(allowlist({ reasons: {}, allow: ['rule-a|paths./x.get'] })),
    ).toThrow(/没有理由/)
  })

  it('键不是 `<code>|<jsonpath>` 形态 ⇒ 判红', () => {
    expect(() => parseAllowlist(allowlist({ allow: ['rule-a'] }))).toThrow(/形态/)
  })

  it('缺 reasons / allow 字段 ⇒ 判红', () => {
    expect(() => parseAllowlist({ version: 1 })).toThrow(/reasons/)
    expect(() => parseAllowlist({ version: 1, reasons: {} })).toThrow(/allow/)
  })
})

describe('parseFindings —— Spectral JSON 输出', () => {
  const sample = JSON.stringify([
    { code: 'rule-a', path: ['paths', '/x', 'get'], message: 'm', severity: 0 },
  ])

  it('纯 JSON 直接解析', () => {
    expect(parseFindings(sample)).toHaveLength(1)
  })

  it('前后混入日志行时取第一个 [ 到最后一个 ]（formatter 的行为跨版本变过）', () => {
    const noisy = `Spectral 启动中…\n${sample}\nNo results with a severity of 'error' found!`
    expect(parseFindings(noisy)[0]?.code).toBe('rule-a')
  })

  it('没有 JSON ⇒ 抛出带原文的错误（ruleset 坏了要看得见 Spectral 的诊断）', () => {
    expect(() => parseFindings('Function is not defined')).toThrow(/Function is not defined/)
  })

  it('元素缺字段 ⇒ 判红（输出形态变了不能静默当成 0 findings）', () => {
    expect(() => parseFindings('[{"code":"rule-a"}]')).toThrow(/形态不认识/)
  })
})

describe('规则集 —— 起步集合不许被悄悄删空', () => {
  const ruleset = parse(readFileSync(path.join(REPO_ROOT, RULESET_FILE), 'utf8')) as {
    extends?: unknown
    rules?: Record<string, unknown>
  }

  it('只借用 spectral:oas 的内置规则，其余全部关掉（不继承整套规则集）', () => {
    expect(ruleset.extends).toEqual([['spectral:oas', 'off']])
  })

  it('起步的 10 条规则都在（删一条就少一道判据，必须有意为之并改这条用例）', () => {
    expect(Object.keys(ruleset.rules ?? {}).sort()).toEqual(
      [
        'contract-operation-description',
        'contract-operation-guards-extension',
        'contract-operation-id-pattern',
        'contract-operation-response-200',
        'contract-operation-response-200-content',
        'contract-operation-response-200-schema',
        'contract-permission-extension-shape',
        'contract-role-extension-shape',
        'oas3-schema',
        'operation-operationId-unique',
      ].sort(),
    )
  })

  it('每条规则都是 error（allowlist 是唯一的放行通道，不许用 warn 级漂过去）', () => {
    for (const [id, rule] of Object.entries(ruleset.rules ?? {})) {
      // 两种写法都要认：`rule: error`（简写）与 `rule: { severity: error, … }`（完整形态）
      const severity =
        typeof rule === 'string' ? rule : (rule as { severity?: unknown } | null)?.severity
      expect(severity, `${id} 应当是 error 级`).toBe('error')
    }
  })
})

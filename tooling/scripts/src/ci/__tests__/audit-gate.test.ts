/**
 * 依赖审计快照门禁的**纯逻辑**用例。
 *
 * 重点在三件事：① pnpm audit 的真实输出形状（advisories 按数字 id 分组、findings 带多条链路）
 * 能否被稳定压成 (GHSA, pkg) 集合；② 子集比较只在**新增**时红，快照里已无命中的条目只提示；
 * ③ 重跑 baseline 不能把人手写的 reason 指针冲掉（否则门禁会逼人重复劳动）。
 */

import type { AuditBaselineEntry, AuditHit } from '../audit-gate.ts'
import { describe, expect, it } from 'vitest'
import {
  auditKey,
  compareAudit,
  filterExceptedHits,
  mergeBaseline,
  parseAuditReport,
  parseBaseline,
  parseReasonFlag,
  serializeBaseline,
} from '../audit-gate.ts'

/** 一段贴近 pnpm 12.5.1 实测形状的 audit 输出（只保留门禁读的字段） */
function auditReport(advisories: Record<string, unknown>) {
  return { advisories, metadata: { vulnerabilities: { high: 1 }, totalDependencies: 10 } }
}

function advisory(ghsa: string, pkg: string, paths: string[], extra: Record<string, unknown> = {}) {
  return {
    id: 1,
    title: `${pkg} advisory`,
    module_name: pkg,
    severity: 'high',
    github_advisory_id: ghsa,
    findings: paths.map((path) => ({ version: '1.0.0', paths: [path] })),
    ...extra,
  }
}

function hit(ghsa: string, pkg: string, paths: string[] = []): AuditHit {
  return { ghsa, pkg, severity: 'high', title: 't', paths }
}

function entry(ghsa: string, pkg: string, reason = 'pointer'): AuditBaselineEntry {
  return { ghsa, pkg, reason }
}

describe('parseAuditReport —— 真实输出形状', () => {
  it('advisories 是对象（按数字 id 分组），压成 (GHSA, pkg) 集合', () => {
    const hits = parseAuditReport(
      auditReport({
        1: advisory('GHSA-aaaa-bbbb-cccc', 'left-pad', ['apps__admin>left-pad']),
        2: advisory('GHSA-dddd-eeee-ffff', 'got', ['apps__server>got']),
      }),
    )
    expect(hits).toEqual([
      expect.objectContaining({ ghsa: 'GHSA-aaaa-bbbb-cccc', pkg: 'left-pad' }),
      expect.objectContaining({ ghsa: 'GHSA-dddd-eeee-ffff', pkg: 'got' }),
    ])
  })

  it('同一 advisory 的多个解析副本合并 paths（红的时候要看到全部链路）', () => {
    const hits = parseAuditReport(
      auditReport({
        1: advisory('GHSA-aaaa-bbbb-cccc', 'glob', ['a>glob', 'b>glob', 'a>glob']),
      }),
    )
    expect(hits).toHaveLength(1)
    expect(hits[0]?.paths).toEqual(['a>glob', 'b>glob'])
  })

  it('没有 advisories 字段按空集处理（无漏洞时 pnpm 的输出形态）', () => {
    expect(parseAuditReport({ metadata: {} })).toEqual([])
    expect(parseAuditReport(auditReport({}))).toEqual([])
  })

  it('缺 GHSA / 包名时抛，不静默丢一条（丢条目 = 门禁失明）', () => {
    expect(() =>
      parseAuditReport(auditReport({ 1: advisory(undefined as unknown as string, 'x', []) })),
    ).toThrow(/github_advisory_id/)
    expect(() =>
      parseAuditReport(auditReport({ 1: advisory('GHSA-aaaa-bbbb-cccc', '', []) })),
    ).toThrow(/module_name/)
  })

  it('findings 缺失或 paths 不是数组时仍保留该 advisory（只是没有链路）', () => {
    const hits = parseAuditReport(
      auditReport({ 1: { github_advisory_id: 'GHSA-aaaa-bbbb-cccc', module_name: 'x' } }),
    )
    expect(hits).toEqual([
      { ghsa: 'GHSA-aaaa-bbbb-cccc', pkg: 'x', severity: 'unknown', title: '', paths: [] },
    ])
  })
})

describe('parseBaseline / serializeBaseline', () => {
  it('按 (GHSA, pkg) 排序，序列化稳定', () => {
    const entries = [entry('GHSA-bbbb-cccc-dddd', 'b'), entry('GHSA-aaaa-bbbb-cccc', 'a')]
    const parsed = parseBaseline(JSON.stringify(entries))
    expect(parsed.map((item) => item.pkg)).toEqual(['a', 'b'])
    const text = serializeBaseline(parsed)
    expect(text.endsWith('\n')).toBe(true)
    expect(parseBaseline(text)).toEqual(parsed)
  })

  it('缺字段 / 重复键 / 非数组都抛（快照是门禁真源，坏了不能继续）', () => {
    expect(() => parseBaseline('{}')).toThrow(/数组/)
    expect(() => parseBaseline(JSON.stringify([{ ghsa: 'x', pkg: 'y' }]))).toThrow(/reason/)
    expect(() =>
      parseBaseline(
        JSON.stringify([
          { ghsa: 'GHSA-aaaa-bbbb-cccc', pkg: 'x', reason: 'r' },
          { ghsa: 'GHSA-aaaa-bbbb-cccc', pkg: 'x', reason: 'r' },
        ]),
      ),
    ).toThrow(/重复/)
    expect(() => parseBaseline('not json')).toThrow(/合法 JSON/)
  })
})

describe('compareAudit —— 子集语义', () => {
  it('当前命中都在快照里 ⇒ added 为空（绿），missing 为空', () => {
    const diff = compareAudit([hit('G', 'p')], [entry('G', 'p')])
    expect(diff).toEqual({ added: [], missing: [] })
  })

  it('快照外的新 (GHSA, pkg) ⇒ added；同 GHSA 不同包也算新', () => {
    const diff = compareAudit(
      [hit('G', 'p'), hit('G', 'q'), hit('H', 'p')],
      [entry('G', 'p'), entry('H', 'p')],
    )
    expect(diff.added.map((item) => auditKey(item.ghsa, item.pkg))).toEqual([auditKey('G', 'q')])
  })

  it('快照里有、当前已无命中 ⇒ missing（只提示，不判红）', () => {
    const diff = compareAudit([], [entry('G', 'p'), entry('H', 'q')])
    expect(diff.missing).toEqual([entry('G', 'p'), entry('H', 'q')])
  })
})

describe('mergeBaseline —— 重跑不冲掉人手写的 reason', () => {
  it('已有键保留原 reason；新键用兜底；已无命中的旧条目被移除', () => {
    const previous = [entry('G', 'old', '旧指针'), entry('H', 'kept', '原指针')]
    const merged = mergeBaseline([hit('H', 'kept'), hit('I', 'new')], previous, '新指针')
    expect(merged).toEqual([
      { ghsa: 'H', pkg: 'kept', reason: '原指针' },
      { ghsa: 'I', pkg: 'new', reason: '新指针' },
    ])
  })

  it('结果恒按 (GHSA, pkg) 排序（快照 diff 不因遍历顺序抖动）', () => {
    const merged = mergeBaseline(
      [hit('GHSA-bbbb-cccc-dddd', 'b'), hit('GHSA-aaaa-bbbb-cccc', 'a')],
      [],
      'r',
    )
    expect(merged.map((item) => item.ghsa)).toEqual(['GHSA-aaaa-bbbb-cccc', 'GHSA-bbbb-cccc-dddd'])
  })
})

describe('filterExceptedHits —— 扣除例外登记覆盖的命中', () => {
  it('按 GHSA 分为已经被例外登记覆盖与待处理两组，保持原排序', () => {
    const hits = [
      hit('GHSA-aaaa-bbbb-cccc', 'pkg-a'),
      hit('GHSA-bbbb-cccc-dddd', 'pkg-b'),
      hit('GHSA-aaaa-bbbb-cccc', 'pkg-c'),
    ]
    const { excepted, pending } = filterExceptedHits(hits, ['GHSA-aaaa-bbbb-cccc'])
    expect(excepted.map((item) => `${item.ghsa}/${item.pkg}`)).toEqual([
      'GHSA-aaaa-bbbb-cccc/pkg-a',
      'GHSA-aaaa-bbbb-cccc/pkg-c',
    ])
    expect(pending.map((item) => `${item.ghsa}/${item.pkg}`)).toEqual(['GHSA-bbbb-cccc-dddd/pkg-b'])
  })

  it('例外登记为空 / 命中为空时全部保留或全部待处理', () => {
    expect(filterExceptedHits([hit('G', 'p')], [])).toEqual({
      excepted: [],
      pending: [hit('G', 'p')],
    })
    expect(filterExceptedHits([], ['G'])).toEqual({ excepted: [], pending: [] })
  })

  it('待处理命中再与快照比较：例外覆盖项不触发 added', () => {
    const hits = [hit('GHSA-aaaa-bbbb-cccc', 'pkg-a'), hit('GHSA-bbbb-cccc-dddd', 'pkg-b')]
    const { pending } = filterExceptedHits(hits, ['GHSA-aaaa-bbbb-cccc'])
    const diff = compareAudit(pending, [entry('GHSA-bbbb-cccc-dddd', 'pkg-b')])
    expect(diff).toEqual({ added: [], missing: [] })
  })
})

describe('parseReasonFlag', () => {
  it('支持 --reason <文本> 与 --reason=<文本>', () => {
    expect(parseReasonFlag(['--reason', 'dependency-exceptions.yaml 例外登记'])).toBe(
      'dependency-exceptions.yaml 例外登记',
    )
    expect(parseReasonFlag(['--reason=残余注释'])).toBe('残余注释')
    expect(parseReasonFlag([])).toBeNull()
  })

  it('空值 / 重复 / 未知参数都报错（拼错的旗标不能被静默忽略）', () => {
    expect(() => parseReasonFlag(['--reason'])).toThrow(/非空/)
    expect(() => parseReasonFlag(['--reason='])).toThrow(/非空/)
    expect(() => parseReasonFlag(['--reason', 'a', '--reason', 'b'])).toThrow(/只能给一次/)
    expect(() => parseReasonFlag(['--reson', 'a'])).toThrow(/不认识/)
  })
})

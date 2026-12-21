/**
 * 文档规范门禁的纯逻辑用例。
 *
 * 三条主线：① 冻结/过程区不误伤（ADR/archive/research/review/report/plan）；
 * ② 代码、行内码、链接目标里的历史词不算正文；③ 阈值边界与 baseline 只挡新增。
 */

import type { BaselineFile, RuleCounts } from '../check-doc-norm.ts'
import { describe, expect, it } from 'vitest'
import {
  adrIndexFindings,
  analyzeMarkdown,
  checkPlans,
  countHistory,
  diffBaseline,
  extractLinkTargets,
  fixtureConfig,
  LIMITS,
  normalizeLinkKey,
  parseFrontmatter,
  serializeBaseline,
  siteKey,
} from '../check-doc-norm.ts'

const FM = ['---', 'docType: reference', 'owner: backend', '---', ''].join('\n')
const FLOW_FM = ['---', 'docType: flow', 'owner: auth', '---', ''].join('\n')

function active(body: string, frontmatter = FM): ReturnType<typeof analyzeMarkdown> {
  return analyzeMarkdown('content/backend/demo.md', `${frontmatter}${body}`)
}

function activeFlow(body: string, frontmatter = FLOW_FM): ReturnType<typeof analyzeMarkdown> {
  return analyzeMarkdown('content/flows/demo.md', `${frontmatter}${body}`)
}

function countsOf(body: string): RuleCounts {
  return activeFlow(body).counts
}

describe('作用域：冻结 / 过程区豁免 N2–N6', () => {
  it('冻结区 ADR / archive / research / review / report / plan 里的历史词与文字墙不报', () => {
    const walls = [
      'a'.repeat(600),
      '',
      '| a | b |',
      '| --- | --- |',
      `| ${'x'.repeat(300)} | ${'y'.repeat(600)} |`,
    ]
    for (const rel of [
      'content/adr/9999-demo.md',
      'content/archive/demo.md',
      'content/industry-research/demo.md',
      'content/review/demo.md',
      'content/reports/demo.md',
      'content/plans/demo.md',
    ]) {
      const result = analyzeMarkdown(
        rel,
        ['# 标题', '', 'Round 7 与 2026-12-20 的追记', '', ...walls].join('\n'),
      )
      expect(result.counts.history, rel).toBeUndefined()
      expect(result.counts.paragraphWall, rel).toBeUndefined()
      expect(result.counts.tableCell, rel).toBeUndefined()
      // 冻结区不强制 frontmatter
      if (!rel.startsWith('content/plans/')) expect(result.counts.frontmatter, rel).toBeUndefined()
    }
  })
})

describe('n1 frontmatter 契约', () => {
  it('现行页缺 frontmatter 报 frontmatter；有 docType + owner 不报', () => {
    const bare = analyzeMarkdown('content/backend/demo.md', '# 标题\n\n正文')
    expect(bare.counts.frontmatter).toBe(1)
    expect(bare.docType).toBe('reference')
    const ok = active('# 标题\n\n正文')
    expect(ok.counts.frontmatter).toBeUndefined()
  })

  it('缺 owner / docType 非法 / stability 不一致 / lastVerified 非法都要报', () => {
    const noOwner = analyzeMarkdown(
      'content/backend/demo.md',
      ['---', 'docType: reference', '---', '', '# x'].join('\n'),
    )
    expect(noOwner.counts.frontmatter).toBe(1)
    const badType = analyzeMarkdown(
      'content/backend/demo.md',
      ['---', 'docType: nonsense', 'owner: backend', '---', '', '# x'].join('\n'),
    )
    expect(badType.counts.frontmatter).toBe(1)
    const badStability = analyzeMarkdown(
      'content/flows/demo.md',
      ['---', 'docType: flow', 'owner: auth', 'stability: stable', '---', '', '# x'].join('\n'),
    )
    expect(badStability.counts.frontmatter).toBe(1)
    const override = analyzeMarkdown(
      'content/flows/demo.md',
      [
        '---',
        'docType: flow',
        'owner: auth',
        'stability: stable',
        'stabilityReason: 重构期临时覆盖',
        '---',
        '',
        '# x',
      ].join('\n'),
    )
    expect(override.counts.frontmatter).toBeUndefined()
    // 稳定章节的 reference 默认 stable：写 stability: stable 不需要 reason；显式 iterating 才需要。
    const stableDefault = analyzeMarkdown(
      'content/backend/demo.md',
      ['---', 'docType: reference', 'owner: backend', 'stability: stable', '---', '', '# x'].join(
        '\n',
      ),
    )
    expect(stableDefault.counts.frontmatter).toBeUndefined()
    expect(stableDefault.stable).toBe(true)
    const noReasonOptOut = analyzeMarkdown(
      'content/backend/demo.md',
      [
        '---',
        'docType: reference',
        'owner: backend',
        'stability: iterating',
        '---',
        '',
        '# x',
      ].join('\n'),
    )
    expect(noReasonOptOut.counts.frontmatter).toBe(1)
    const optOut = analyzeMarkdown(
      'content/backend/demo.md',
      [
        '---',
        'docType: reference',
        'owner: backend',
        'stability: iterating',
        'stabilityReason: 模块仍在重构，过程注记待收口',
        '---',
        '',
        '# x',
      ].join('\n'),
    )
    expect(optOut.counts.frontmatter).toBeUndefined()
    expect(optOut.stable).toBe(false)
    const badDate = analyzeMarkdown(
      'content/backend/demo.md',
      [
        '---',
        'docType: reference',
        'owner: backend',
        'lastVerified: 2026-13-40',
        '---',
        '',
        '# x',
      ].join('\n'),
    )
    expect(badDate.counts.frontmatter).toBe(1)
    const archDate = analyzeMarkdown(
      'content/backend/demo.md',
      [
        '---',
        'docType: architecture',
        'owner: backend',
        'lastVerified: 2026-12-20',
        '---',
        '',
        '# x',
      ].join('\n'),
    )
    expect(archDate.counts.frontmatter).toBe(1)
  })

  it('sizeException 只允许 error-code / testing，且必须带 sizeReason', () => {
    const body = `# x\n\n${'a'.repeat(21_000)}`
    const plain = analyzeMarkdown(
      'content/errors/demo.md',
      `---\ndocType: error-code\nowner: auth\n---\n\n${body}`,
    )
    expect(plain.counts.pageSize).toBe(1)
    const allowed = analyzeMarkdown(
      'content/errors/demo.md',
      `---\ndocType: error-code\nowner: auth\nsizeException: true\nsizeReason: 全量码表\n---\n\n${body}`,
    )
    expect(allowed.counts.pageSize).toBeUndefined()
    const notAllowed = analyzeMarkdown(
      'content/backend/demo.md',
      `---\ndocType: reference\nowner: backend\nsizeException: true\nsizeReason: 想大一点\n---\n\n${body}`,
    )
    expect(notAllowed.counts.frontmatter).toBe(1)
    expect(notAllowed.counts.pageSize).toBe(1)
  })
})

describe('n2 历史字眼 / 代码与链接不算正文', () => {
  it('识别 Round / 日期 / 叙事词', () => {
    expect(countHistory('Round 12 的追记，2026-12-20，此前曾改过')).toBeGreaterThan(0)
    expect(countHistory('当前请求签名 v3 默认关闭。')).toBe(0)
  })

  it('围栏代码、行内码、链接目标、URL、链接引用定义里的历史词不报', () => {
    const body = [
      '# 标题',
      '',
      '行内码 `Round 12` 与 `2026-12-20` 不算。',
      '链接 [示例](/content/2026-12-20/round-7) 不算目标。',
      '',
      '```text',
      'Round 7 追记 2026-12-20',
      '```',
      '',
      '[ref]: https://example.com/2026-12-20/Round-9',
      '',
      '当前结论：v3 默认关闭。',
    ].join('\n')
    expect(countsOf(body).history).toBeUndefined()
  })

  it('正文里的历史词计数；history-ok 带 reason 可以豁免，无 reason 报 suppression', () => {
    const hit = countsOf('Round 7 落地了 v3。\n')
    expect(hit.history).toBe(1)
    const ok = activeFlow('<!-- doc-norm: history-ok reason="引用原文" -->\nRound 7 落地了 v3。\n')
    expect(ok.counts.history).toBeUndefined()
    expect(ok.suppressions).toBe(1)
    const bad = activeFlow('<!-- doc-norm: history-ok -->\nRound 7 落地了 v3。\n')
    expect(bad.counts.suppression).toBe(1)
    expect(bad.counts.history).toBe(1)
  })
})

describe('n10 稳定页历史词硬门禁', () => {
  it('稳定章节的 reference / architecture 页命中历史词、日期、过程词即 historyStable', () => {
    const hit = active('# 标题\n\nRound 12 落地；2026-12-20 追记；WIP；未提交。\n')
    expect(hit.stable).toBe(true)
    expect(hit.stableHistory).toBeGreaterThan(0)
    expect(hit.findings.some((f) => f.rule === 'historyStable')).toBe(true)
    expect(active('# 标题\n\n当前使用 v3 会话签名。\n').stableHistory).toBe(0)
    const arch = analyzeMarkdown(
      'content/shared/demo.md',
      '---\ndocType: architecture\nowner: shared\n---\n\n# x\n\nRound 3 的旧版设计。\n',
    )
    expect(arch.stable).toBe(true)
    expect(arch.stableHistory).toBeGreaterThan(0)
  })

  it('稳定页不接受 history-ok 豁免，豁免注释本身也判红', () => {
    const suppressed = active(
      '<!-- doc-norm: history-ok reason="引用原文" -->\nRound 7 落地了 v3。\n',
    )
    expect(suppressed.stableHistory).toBeGreaterThan(0)
    expect(suppressed.suppressions).toBe(0)
    expect(
      suppressed.findings.filter((f) => f.rule === 'historyStable').length,
    ).toBeGreaterThanOrEqual(2)
  })

  it('稳定页显式 iterating 退出硬门禁，但历史词仍由 baseline 棘轮计数', () => {
    const text = [
      '---',
      'docType: reference',
      'owner: backend',
      'stability: iterating',
      'stabilityReason: 模块仍在重构，过程注记待收口',
      '---',
      '',
      '# 标题',
      '',
      'Round 7 与 2026-12-20。',
    ].join('\n')
    const optOut = analyzeMarkdown('content/backend/demo.md', text)
    expect(optOut.stable).toBe(false)
    expect(optOut.stableHistory).toBe(0)
    expect(optOut.counts.history).toBeGreaterThan(0)
    expect(optOut.counts.frontmatter).toBeUndefined()
  })

  it('非稳定章节 / 冻结类型不受 N10 约束', () => {
    expect(activeFlow('# 标题\n\nRound 7 与 2026-12-20 的历史叙述。\n').stableHistory).toBe(0)
    const frozen = analyzeMarkdown(
      'content/backend/demo.md',
      '---\ndocType: report\nowner: backend\n---\n\n# x\n\nRound 7 与 2026-12-20。\n',
    )
    expect(frozen.stable).toBe(false)
    expect(frozen.stableHistory).toBe(0)
  })
})

describe('n3 / n4 / n5 / n6 阈值边界', () => {
  it('段落 400 通过 / 401 失败；列表项 400 / 401', () => {
    expect(countsOf('a'.repeat(LIMITS.paragraph))).toEqual({})
    expect(countsOf('a'.repeat(LIMITS.paragraph + 1)).paragraphWall).toBe(1)
    expect(countsOf(`- ${'a'.repeat(LIMITS.listItem)}`)).toEqual({})
    expect(countsOf(`- ${'a'.repeat(LIMITS.listItem + 1)}`).paragraphWall).toBe(1)
  })

  it('表格单元格 250 / 251；整行 500 / 501', () => {
    expect(countsOf(`| ${'a'.repeat(LIMITS.tableCell)} | b |`)).toEqual({})
    expect(countsOf(`| ${'a'.repeat(LIMITS.tableCell + 1)} | b |`).tableCell).toBe(1)
    // 100 个 5 字小格：单元格都小，整行 > 500
    const wide = `|${Array.from({ length: 100 }).fill('aaaaa').join('|')}|`
    expect(wide.length).toBeGreaterThan(LIMITS.tableRow)
    expect(countsOf(`${wide}\n`).tableRow).toBe(1)
    expect(countsOf(`${wide}\n`).tableCell).toBeUndefined()
  })

  it('代码块 80 行通过 / 81 行失败', () => {
    const block = (n: number) =>
      ['```text', ...Array.from({ length: n }).fill('x'), '```'].join('\n')
    expect(countsOf(`\n${block(LIMITS.codeBlockLines)}\n`).codeBlock).toBeUndefined()
    expect(countsOf(`\n${block(LIMITS.codeBlockLines + 1)}\n`).codeBlock).toBe(1)
  })

  it('页长：>20000 字 或 >800 行报 pageSize', () => {
    const paragraphs = Array.from({ length: 70 }, () => 'a'.repeat(300)).join('\n\n')
    expect(countsOf(`\n${paragraphs}\n`).pageSize).toBe(1)
    const manyLines = `${'x\n'.repeat(LIMITS.pageLines)}x` // 801 行
    expect(manyLines.split('\n').length).toBe(LIMITS.pageLines + 1)
    expect(active(manyLines).counts.pageSize).toBe(1)
  })
})

describe('n7 可达性 / n8 ADR 索引 / n9 plans', () => {
  it('siteKey 与链接归一化', () => {
    expect(siteKey('content/roadmap/index.md')).toBe('/content/roadmap')
    expect(siteKey('content/roadmap/auth.md')).toBe('/content/roadmap/auth')
    expect(normalizeLinkKey('content/roadmap/auth.md', '../shared/sign.md#x')).toBe(
      '/content/shared/sign',
    )
    expect(normalizeLinkKey('content/roadmap/auth.md', '/content/monorepo/')).toBe(
      '/content/monorepo',
    )
    expect(normalizeLinkKey('content/roadmap/auth.md', 'https://example.com')).toBeNull()
  })

  it('从 markdown 抽内部链接（图片不算）', () => {
    const links = extractLinkTargets(
      'content/a.md',
      '![图](/media/x.png)\n[x](/content/b)\n[y](./c.md#h)\n',
    )
    expect(links).toEqual(['/content/b', '/content/c'])
  })

  it('adr 索引出现追记 / 日期 / Round 命中；纯登记表不命中', () => {
    expect(
      adrIndexFindings('| [0001](./0001-x.md) | 决策 | Accepted |\n\n**2026-12-16 追记**：Round3'),
    ).not.toEqual([])
    expect(adrIndexFindings('| [0001](./0001-x.md) | 决策 | Accepted |\n')).toEqual([])
  })

  it('plans 超过 8 篇 / 孤儿计划 / 死链都报', () => {
    const files = [
      'content/plans/index.md',
      ...Array.from({ length: 9 }, (_, i) => `content/plans/p${i}.md`),
    ]
    const index = files
      .map((f) =>
        f === 'content/plans/index.md' ? '' : `[p](${f.replace('content/plans/', './')})`,
      )
      .join('\n')
    const read = (f: string) => (f === 'content/plans/index.md' ? index : '')
    const result = checkPlans(files, read)
    expect(result.violations.some((v) => v.includes('上限 8'))).toBe(true)
    const orphan = checkPlans(['content/plans/index.md', 'content/plans/a.md'], (f) =>
      f.endsWith('index.md') ? '' : '',
    )
    expect(orphan.violations.some((v) => v.includes('未被 plans/index.md 链接'))).toBe(true)
    const dead = checkPlans(['content/plans/index.md'], () => '[x](./nope.md)')
    expect(dead.violations.some((v) => v.includes('不存在的计划'))).toBe(true)
  })
})

describe('baseline 棘轮', () => {
  const baseline: BaselineFile = {
    version: 1,
    files: { 'content/a.md': { history: 5, tableCell: 2 }, 'content/gone.md': { pageSize: 1 } },
  }

  it('actual = baseline 通过；> 基线报 added；< 基线只记 stale', () => {
    const same = new Map<string, RuleCounts>([
      ['content/a.md', { history: 5, tableCell: 2 }],
      ['content/gone.md', { pageSize: 1 }],
    ])
    expect(diffBaseline(same, baseline).added).toEqual([])

    const worse = new Map<string, RuleCounts>([['content/a.md', { history: 6, tableCell: 2 }]])
    const diff = diffBaseline(worse, baseline)
    expect(diff.added).toEqual([{ file: 'content/a.md', rule: 'history', actual: 6, baseline: 5 }])
    expect(diff.stale.length).toBeGreaterThan(0)

    const better = new Map<string, RuleCounts>([['content/a.md', { history: 3, tableCell: 2 }]])
    const improved = diffBaseline(better, baseline)
    expect(improved.added).toEqual([])
    expect(improved.stale).toContainEqual({
      file: 'content/a.md',
      rule: 'history',
      actual: 3,
      baseline: 5,
    })
  })

  it('新文件出现任何违规都算 added；serialize 只写非零且键有序', () => {
    const withNew = new Map<string, RuleCounts>([['content/new.md', { history: 1 }]])
    expect(diffBaseline(withNew, baseline).added[0]?.file).toBe('content/new.md')
    const text = serializeBaseline(new Map([['content/z.md', { tableRow: 1, history: 2 }]]))
    expect(JSON.parse(text).files['content/z.md']).toEqual({ history: 2, tableRow: 1 })
  })
})

describe('确定性', () => {
  it('同一输入两次分析结果一致', () => {
    const text = `---\ndocType: reference\nowner: backend\n---\n\n# x\n\nRound 7\n\n${'a'.repeat(500)}`
    expect(analyzeMarkdown('content/backend/demo.md', text)).toEqual(
      analyzeMarkdown('content/backend/demo.md', text),
    )
  })

  it('parseFrontmatter：无块 / 正常 / 未闭合', () => {
    expect(parseFrontmatter('# x').hasBlock).toBe(false)
    expect(parseFrontmatter('---\ndocType: guide\nowner: docs\n---\n# x').data.docType).toBe(
      'guide',
    )
    expect(parseFrontmatter('---\ndocType: guide\n# x').error).toContain('没有闭合')
    expect(parseFrontmatter('---\nfoo\n---\n').error).toContain('不是')
  })

  it('fixtureConfig 可被配置解析使用（保留 link 形态）', () => {
    expect(fixtureConfig(['/content/start/', '/content/'])).toContain("link: '/content/start/'")
  })
})

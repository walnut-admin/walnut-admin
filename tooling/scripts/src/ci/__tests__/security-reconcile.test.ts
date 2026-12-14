/**
 * GitHub Dependabot 对账的**纯逻辑**用例。
 *
 * 判据：① Link 头游标（该端点不支持 page 参数，翻页错 = 只看到第一页却当成全量）；
 * ② 四桶划分（open 侧 ignore 优先于快照、两边都不在才是新增欠账；auto_dismissed 侧按登记簿
 * 在不在分「正确压住 / 规则漂移」）；③ 登记簿提取只认 pnpm 12 现行键 `audit.ignore`
 * （迁移后旧键 `auditConfig.ignoreGhsas` 不再被工具读取）；④ 集合差不变量（看板 ⊆ 账面）；
 * ⑤ auto-triage 规则文本（每个登记 GHSA 一行 `ghsa_id:`，快照内真实欠账绝不进清单）。
 */

import type { AuditBaselineEntry } from '../audit-gate.ts'
import type { DependabotAlert, IgnoreEntry } from '../security-reconcile.ts'
import { describe, expect, it } from 'vitest'
import {
  buildOsvConfig,
  buildTriageRule,
  extractIgnoreEntries,
  extractIgnoreGhsas,
  formatEpss,
  isoDateAfterDays,
  OSV_CONFIG_TTL_DAYS,
  parseDependabotAlerts,
  parseNextLink,
  parseReconcileFlags,
  reconcileBuckets,
  reconcileInvariant,
  REVIEW_DUE_SOON_DAYS,
  reviewMetaReport,
  tomlString,
  TRIAGE_RULE_NAME,
} from '../security-reconcile.ts'

function alert(
  number: number,
  pkg: string,
  ghsa: string,
  severity = 'high',
  epss: number | null = null,
): DependabotAlert {
  return { number, pkg, ghsa, severity, epss }
}

function entry(ghsa: string, pkg: string): AuditBaselineEntry {
  return { ghsa, pkg, reason: 'pointer' }
}

describe('parseNextLink —— Link 头游标', () => {
  it('从多条链接里挑 rel="next"', () => {
    const header =
      '<https://api.github.com/repositories/1/dependabot/alerts?page=2>; rel="next", ' +
      '<https://api.github.com/repositories/1/dependabot/alerts?page=5>; rel="last"'
    expect(parseNextLink(header)).toBe(
      'https://api.github.com/repositories/1/dependabot/alerts?page=2',
    )
  })

  it('只有 prev / last 时返回 null（最后一页）', () => {
    expect(
      parseNextLink(
        '<https://api.github.com/x?page=1>; rel="prev", <https://api.github.com/x>; rel="last"',
      ),
    ).toBeNull()
  })

  it('空头 / null / 无 rel 的畸形头都返回 null', () => {
    expect(parseNextLink(null)).toBeNull()
    expect(parseNextLink('')).toBeNull()
    expect(parseNextLink('<https://api.github.com/x>; rel="last"')).toBeNull()
    expect(parseNextLink('garbage')).toBeNull()
  })
})

describe('parseDependabotAlerts —— 只读判定字段', () => {
  it('抽出 number / GHSA / 包名 / severity，并按包名排序', () => {
    const parsed = parseDependabotAlerts([
      {
        number: 2,
        dependency: { package: { name: 'zzz' } },
        security_advisory: { ghsa_id: 'GHSA-bbbb-cccc-dddd', severity: 'critical' },
      },
      {
        number: 1,
        dependency: { package: { name: 'aaa' } },
        security_advisory: { ghsa_id: 'GHSA-aaaa-bbbb-cccc', severity: 'low' },
      },
    ])
    expect(parsed).toEqual([
      alert(1, 'aaa', 'GHSA-aaaa-bbbb-cccc', 'low'),
      alert(2, 'zzz', 'GHSA-bbbb-cccc-dddd', 'critical'),
    ])
  })

  it('从 security_advisory.epss.percentage 解析 EPSS（0-1）', () => {
    const parsed = parseDependabotAlerts([
      {
        number: 1,
        dependency: { package: { name: 'aaa' } },
        security_advisory: {
          ghsa_id: 'GHSA-aaaa-bbbb-cccc',
          severity: 'high',
          epss: { percentage: 0.9012, percentile: 0.99 },
        },
      },
      {
        number: 2,
        dependency: { package: { name: 'bbb' } },
        security_advisory: {
          ghsa_id: 'GHSA-bbbb-cccc-dddd',
          severity: 'low',
          epss: { percentage: 0 },
        },
      },
    ])
    expect(parsed[0]?.epss).toBe(0.9012)
    expect(parsed[1]?.epss).toBe(0)
    expect(formatEpss(parsed[0]?.epss ?? null)).toBe('EPSS 90.12%')
    expect(formatEpss(0)).toBe('EPSS 0.00%')
    expect(formatEpss(null)).toBe('EPSS —')
  })

  it('epss 字段缺失 / 非数字 / 越界一律退 null，不抛', () => {
    const base = {
      number: 1,
      dependency: { package: { name: 'aaa' } },
      security_advisory: { ghsa_id: 'GHSA-aaaa-bbbb-cccc', severity: 'high' },
    }
    expect(parseDependabotAlerts([base])[0]?.epss).toBeNull()
    expect(
      parseDependabotAlerts([
        { ...base, security_advisory: { ...base.security_advisory, epss: { percentage: '0.5' } } },
      ])[0]?.epss,
    ).toBeNull()
    expect(
      parseDependabotAlerts([
        {
          ...base,
          security_advisory: { ...base.security_advisory, epss: { percentage: Number.NaN } },
        },
      ])[0]?.epss,
    ).toBeNull()
    expect(
      parseDependabotAlerts([
        { ...base, security_advisory: { ...base.security_advisory, epss: { percentage: 1.5 } } },
      ])[0]?.epss,
    ).toBeNull()
    expect(
      parseDependabotAlerts([
        { ...base, security_advisory: { ...base.security_advisory, epss: null } },
      ])[0]?.epss,
    ).toBeNull()
  })

  it('severity 缺失时退 unknown，但 GHSA / 包名缺失直接抛', () => {
    expect(
      parseDependabotAlerts([
        {
          number: 1,
          dependency: { package: { name: 'a' } },
          security_advisory: { ghsa_id: 'GHSA-aaaa-bbbb-cccc' },
        },
      ]),
    ).toEqual([alert(1, 'a', 'GHSA-aaaa-bbbb-cccc', 'unknown')])
    expect(() =>
      parseDependabotAlerts([
        { number: 1, dependency: { package: {} }, security_advisory: { ghsa_id: 'G' } },
      ]),
    ).toThrow(/package.name/)
    expect(() => parseDependabotAlerts([{ number: '1' }])).toThrow(/number/)
    expect(() => parseDependabotAlerts({})).toThrow(/数组/)
  })
})

describe('extractIgnoreGhsas —— 只认现行键 audit.ignore', () => {
  it('读 audit.ignore 并去重', () => {
    const yaml = [
      'audit:',
      '  ignore:',
      '    - GHSA-aaaa-bbbb-cccc',
      '    - GHSA-aaaa-bbbb-cccc',
      '    - GHSA-dddd-eeee-ffff',
    ].join('\n')
    expect(extractIgnoreGhsas(yaml)).toEqual(['GHSA-aaaa-bbbb-cccc', 'GHSA-dddd-eeee-ffff'])
  })

  it('旧键 auditConfig.ignoreGhsas 不再被读取（D3 已迁移，避免两本账并存）', () => {
    const yaml = ['auditConfig:', '  ignoreGhsas:', '    - GHSA-1111-2222-3333'].join('\n')
    expect(extractIgnoreGhsas(yaml)).toEqual([])
  })

  it('新旧键同时出现时只取 audit.ignore', () => {
    const yaml = [
      'audit:',
      '  ignore:',
      '    - GHSA-1111-2222-3333',
      'auditConfig:',
      '  ignoreGhsas:',
      '    - GHSA-9999-8888-7777',
    ].join('\n')
    expect(extractIgnoreGhsas(yaml)).toEqual(['GHSA-1111-2222-3333'])
  })

  it('键不存在 / 值不是数组时返回空集，不误报', () => {
    expect(extractIgnoreGhsas('audit: {}')).toEqual([])
    expect(extractIgnoreGhsas('audit:\n  ignore: nope')).toEqual([])
    expect(extractIgnoreGhsas('auditConfig:\n  ignoreGhsas: nope')).toEqual([])
  })
})

describe('reconcileBuckets —— 三桶划分', () => {
  const baseline = [entry('GHSA-bbbb-cccc-dddd', 'tracked'), entry('GHSA-cccc-dddd-eeee', 'both')]

  it('ignore 命中优先于快照；快照命中进 watch；都不在进 newDebt', () => {
    const buckets = reconcileBuckets(
      [
        alert(1, 'dismiss-me', 'GHSA-aaaa-bbbb-cccc'),
        alert(2, 'tracked', 'GHSA-bbbb-cccc-dddd'),
        alert(3, 'both', 'GHSA-cccc-dddd-eeee'),
        alert(4, 'brand-new', 'GHSA-dddd-eeee-ffff'),
      ],
      ['GHSA-aaaa-bbbb-cccc', 'GHSA-cccc-dddd-eeee'],
      baseline,
    )
    expect(buckets.dismissible).toEqual([
      alert(3, 'both', 'GHSA-cccc-dddd-eeee'),
      alert(1, 'dismiss-me', 'GHSA-aaaa-bbbb-cccc'),
    ])
    expect(buckets.watch).toEqual([alert(2, 'tracked', 'GHSA-bbbb-cccc-dddd')])
    expect(buckets.newDebt).toEqual([alert(4, 'brand-new', 'GHSA-dddd-eeee-ffff')])
  })

  it('同 GHSA 不同包不算快照命中（单元键就是 (GHSA, pkg)）', () => {
    const buckets = reconcileBuckets([alert(1, 'other-pkg', 'GHSA-bbbb-cccc-dddd')], [], baseline)
    expect(buckets.watch).toEqual([])
    expect(buckets.newDebt).toHaveLength(1)
  })

  it('结果按包名 / GHSA / 编号排序，三桶互斥且总数守恒', () => {
    const buckets = reconcileBuckets(
      [alert(3, 'b', 'G3'), alert(1, 'a', 'G1'), alert(2, 'a', 'G2')],
      ['G3'],
      [entry('G2', 'a')],
    )
    expect(buckets.newDebt).toEqual([alert(1, 'a', 'G1')])
    expect(buckets.dismissible).toEqual([alert(3, 'b', 'G3')])
    expect(buckets.watch).toEqual([alert(2, 'a', 'G2')])
    expect(buckets.dismissible.length + buckets.watch.length + buckets.newDebt.length).toBe(3)
  })
})

describe('reconcileBuckets —— auto_dismissed 与规则漂移', () => {
  const baseline = [entry('GHSA-7f5c-rpf4-86p8', 'hbs')]

  it('auto_dismissed 中已从 audit.ignore 删除的 GHSA 进漂移桶（reopen 建议）', () => {
    const buckets = reconcileBuckets([], ['GHSA-aaaa-bbbb-cccc'], baseline, [
      alert(9, 'old-pkg', 'GHSA-dddd-eeee-ffff'),
    ])
    expect(buckets.drift).toEqual([alert(9, 'old-pkg', 'GHSA-dddd-eeee-ffff')])
    expect(buckets.suppressed).toEqual([])
  })

  it('auto_dismissed 仍命中 audit.ignore 时进 suppressed，不进漂移桶', () => {
    const buckets = reconcileBuckets([], ['GHSA-aaaa-bbbb-cccc'], baseline, [
      alert(8, 'accepted', 'GHSA-aaaa-bbbb-cccc'),
    ])
    expect(buckets.suppressed).toEqual([alert(8, 'accepted', 'GHSA-aaaa-bbbb-cccc')])
    expect(buckets.drift).toEqual([])
  })

  it('快照内的真实欠账（hbs）被规则压住也算漂移 —— 它必须保持 open', () => {
    const buckets = reconcileBuckets([], [], baseline, [alert(7, 'hbs', 'GHSA-7f5c-rpf4-86p8')])
    expect(buckets.drift).toEqual([alert(7, 'hbs', 'GHSA-7f5c-rpf4-86p8')])
  })

  it('audit.ignore 新增条目但 GitHub 仍 open → 可 dismiss 桶（不是新增欠账）', () => {
    const buckets = reconcileBuckets(
      [alert(1, 'newly-registered', 'GHSA-aaaa-bbbb-cccc')],
      ['GHSA-aaaa-bbbb-cccc'],
      baseline,
      [],
    )
    expect(buckets.dismissible).toEqual([alert(1, 'newly-registered', 'GHSA-aaaa-bbbb-cccc')])
    expect(buckets.newDebt).toEqual([])
  })

  it('open 三桶与 auto_dismissed 两桶互不干扰，总数守恒', () => {
    const buckets = reconcileBuckets(
      [alert(1, 'open-dismiss', 'G1'), alert(2, 'open-watch', 'G2')],
      ['G1', 'G3'],
      [entry('G2', 'open-watch')],
      [alert(3, 'rule-suppressed', 'G3'), alert(4, 'rule-drift', 'G4')],
    )
    expect(buckets.dismissible).toHaveLength(1)
    expect(buckets.watch).toHaveLength(1)
    expect(buckets.newDebt).toHaveLength(0)
    expect(buckets.suppressed).toHaveLength(1)
    expect(buckets.drift).toHaveLength(1)
  })
})

describe('reconcileInvariant —— 集合差不变量', () => {
  const baseline = [entry('GHSA-7f5c-rpf4-86p8', 'hbs')]

  it('看板与账面完全对齐时两向差集都为空', () => {
    const invariant = reconcileInvariant(
      [alert(1, 'pkg-a', 'GHSA-aaaa-bbbb-cccc')],
      [alert(2, 'pkg-b', 'GHSA-dddd-eeee-ffff')],
      ['GHSA-aaaa-bbbb-cccc', 'GHSA-dddd-eeee-ffff'],
      baseline,
    )
    expect(invariant).toEqual({ boardOnly: [], registryOnly: [] })
  })

  it('新增欠账与规则漂移都进 boardOnly（GHSA 去重、升序）', () => {
    const invariant = reconcileInvariant(
      [alert(1, 'new', 'GHSA-cccc-dddd-eeee'), alert(2, 'new', 'GHSA-cccc-dddd-eeee')],
      [alert(3, 'drift', 'GHSA-bbbb-cccc-dddd')],
      ['GHSA-aaaa-bbbb-cccc'],
      baseline,
    )
    expect(invariant.boardOnly).toEqual(['GHSA-bbbb-cccc-dddd', 'GHSA-cccc-dddd-eeee'])
    expect(invariant.registryOnly).toEqual(['GHSA-aaaa-bbbb-cccc'])
  })

  it('登记了但看板已无告警只进 registryOnly（清理候选），不算违规', () => {
    const invariant = reconcileInvariant(
      [alert(1, 'tracked', 'GHSA-aaaa-bbbb-cccc')],
      [],
      ['GHSA-aaaa-bbbb-cccc', 'GHSA-bbbb-cccc-dddd'],
      baseline,
    )
    expect(invariant.boardOnly).toEqual([])
    expect(invariant.registryOnly).toEqual(['GHSA-bbbb-cccc-dddd'])
  })
})

describe('buildTriageRule —— auto-triage 规则内容', () => {
  const baseline = [entry('GHSA-7f5c-rpf4-86p8', 'hbs')]

  it('每个登记 GHSA 一行 ghsa_id（去重升序），规则名 / 动作 / 维护提示齐全', () => {
    const rule = buildTriageRule(
      ['GHSA-bbbb-cccc-dddd', 'GHSA-aaaa-bbbb-cccc', 'GHSA-aaaa-bbbb-cccc'],
      baseline,
    )
    expect(rule.ghsas).toEqual(['GHSA-aaaa-bbbb-cccc', 'GHSA-bbbb-cccc-dddd'])
    expect(rule.text.split('\n').filter((textLine) => textLine.startsWith('ghsa_id:'))).toEqual([
      'ghsa_id: GHSA-aaaa-bbbb-cccc',
      'ghsa_id: GHSA-bbbb-cccc-dddd',
    ])
    expect(rule.ruleName).toBe(TRIAGE_RULE_NAME)
    expect(rule.text).toContain(`# 规则名：${TRIAGE_RULE_NAME}`)
    expect(rule.text).toContain('Dismiss alerts → indefinitely')
    expect(rule.text).toContain('重复键 = OR')
    expect(rule.text).toContain('编辑规则不重评')
  })

  it('hbs 在 baseline → 永不进规则清单，并出现在排除提示里', () => {
    const rule = buildTriageRule(
      ['GHSA-7f5c-rpf4-86p8', 'GHSA-aaaa-bbbb-cccc'],
      [entry('GHSA-7f5c-rpf4-86p8', 'hbs')],
    )
    expect(rule.ghsas).toEqual(['GHSA-aaaa-bbbb-cccc'])
    expect(rule.text).not.toContain('ghsa_id: GHSA-7f5c-rpf4-86p8')
    expect(rule.text).toContain('hbs / GHSA-7f5c-rpf4-86p8')
    expect(rule.excluded).toEqual([entry('GHSA-7f5c-rpf4-86p8', 'hbs')])
  })

  it('快照为空时没有排除段，清单就是全部登记项', () => {
    const rule = buildTriageRule(['GHSA-aaaa-bbbb-cccc'], [])
    expect(rule.excluded).toEqual([])
    expect(rule.text).not.toContain('排除')
    expect(rule.ghsas).toEqual(['GHSA-aaaa-bbbb-cccc'])
  })
})

describe('extractIgnoreEntries —— 登记条目与分组锚点', () => {
  it('把条目挂到上方 ── 分组头；头部符号被剥掉', () => {
    const yaml = [
      'audit:',
      '  ignore:',
      '    # ── docs 站：vitepress 段 ──',
      '    # 只在构建期可达。',
      '    - GHSA-aaaa-bbbb-cccc',
      '    - GHSA-dddd-eeee-ffff',
    ].join('\n')
    expect(extractIgnoreEntries(yaml)).toEqual([
      { ghsa: 'GHSA-aaaa-bbbb-cccc', group: 'docs 站：vitepress 段', owner: null, reviewBy: null },
      { ghsa: 'GHSA-dddd-eeee-ffff', group: 'docs 站：vitepress 段', owner: null, reviewBy: null },
    ])
  })

  it('没有 ── 头时用注释块首行；后续条目沿用上一个分组', () => {
    const yaml = [
      'audit:',
      '  ignore:',
      '    # lodash@4.17.21：Taro 构建期副本。',
      '    # 升级随 Taro 批次。',
      '    - GHSA-aaaa-bbbb-cccc',
      '    # ── 下一组 ──',
      '    - GHSA-dddd-eeee-ffff',
    ].join('\n')
    expect(extractIgnoreEntries(yaml)).toEqual([
      {
        ghsa: 'GHSA-aaaa-bbbb-cccc',
        group: 'lodash@4.17.21：Taro 构建期副本。',
        owner: null,
        reviewBy: null,
      },
      { ghsa: 'GHSA-dddd-eeee-ffff', group: '下一组', owner: null, reviewBy: null },
    ])
  })

  it('从分组注释块解析 owner / review-by（大小写与全角冒号不敏感）', () => {
    const yaml = [
      'audit:',
      '  ignore:',
      '    # ── docs 站：vitepress ──',
      '    # OWNER： @Zhaocl1997',
      '    # review-by: 2027-03-10',
      '    - GHSA-aaaa-bbbb-cccc',
    ].join('\n')
    expect(extractIgnoreEntries(yaml)).toEqual([
      {
        ghsa: 'GHSA-aaaa-bbbb-cccc',
        group: 'docs 站：vitepress',
        owner: '@Zhaocl1997',
        reviewBy: '2027-03-10',
      },
    ])
  })

  it('同组后续条目没有新注释块时沿用上一组元数据', () => {
    const yaml = [
      'audit:',
      '  ignore:',
      '    # ── 第一组 ──',
      '    # owner: @alice',
      '    # review-by: 2027-03-10',
      '    - GHSA-aaaa-bbbb-cccc',
      '    - GHSA-dddd-eeee-ffff',
      '    # ── 第二组 ──',
      '    - GHSA-gggg-hhhh-iiii',
      '    - GHSA-jjjj-kkkk-llll',
      '    # ── 第三组 ──',
      '    # owner: @bob',
      '    # review-by: 2028-01-01',
      '    - GHSA-mmmm-nnnn-oooo',
    ].join('\n')
    expect(extractIgnoreEntries(yaml)).toEqual([
      {
        ghsa: 'GHSA-aaaa-bbbb-cccc',
        group: '第一组',
        owner: '@alice',
        reviewBy: '2027-03-10',
      },
      {
        ghsa: 'GHSA-dddd-eeee-ffff',
        group: '第一组',
        owner: '@alice',
        reviewBy: '2027-03-10',
      },
      { ghsa: 'GHSA-gggg-hhhh-iiii', group: '第二组', owner: null, reviewBy: null },
      { ghsa: 'GHSA-jjjj-kkkk-llll', group: '第二组', owner: null, reviewBy: null },
      {
        ghsa: 'GHSA-mmmm-nnnn-oooo',
        group: '第三组',
        owner: '@bob',
        reviewBy: '2028-01-01',
      },
    ])
  })

  it('非法日期当作缺失（退 null），不静默滚动日期', () => {
    const yaml = [
      'audit:',
      '  ignore:',
      '    # ── 第一组 ──',
      '    # owner: @alice',
      '    # review-by: 2026-02-30',
      '    - GHSA-aaaa-bbbb-cccc',
      '    # ── 第二组 ──',
      '    # review-by: 2026-12-8',
      '    - GHSA-dddd-eeee-ffff',
    ].join('\n')
    expect(extractIgnoreEntries(yaml)).toEqual([
      { ghsa: 'GHSA-aaaa-bbbb-cccc', group: '第一组', owner: '@alice', reviewBy: null },
      { ghsa: 'GHSA-dddd-eeee-ffff', group: '第二组', owner: null, reviewBy: null },
    ])
  })

  it('分组标签超过 80 字符时截断（reason 不跟着注释无限膨胀）', () => {
    const long = `# ${'很长的说明'.repeat(30)}`
    const yaml = ['audit:', '  ignore:', `    ${long}`, '    - GHSA-aaaa-bbbb-cccc'].join('\n')
    const [entry] = extractIgnoreEntries(yaml)
    expect(entry?.group.length).toBe(80)
    expect(entry?.group.endsWith('…')).toBe(true)
  })

  it('旧键 / 非数组 / 空条目都不算登记；重复 GHSA 只留第一次', () => {
    expect(extractIgnoreEntries('auditConfig:\n  ignoreGhsas:\n    - GHSA-1111-2222-3333')).toEqual(
      [],
    )
    expect(extractIgnoreEntries('audit:\n  ignore: nope')).toEqual([])
    const yaml = [
      'audit:',
      '  ignore:',
      '    - GHSA-aaaa-bbbb-cccc',
      '    - GHSA-aaaa-bbbb-cccc',
      '    - GHSA-dddd-eeee-ffff',
    ].join('\n')
    expect(extractIgnoreEntries(yaml).map((entry) => entry.ghsa)).toEqual([
      'GHSA-aaaa-bbbb-cccc',
      'GHSA-dddd-eeee-ffff',
    ])
  })
})

describe('reviewMetaReport —— 登记元数据校验', () => {
  function metaEntry(ghsa: string, owner: string | null, reviewBy: string | null): IgnoreEntry {
    return { ghsa, group: '测试分组', owner, reviewBy }
  }

  it('列出缺 owner / 缺 review-by / 已到期 / 30 天内到期，按 GHSA 去重', () => {
    const report = reviewMetaReport(
      [
        metaEntry('G-missing-all', null, null),
        metaEntry('G-missing-owner', null, '2027-03-10'),
        metaEntry('G-missing-review', '@alice', null),
        metaEntry('G-overdue', '@alice', '2026-12-13'),
        metaEntry('G-today', '@alice', '2026-12-14'),
        metaEntry('G-soon-edge', '@bob', '2027-01-13'),
        metaEntry('G-future', '@bob', '2027-01-14'),
        metaEntry('G-today', '@alice', '2026-12-14'),
      ],
      '2026-12-14',
    )
    expect(REVIEW_DUE_SOON_DAYS).toBe(30)
    expect(report.missingOwner.map((entry) => entry.ghsa)).toEqual([
      'G-missing-all',
      'G-missing-owner',
    ])
    expect(report.missingReviewBy.map((entry) => entry.ghsa)).toEqual([
      'G-missing-all',
      'G-missing-review',
    ])
    expect(report.overdue.map((entry) => entry.ghsa)).toEqual(['G-overdue'])
    expect(report.dueSoon.map((entry) => entry.ghsa)).toEqual(['G-today', 'G-soon-edge'])
  })

  it('全部带合法元数据且未到期时各清单为空', () => {
    const report = reviewMetaReport([metaEntry('G-ok', '@alice', '2027-03-10')], '2026-12-14')
    expect(report).toEqual({ missingOwner: [], missingReviewBy: [], overdue: [], dueSoon: [] })
  })
})

describe('isoDateAfterDays —— 到期日算术', () => {
  it('跨年：2026-12-08 + 90 天 = 2027-03-08（季度复核口径）', () => {
    expect(OSV_CONFIG_TTL_DAYS).toBe(90)
    expect(isoDateAfterDays('2026-12-08', 90)).toBe('2027-03-08')
  })

  it('闰年与年末边界', () => {
    expect(isoDateAfterDays('2028-02-29', 1)).toBe('2028-03-01')
    expect(isoDateAfterDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(isoDateAfterDays('2027-03-08', -90)).toBe('2026-12-08')
  })

  it('畸形 / 不存在的日期直接抛（不静默滚动）', () => {
    expect(() => isoDateAfterDays('2026-02-30', 90)).toThrow(/真实存在/)
    expect(() => isoDateAfterDays('2026-12-8', 90)).toThrow(/YYYY-MM-DD/)
    expect(() => isoDateAfterDays('not-a-date', 90)).toThrow(/YYYY-MM-DD/)
  })
})

describe('tomlString —— 基本字符串转义', () => {
  it('普通中文 / 括号 / 反引号原样保留', () => {
    expect(tomlString('分组：docs 站（判据①）')).toBe('"分组：docs 站（判据①）"')
  })

  it('引号 / 反斜杠 / 换行会被转义', () => {
    expect(tomlString('a"b\\c\nd')).toBe('"a\\"b\\\\c\\nd"')
  })
})

describe('buildOsvConfig —— osv-scanner 投影', () => {
  function ignore(ghsa: string, group = '测试分组'): IgnoreEntry {
    return { ghsa, group, owner: '@tester', reviewBy: '2027-03-10' }
  }

  it('42 条 audit.ignore + hbs = 43 条 IgnoredVulns，hbs 带残余指针', () => {
    const ignores = Array.from({ length: 42 }, (_, index) =>
      ignore(`GHSA-${String(index).padStart(4, '0')}-bbbb-cccc`),
    )
    const baseline = [entry('GHSA-7f5c-rpf4-86p8', 'hbs')]
    const config = buildOsvConfig(ignores, baseline, '2026-12-08')

    expect(config.generatedOn).toBe('2026-12-08')
    expect(config.effectiveUntil).toBe('2027-03-08')
    expect(config.entries).toHaveLength(43)
    const ids = config.entries.map((item) => item.id)
    expect(ids).toEqual([...ids].sort((a, b) => a.localeCompare(b)))
    expect(new Set(ids).size).toBe(43)
    expect(config.text.match(/^\[\[IgnoredVulns\]\]$/gm)).toHaveLength(43)

    const hbs = config.entries.find((item) => item.id === 'GHSA-7f5c-rpf4-86p8')
    expect(hbs).toBeDefined()
    expect(hbs?.effectiveUntil).toBe('2027-03-08')
    expect(hbs?.reason).toContain('文件尾「残余」注释')
    expect(hbs?.reason).toContain('audit-baseline.json')
    expect(hbs?.reason).toContain('不属于接受登记')

    const sample = config.entries.find((item) => item.id === 'GHSA-0000-bbbb-cccc')
    expect(sample?.reason).toContain('pnpm-workspace.yaml#audit.ignore')
    expect(sample?.reason).toContain('分组：测试分组')
    expect(sample?.reason).toContain('到期后扫描复红')

    // OSV 数据质量例外：不进 IgnoredVulns（数量仍是 43），单独一段 PackageOverrides
    expect(config.overrides).toHaveLength(1)
    expect(config.overrides[0]).toMatchObject({
      name: 'vue-i18n',
      version: '11.4.24',
      ecosystem: 'npm',
    })
    expect(config.overrides[0]?.reason).toContain('GHSA-mp7h-j8pr-w35w')
    expect(config.text).toContain('[[PackageOverrides]]')
    expect(config.text).toContain('vulnerability.ignore = true')
    expect(config.text).toContain('name = "vue-i18n"')
    expect(config.text).toContain('version = "11.4.24"')
    // PackageOverrides 与 IgnoredVulns 同一天到期
    expect(config.text.match(/effectiveUntil = 2027-03-08/g)).toHaveLength(44)
  })

  it('hbs 若被误登进 audit.ignore：快照口径优先，总数回到 42、reason 仍是残余', () => {
    const ignores = [
      ...Array.from({ length: 41 }, (_, index) =>
        ignore(`GHSA-${String(index).padStart(4, '0')}-bbbb-cccc`),
      ),
      ignore('GHSA-7f5c-rpf4-86p8'),
    ]
    const config = buildOsvConfig(ignores, [entry('GHSA-7f5c-rpf4-86p8', 'hbs')], '2026-12-08')
    expect(config.entries).toHaveLength(42)
    expect(config.entries.filter((item) => item.id === 'GHSA-7f5c-rpf4-86p8')).toHaveLength(1)
    const hbs = config.entries.find((item) => item.id === 'GHSA-7f5c-rpf4-86p8')
    expect(hbs?.reason).toContain('已知残余')
    expect(hbs?.reason).not.toContain('已按 pnpm-workspace.yaml#audit.ignore 登记接受')
  })

  it('同一快照 GHSA 的多个包合并进一条 reason', () => {
    const config = buildOsvConfig(
      [],
      [entry('GHSA-aaaa-bbbb-cccc', 'pkg-b'), entry('GHSA-aaaa-bbbb-cccc', 'pkg-a')],
      '2026-12-08',
    )
    expect(config.entries).toHaveLength(1)
    expect(config.entries[0]?.reason).toContain('pkg-a / pkg-b')
  })

  it('快照为空时没有残余段，条目数 = 登记数，文件头写明来源', () => {
    const config = buildOsvConfig([ignore('GHSA-aaaa-bbbb-cccc')], [], '2026-12-08')
    expect(config.entries).toHaveLength(1)
    expect(config.text).not.toContain('已知残余')
    expect(config.text).toContain('audit.ignore（1 条接受登记）')
    expect(config.text).toContain('effectiveUntil 2027-03-08')
    expect(config.text).toContain('不要手改本文件')
  })
})

describe('parseReconcileFlags —— 参数形态', () => {
  it('默认只对账，不给旗标', () => {
    expect(parseReconcileFlags([])).toEqual({ emitTriageRule: false, emitOsvConfig: false })
  })

  it('--emit-triage-rule 打开规则生成', () => {
    expect(parseReconcileFlags(['--emit-triage-rule'])).toEqual({
      emitTriageRule: true,
      emitOsvConfig: false,
    })
  })

  it('--emit-osv-config 打开 osv 配置投影生成', () => {
    expect(parseReconcileFlags(['--emit-osv-config'])).toEqual({
      emitTriageRule: false,
      emitOsvConfig: true,
    })
  })

  it('两个 --emit-* 可以同时给（分别写各自文件，不互斥）', () => {
    expect(parseReconcileFlags(['--emit-osv-config', '--emit-triage-rule'])).toEqual({
      emitTriageRule: true,
      emitOsvConfig: true,
    })
  })

  it('未知参数报前置条件错误（不静默忽略拼错的旗标）', () => {
    expect(() => parseReconcileFlags(['--emit-triage'])).toThrow(/不认识的参数/)
    expect(() => parseReconcileFlags(['--emit-osv'])).toThrow(/不认识的参数/)
  })
})

/**
 * GitHub Dependabot 对账的**纯逻辑**用例。
 *
 * 判据：① Link 头游标（该端点不支持 page 参数，翻页错 = 只看到第一页却当成全量）；
 * ② 四桶划分（open 侧 ignore 优先于快照、两边都不在才是新增欠账；auto_dismissed 侧按登记簿
 * 在不在分「正确压住 / 规则漂移」）；③ 登记簿提取只认 pnpm 12 现行键 `audit.ignore`
 * （D3 迁移后旧键 `auditConfig.ignoreGhsas` 不再被工具读取）；④ 集合差不变量（看板 ⊆ 账面）；
 * ⑤ auto-triage 规则文本（每个登记 GHSA 一行 `ghsa_id:`，快照内真实欠账绝不进清单）。
 */

import type { AuditBaselineEntry } from '../audit-gate.ts'
import type { DependabotAlert } from '../security-reconcile.ts'
import { describe, expect, it } from 'vitest'
import {
  buildTriageRule,
  extractIgnoreGhsas,
  parseDependabotAlerts,
  parseNextLink,
  parseReconcileFlags,
  reconcileBuckets,
  reconcileInvariant,
  TRIAGE_RULE_NAME,
} from '../security-reconcile.ts'

function alert(number: number, pkg: string, ghsa: string, severity = 'high'): DependabotAlert {
  return { number, pkg, ghsa, severity }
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

describe('parseReconcileFlags —— 参数形态', () => {
  it('默认只对账，不给旗标', () => {
    expect(parseReconcileFlags([])).toEqual({ emitTriageRule: false })
  })

  it('--emit-triage-rule 打开规则生成', () => {
    expect(parseReconcileFlags(['--emit-triage-rule'])).toEqual({ emitTriageRule: true })
  })

  it('未知参数报前置条件错误（不静默忽略拼错的旗标）', () => {
    expect(() => parseReconcileFlags(['--emit-triage'])).toThrow(/不认识的参数/)
  })
})

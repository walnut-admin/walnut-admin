/**
 * GitHub Dependabot 对账的**纯逻辑**用例。
 *
 * 三块判据：① Link 头游标（该端点不支持 page 参数，翻页错 = 只看到第一页却当成全量）；
 * ② 三桶划分（ignore 优先于快照；两边都不在才是新增欠账）；③ 登记簿提取同时认
 * `audit.ignore` 与 `auditConfig.ignoreGhsas` 两个键名（pnpm 12 的弃用别名）。
 */

import type { AuditBaselineEntry } from '../audit-gate.ts'
import type { DependabotAlert } from '../security-reconcile.ts'
import { describe, expect, it } from 'vitest'
import {
  extractIgnoreGhsas,
  parseDependabotAlerts,
  parseNextLink,
  reconcileBuckets,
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

describe('extractIgnoreGhsas —— 两个键名都认', () => {
  it('读 auditConfig.ignoreGhsas 并去重', () => {
    const yaml = [
      'auditConfig:',
      '  ignoreGhsas:',
      '    - GHSA-aaaa-bbbb-cccc',
      '    - GHSA-aaaa-bbbb-cccc',
      '    - GHSA-dddd-eeee-ffff',
    ].join('\n')
    expect(extractIgnoreGhsas(yaml)).toEqual(['GHSA-aaaa-bbbb-cccc', 'GHSA-dddd-eeee-ffff'])
  })

  it('同时读 pnpm 12 的 audit.ignore（弃用别名同义）', () => {
    const yaml = ['audit:', '  ignore:', '    - GHSA-1111-2222-3333'].join('\n')
    expect(extractIgnoreGhsas(yaml)).toEqual(['GHSA-1111-2222-3333'])
  })

  it('键不存在 / 值不是数组时返回空集，不误报', () => {
    expect(extractIgnoreGhsas('auditConfig: {}')).toEqual([])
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

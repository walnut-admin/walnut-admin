/**
 * 依赖安全例外登记解析器的单测。
 *
 * 判据：① 合法文件按分组顺序 / advisories 顺序扁平化，字段齐全；② 各类非法输入（版本、
 * 分组、判据、owner、日期、GHSA、重复、reason / packages）直接抛，不静默跳条目；
 * ③ 到期边界（已到期 / 当天 / 30 天边界 / 31 天）；④ 仓库真实文件可解析且非空。
 */

import type { ExceptionEntry } from '../dependency-exceptions.ts'
import { describe, expect, it } from 'vitest'
import {
  extractExceptionGhsas,
  parseDependencyExceptions,
  readDependencyExceptions,
  REVIEW_DUE_SOON_DAYS,
  reviewDueReport,
} from '../dependency-exceptions.ts'

function validYaml(overrides: Partial<Record<string, string>> = {}): string {
  const fields: Record<string, string> = {
    version: 'version: 1',
    groups: `groups:
  - id: docs-vite
    title: "docs 站 vite"
    criteria: [docs-only]
    packages: [vite]
    owner: "@alice"
    review-by: "2027-03-14"
    reason: |
      只在 docs 站可达。
    advisories:
      - GHSA-aaaa-bbbb-cccc
      - GHSA-dddd-eeee-ffff
  - id: build-glob
    title: "构建期 glob"
    criteria: [build-only, not-loaded]
    owner: "@bob"
    review-by: "2027-03-10"
    reason: |
      只在构建期。
    advisories:
      - GHSA-1111-2222-3333`,
    ...overrides,
  }
  return [fields.version, fields.groups].filter(Boolean).join('\n')
}

describe('parseDependencyExceptions —— 合法输入', () => {
  it('扁平化条目保留分组元数据，packages 缺省为空数组', () => {
    const entries = parseDependencyExceptions(validYaml())
    expect(entries).toHaveLength(3)
    expect(entries[0]).toEqual({
      ghsa: 'GHSA-aaaa-bbbb-cccc',
      groupId: 'docs-vite',
      groupTitle: 'docs 站 vite',
      criteria: ['docs-only'],
      packages: ['vite'],
      owner: '@alice',
      reviewBy: '2027-03-14',
      reason: '只在 docs 站可达。\n',
    })
    expect(entries[1]?.ghsa).toBe('GHSA-dddd-eeee-ffff')
    expect(entries[1]?.groupId).toBe('docs-vite')
    expect(entries[2]).toMatchObject({
      ghsa: 'GHSA-1111-2222-3333',
      groupId: 'build-glob',
      groupTitle: '构建期 glob',
      criteria: ['build-only', 'not-loaded'],
      packages: [],
      owner: '@bob',
      reviewBy: '2027-03-10',
    })
  })
})

describe('parseDependencyExceptions —— 严格校验', () => {
  it('version 必须是 1，且顶层 / groups 非空', () => {
    expect(() => parseDependencyExceptions('groups: []')).toThrow(/不是对象|version/)
    expect(() => parseDependencyExceptions(validYaml({ version: 'version: 2' }))).toThrow(/version/)
    expect(() => parseDependencyExceptions('version: 1\ngroups: []')).toThrow(/groups/)
    expect(() => parseDependencyExceptions('version: 1')).toThrow(/groups/)
  })

  it('分组 id 不能重复；缺字段 / 非法字段都抛', () => {
    const duplicated = validYaml().replace('id: build-glob', 'id: docs-vite')
    expect(() => parseDependencyExceptions(duplicated)).toThrow(/id 重复/)
    expect(() =>
      parseDependencyExceptions(validYaml().replace('title: "docs 站 vite"', 'title: ""')),
    ).toThrow(/title/)
    expect(() =>
      parseDependencyExceptions(validYaml().replace('criteria: [docs-only]', 'criteria: []')),
    ).toThrow(/criteria/)
    expect(() =>
      parseDependencyExceptions(
        validYaml().replace('criteria: [docs-only]', 'criteria: [runtime-only]'),
      ),
    ).toThrow(/非法判据/)
  })

  it('owner 必须以 @ 开头；review-by 必须是真实 YYYY-MM-DD', () => {
    expect(() =>
      parseDependencyExceptions(validYaml().replace('owner: "@alice"', 'owner: alice')),
    ).toThrow(/@/)
    expect(() =>
      parseDependencyExceptions(validYaml().replace('owner: "@alice"', 'owner: "@"')),
    ).toThrow(/@/)
    expect(() =>
      parseDependencyExceptions(
        validYaml().replace('review-by: "2027-03-14"', 'review-by: "2026-02-30"'),
      ),
    ).toThrow(/YYYY-MM-DD|日期/)
    expect(() =>
      parseDependencyExceptions(
        validYaml().replace('review-by: "2027-03-14"', 'review-by: "2027-3-14"'),
      ),
    ).toThrow(/YYYY-MM-DD|日期/)
    expect(() =>
      parseDependencyExceptions(validYaml().replace('    review-by: "2027-03-14"\n', '')),
    ).toThrow(/review-by/)
  })

  it('ghsa 正则严格、全文件不可重复、advisories 非空', () => {
    expect(() =>
      parseDependencyExceptions(validYaml().replace('GHSA-aaaa-bbbb-cccc', 'GHSA-AAA-bbbb-cccc')),
    ).toThrow(/GHSA/)
    expect(() =>
      parseDependencyExceptions(validYaml().replace('GHSA-1111-2222-3333', 'GHSA-aaaa-bbbb-cccc')),
    ).toThrow(/重复/)
    expect(() =>
      parseDependencyExceptions(
        validYaml().replace('    advisories:\n      - GHSA-1111-2222-3333', '    advisories: []'),
      ),
    ).toThrow(/advisories/)
  })

  it('reason 非空；packages 若存在必须是非空字符串数组', () => {
    expect(() =>
      parseDependencyExceptions(validYaml().replace('      只在 docs 站可达。\n', '')),
    ).toThrow(/reason/)
    expect(() =>
      parseDependencyExceptions(
        validYaml().replace('    packages: [vite]\n', '    packages: []\n'),
      ),
    ).toThrow(/packages/)
    expect(() =>
      parseDependencyExceptions(
        validYaml().replace('    packages: [vite]\n', '    packages: vite\n'),
      ),
    ).toThrow(/packages/)
    expect(() =>
      parseDependencyExceptions(
        validYaml().replace('    packages: [vite]\n', '    packages: [1]\n'),
      ),
    ).toThrow(/packages/)
  })

  it('非法 YAML 抛出解析错误', () => {
    expect(() => parseDependencyExceptions('version: [')).toThrow(/YAML/)
  })
})

describe('extractExceptionGhsas', () => {
  it('提取 GHSA 并去重（保持首次出现顺序）', () => {
    const entries = parseDependencyExceptions(validYaml())
    expect(extractExceptionGhsas(entries)).toEqual([
      'GHSA-aaaa-bbbb-cccc',
      'GHSA-dddd-eeee-ffff',
      'GHSA-1111-2222-3333',
    ])
    expect(extractExceptionGhsas([...entries, entries[0]!])).toEqual([
      'GHSA-aaaa-bbbb-cccc',
      'GHSA-dddd-eeee-ffff',
      'GHSA-1111-2222-3333',
    ])
  })
})

describe('reviewDueReport —— 到期边界', () => {
  function entry(ghsa: string, reviewBy: string): ExceptionEntry {
    return {
      ghsa,
      groupId: 'g',
      groupTitle: '测试分组',
      criteria: ['build-only'],
      packages: [],
      owner: '@alice',
      reviewBy,
      reason: 'reason',
    }
  }

  it('overdue < today；today ≤ reviewBy ≤ today+30 为 dueSoon', () => {
    const report = reviewDueReport(
      [
        entry('GHSA-0000-0000-0001', '2026-12-13'),
        entry('GHSA-0000-0000-0002', '2026-12-14'),
        entry('GHSA-0000-0000-0003', '2027-01-13'),
        entry('GHSA-0000-0000-0004', '2027-01-14'),
        entry('GHSA-0000-0000-0002', '2026-12-14'),
      ],
      '2026-12-14',
    )
    expect(REVIEW_DUE_SOON_DAYS).toBe(30)
    expect(report.overdue.map((item) => item.ghsa)).toEqual(['GHSA-0000-0000-0001'])
    expect(report.dueSoon.map((item) => item.ghsa)).toEqual([
      'GHSA-0000-0000-0002',
      'GHSA-0000-0000-0003',
    ])
  })

  it('今天非法日期直接抛', () => {
    expect(() => reviewDueReport([], '2026-02-30')).toThrow(/真实存在/)
  })
})

describe('仓库真实文件', () => {
  it('dependency-exceptions.yaml 可解析且非空、GHSA 唯一', () => {
    const entries = readDependencyExceptions()
    expect(entries.length).toBeGreaterThan(0)
    for (const entry of entries) {
      expect(entry.owner.startsWith('@')).toBe(true)
      expect(entry.criteria.length).toBeGreaterThan(0)
      expect(entry.reviewBy).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
    expect(new Set(entries.map((entry) => entry.ghsa)).size).toBe(entries.length)
  })
})

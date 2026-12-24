/**
 * 仓库里的 `osv-scanner.toml` 与真源锁步的机械对账。
 *
 * 读出真实例外登记（`dependency-exceptions.yaml`）与 audit 快照，和根目录
 * `osv-scanner.toml` 逐 ID 比对；真源改了没重跑 `security:sync`（兼容别名 `--emit-osv-config`）时本用例红。
 * 日期口径：例外条目 `effectiveUntil` = 分组 `review-by`；已知残余 / PackageOverrides
 * 取「生成日 + 90 天」。到期复红是设计好的季度复核信号，不是用例失败。
 */

import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import { AUDIT_BASELINE_FILE, parseBaseline } from '../audit-gate.ts'
import { isoDateAfterDays, readDependencyExceptions } from '../dependency-exceptions.ts'
import {
  OSV_CONFIG_FILE,
  OSV_CONFIG_TTL_DAYS,
  OSV_PACKAGE_OVERRIDES,
} from '../security-reconcile.ts'

interface ParsedOsvEntry {
  id: string
  reason: string
  effectiveUntil: string
}

/** 只解析本生成器写出的固定形态（比引入 TOML 解析器更小的判据面） */
function parseOsvConfig(text: string): ParsedOsvEntry[] {
  const entries: ParsedOsvEntry[] = []
  let current: { id?: string; reason?: string; effectiveUntil?: string } = {}
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('[[') && line.endsWith(']]')) {
      current = {}
      continue
    }
    const id = /^id = "([^"]+)"$/.exec(line)?.[1]
    if (id !== undefined) current.id = id
    const reason = /^reason = "([^"]*)"$/.exec(line)?.[1]
    if (reason !== undefined) current.reason = reason
    const effectiveUntil = /^effectiveUntil = (\d{4}-\d{2}-\d{2})$/.exec(line)?.[1]
    if (effectiveUntil !== undefined) {
      current.effectiveUntil = effectiveUntil
      if (current.id !== undefined) {
        entries.push({
          id: current.id,
          reason: current.reason ?? '',
          effectiveUntil,
        })
      }
    }
  }
  return entries
}

const exceptionEntries = readDependencyExceptions()
const baselineText = fs.readFileSync(path.join(REPO_ROOT, AUDIT_BASELINE_FILE), 'utf8')
const osvText = fs.readFileSync(path.join(REPO_ROOT, OSV_CONFIG_FILE), 'utf8')

describe('osv-scanner.toml ↔ 真源', () => {
  it('id 集合与 dependency-exceptions.yaml ∪ audit 快照逐项相等（投影没有漂移）', () => {
    const expected = [
      ...new Set([
        ...exceptionEntries.map((entry) => entry.ghsa),
        ...parseBaseline(baselineText).map((entry) => entry.ghsa),
      ]),
    ].sort((a, b) => a.localeCompare(b))
    const actual = parseOsvConfig(osvText).map((entry) => entry.id)
    expect(actual).toEqual(expected)
    expect(new Set(actual).size).toBe(actual.length)
  })

  it('每个 [[IgnoredVulns]] 都有 reason 与到期日；reason 指向真源', () => {
    const entries = parseOsvConfig(osvText)
    expect(entries.length).toBeGreaterThan(0)
    for (const entry of entries) {
      expect(entry.reason.length).toBeGreaterThan(20)
      expect(
        entry.reason.includes('已按 dependency-exceptions.yaml 登记接受') ||
          entry.reason.includes(AUDIT_BASELINE_FILE),
      ).toBe(true)
      expect(entry.reason).not.toContain('上游无补丁')
      expect(entry.reason).not.toContain('文件尾「残余」注释')
    }
  })

  it('到期日：例外条目取分组 review-by，残余 / override 取生成日 + 90 天', () => {
    const generatedOn = /^# 合计 .*；生成日 (\d{4}-\d{2}-\d{2})，/m.exec(osvText)?.[1]
    expect(generatedOn).toBeDefined()
    const ttlUntil = isoDateAfterDays(generatedOn!, OSV_CONFIG_TTL_DAYS)
    const expectedUntil = new Map(
      exceptionEntries.map((entry) => [entry.ghsa, entry.reviewBy] as const),
    )
    const entries = parseOsvConfig(osvText)
    for (const entry of entries) {
      expect(entry.effectiveUntil).toBe(expectedUntil.get(entry.id) ?? ttlUntil)
    }
    // 文件头：全部条目共享同一致效日时写单一值；混合时写「逐条标注」
    const distinct = new Set([...entries.map((entry) => entry.effectiveUntil), ttlUntil])
    if (distinct.size === 1) {
      expect(osvText).toContain(`effectiveUntil ${[...distinct][0]}。`)
    } else {
      expect(osvText).toContain('effectiveUntil 逐条标注')
    }
  })

  it('audit 快照里的已知残余（若有）必须有条目，且不会被读成接受登记', () => {
    const baseline = parseBaseline(baselineText)
    const entries = parseOsvConfig(osvText)
    for (const item of baseline) {
      const parsed = entries.find((entry) => entry.id === item.ghsa)
      expect(parsed, `快照条目 ${item.pkg} / ${item.ghsa} 不在 osv-scanner.toml 里`).toBeDefined()
      expect(parsed?.reason).toContain('不属于接受登记')
    }
    // 清零后快照为空：投影里不应再出现「已知残余」口径的条目（将来新增残余时上面循环负责）
    if (baseline.length === 0) {
      expect(entries.some((entry) => entry.reason.includes('已知残余'))).toBe(false)
    }
  })

  it('osv 数据质量例外（PackageOverrides）与常量锁步，且不进 IgnoredVulns', () => {
    const overrideBlocks = osvText.split(/\r?\n/).filter((line) => line === '[[PackageOverrides]]')
    expect(overrideBlocks).toHaveLength(OSV_PACKAGE_OVERRIDES.length)
    for (const override of OSV_PACKAGE_OVERRIDES) {
      expect(osvText).toContain(`name = "${override.name}"`)
      expect(osvText).toContain(`version = "${override.version}"`)
      expect(osvText).toContain(`ecosystem = "${override.ecosystem}"`)
      expect(osvText).toContain('vulnerability.ignore = true')
      expect(osvText).toContain(override.reason)
    }
    // 例外不是接受登记：它只出现在 PackageOverrides，不进入 IgnoredVulns
    expect(
      parseOsvConfig(osvText).some((entry) => entry.reason.includes('GHSA-mp7h-j8pr-w35w')),
    ).toBe(false)
  })
})

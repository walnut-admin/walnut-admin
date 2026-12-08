/**
 * 锁文件去重门禁的**纯逻辑**用例（不跑 pnpm）。
 *
 * 判据：① name@version 键的切分（scoped 包名 / prerelease / build metadata / 非 semver 键）；
 * ② 四个统计指标（resolved components / duplicated names / excess instances / multi-major）；
 * ③ 多文档锁只取 workspace 图（packages 最多的那份）；④ 信息性输出的字段与 TODO 口径。
 */

import { describe, expect, it } from 'vitest'
import {
  collectDedupeStats,
  formatDedupeStats,
  parsePackageKey,
  summarizeLockfilePackages,
} from '../dedupe-check.ts'

const ZERO_STATS = {
  resolvedComponents: 0,
  uniqueNames: 0,
  duplicatedNames: 0,
  excessInstances: 0,
  multiMajorNames: 0,
}

describe('parsePackageKey —— name@version 切分', () => {
  it('unscoped / scoped / prerelease / build metadata', () => {
    expect(parsePackageKey('lodash@4.17.21')).toEqual({ name: 'lodash', version: '4.17.21' })
    expect(parsePackageKey('@babel/core@7.29.17')).toEqual({
      name: '@babel/core',
      version: '7.29.17',
    })
    expect(parsePackageKey('foo@1.0.0-beta.1')).toEqual({ name: 'foo', version: '1.0.0-beta.1' })
    expect(parsePackageKey('foo@1.0.0+build.1')).toEqual({ name: 'foo', version: '1.0.0+build.1' })
  })

  it('没有 semver 版本后缀的键返回 null（不参与重复统计）', () => {
    expect(parsePackageKey('foo')).toBeNull()
    expect(parsePackageKey('foo@latest')).toBeNull()
    expect(parsePackageKey('@scope/name')).toBeNull()
    expect(parsePackageKey('@1.0.0')).toBeNull()
  })
})

describe('summarizeLockfilePackages —— 四个重复指标', () => {
  it('重复名 / 多出副本 / 跨 major 分别计数', () => {
    const stats = summarizeLockfilePackages([
      'a@1.0.0',
      'a@1.1.0',
      'a@2.0.0',
      'b@1.0.0',
      '@scope/c@1.0.0',
      '@scope/c@1.0.1',
    ])
    expect(stats).toEqual({
      resolvedComponents: 6,
      uniqueNames: 3,
      duplicatedNames: 2,
      excessInstances: 3,
      multiMajorNames: 1,
    })
  })

  it('空集合全为 0', () => {
    expect(summarizeLockfilePackages([])).toEqual(ZERO_STATS)
  })

  it('非 semver 键仍算 component，但不制造版本 / 重复', () => {
    expect(summarizeLockfilePackages(['foo', 'bar@1.0.0'])).toEqual({
      ...ZERO_STATS,
      resolvedComponents: 2,
      uniqueNames: 1,
    })
  })
})

describe('collectDedupeStats —— 多文档锁取 workspace 图', () => {
  it('取 packages 条目最多的那份文档，不把 packageManagerDependencies 混进统计', () => {
    const lock = [
      '---',
      "lockfileVersion: '9.0'",
      'packages:',
      "  'pnpm@12.26.0': {}",
      '---',
      "lockfileVersion: '9.0'",
      'packages:',
      "  'a@1.0.0': {}",
      "  'a@1.1.0': {}",
      "  '@scope/c@1.0.0': {}",
    ].join('\n')
    expect(collectDedupeStats(lock)).toEqual({
      resolvedComponents: 3,
      uniqueNames: 2,
      duplicatedNames: 1,
      excessInstances: 1,
      multiMajorNames: 0,
    })
  })

  it('空文本返回全 0（不抢 pnpm dedupe --check 的失败口径）', () => {
    expect(collectDedupeStats('')).toEqual(ZERO_STATS)
  })

  it('畸形 YAML 也返回全 0（失败口径归 pnpm dedupe --check）', () => {
    expect(collectDedupeStats('packages: [')).toEqual(ZERO_STATS)
  })
})

describe('formatDedupeStats —— 信息性输出', () => {
  it('四个指标都出现，并明确标成信息性 + 留 TODO', () => {
    const text = formatDedupeStats({
      resolvedComponents: 10,
      uniqueNames: 8,
      duplicatedNames: 2,
      excessInstances: 2,
      multiMajorNames: 1,
    }).join('\n')
    expect(text).toContain('resolved components 10')
    expect(text).toContain('duplicated names 2')
    expect(text).toContain('excess instances 2')
    expect(text).toContain('multi-major names 1')
    expect(text).toContain('信息性')
    expect(text).toContain('TODO')
    expect(text).toContain('增长即红')
  })
})

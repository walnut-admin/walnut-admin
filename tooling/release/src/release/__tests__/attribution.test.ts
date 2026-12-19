/**
 * 归属规则：commit → 包。
 *
 * 本套用例的重点是**不变量**而不是穷举：本仓是单一 fixed 组，「归属到哪个包」不影响版本号，
 * 真正决定的是「这条提交要不要产生意图」。所以最贵的错误是**表里出现不存在的包** ——
 * 它会让一条提交为一个幽灵包写出版本意图。`SCOPE_TO_PACKAGE` 与 `workspacePackages()`
 * 的逐名比对就是拦这个的（靠它查出过 `'tooling': '@walnut/tooling'` 这条陈尸）。
 */

import type { ParsedCommit } from '../commit-intent.ts'
import { describe, expect, it } from 'vitest'
import {
  attributeCommit,
  buildAttributionContext,
  describeAttributionSkip,
  INFRA_CARRIER,
  SCOPE_TO_PACKAGE,
  workspacePackages,
} from '../attribution.ts'

/** 造一条最小可用的提交（本模块只读 `scope`；`type` 只在"类型本身该 skip"那类用例里用得上） */
function commit(scope: string | null, type = 'fix'): ParsedCommit {
  return {
    hash: 'deadbee',
    type,
    scope,
    breaking: false,
    summary: 'x',
  }
}

describe('sCOPE_TO_PACKAGE —— scope 兜底表的不变量', () => {
  it('表里每个值都是真实存在的 workspace 包（没有幽灵包名）', () => {
    const real = new Set(workspacePackages().map((pkg) => pkg.name))
    expect(real.size).toBeGreaterThan(0)
    const ghosts = Object.entries(SCOPE_TO_PACKAGE)
      .filter(([, pkgName]) => !real.has(pkgName))
      .map(([scope, pkgName]) => `${scope} → ${pkgName}`)
    expect(ghosts, `这些 scope 指向了不存在的包：\n  ${ghosts.join('\n  ')}`).toEqual([])
  })

  it('表里没有 `tooling` —— 它是「在册但不是包」的 scope，靠路径归属', () => {
    expect(SCOPE_TO_PACKAGE).not.toHaveProperty('tooling')
  })

  it('每个键都是 commitlint 白名单里的包名段（scope 写不出来就永远走不到）', () => {
    // commitlint 的 scope 白名单 = 包名 + 基础设施 scope（见 @walnut/commitlint-config）
    const allowed = new Set([
      ...Object.keys(SCOPE_TO_PACKAGE),
      'eslint-config',
      'commitlint-config',
      'tooling',
      'docker',
      'deploy',
      'pnpm',
      'release',
    ])
    const packageNames = new Set(
      workspacePackages().map((pkg) => pkg.name.replace(/^@walnut\//, '')),
    )
    for (const scope of Object.keys(SCOPE_TO_PACKAGE))
      expect(allowed.has(scope) && packageNames.has(scope), `${scope} 既不在白名单也不是包名`).toBe(
        true,
      )
  })
})

describe('attributeCommit —— 路径优先、scope 兜底、否则不发版', () => {
  const context = buildAttributionContext()

  it('路径命中时按最长前缀归属，忽略 scope', () => {
    expect(
      attributeCommit(commit('docs'), ['tooling/release/src/release/steps.ts'], context),
    ).toEqual(['@walnut/release'])
  })

  it('一个提交可以命中多个包', () => {
    const got = attributeCommit(
      commit('admin'),
      ['apps/admin/src/main.ts', 'packages/platform-any/contract/src/index.ts'],
      context,
    )
    expect(got).toEqual(['@walnut/admin', '@walnut/contract'])
  })

  it('嵌套在目录组容器里的包按完整包目录路径归属（SDK 组 sdk/sign）', () => {
    expect(
      attributeCommit(commit('docs'), ['packages/platform-any/sdk/sign/src/index.ts'], context),
    ).toEqual(['@walnut/sign-sdk'])
    // 目录组容器本身不是包：只改组级 README 不产生路径归属（无包命中 → 基建载体包）
    expect(
      attributeCommit(commit('pnpm'), ['packages/platform-any/sdk/README.md'], context),
    ).toEqual([INFRA_CARRIER])
  })

  it('路径一个包都没命中时用 scope 兜底', () => {
    expect(attributeCommit(commit('contract'), ['turbo.json'], context)).toEqual([
      '@walnut/contract',
    ])
  })

  it('基础设施 scope 挂到载体包（见 INFRA_CARRIER：pnpm 只接受本 workspace 的真实包名）', () => {
    for (const scope of ['docker', 'deploy', 'pnpm', 'release'])
      expect(attributeCommit(commit(scope), ['turbo.json'], context)).toEqual([INFRA_CARRIER])
  })

  it('scope=tooling 且没有路径命中时也挂载体包（它确实改了仓库级文件）', () => {
    expect(attributeCommit(commit('tooling'), ['turbo.json'], context)).toEqual([INFRA_CARRIER])
  })

  it('scope=tooling 但改了工具链包时，仍然按**路径**归属', () => {
    expect(attributeCommit(commit('tooling'), ['tooling/scripts/src/lib/git.ts'], context)).toEqual(
      ['@walnut/scripts'],
    )
  })

  it('未在册的 scope 只要改了文件也挂载体包（静默丢弃会让"修了却发不出去"）', () => {
    expect(attributeCommit(commit('nope'), ['turbo.json'], context)).toEqual([INFRA_CARRIER])
  })

  it('没有 scope 但改了文件同样挂载体包', () => {
    expect(attributeCommit(commit(null), ['turbo.json'], context)).toEqual([INFRA_CARRIER])
  })

  it('**一个文件都没改**才是真的不产生意图（空提交）', () => {
    expect(attributeCommit(commit('release'), [], context)).toBeNull()
    expect(attributeCommit(commit(null), [], context)).toBeNull()
  })
})

describe('describeAttributionSkip —— 日志里要能看懂为什么没意图', () => {
  it('空改动', () => {
    expect(describeAttributionSkip(commit('contract'), [])).toBe('空改动（没有改任何文件）')
  })

  it('类型本身是 skip 的（docs / chore / …）说清是类型挡的，而不是路径', () => {
    expect(describeAttributionSkip(commit('release', 'chore'), ['turbo.json'])).toContain(
      '类型 chore',
    )
  })

  it('仍未归因时，指出它本该挂到载体包（说明这是不该发生的情况）', () => {
    expect(describeAttributionSkip(commit('nope', 'fix'), ['turbo.json'])).toContain(INFRA_CARRIER)
  })
})

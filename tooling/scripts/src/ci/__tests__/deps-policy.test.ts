import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  checkDepsPolicy,
  collectDepsPolicyFindings,
  packageManagerVersionFromLock,
} from '../deps-policy.ts'

const GOOD_WORKSPACE: Record<string, unknown> = {
  catalogMode: 'strict',
  saveExact: true,
  minimumReleaseAge: 1440,
  minimumReleaseAgeStrict: true,
  trustPolicy: 'no-downgrade',
  blockExoticSubdeps: true,
  strictDepBuilds: true,
  minimumReleaseAgeExclude: ['fresh@1.2.3'],
  trustPolicyExclude: ['old@2.0.0'],
  allowBuilds: { 'electron@45.8.2': true, esbuild: false },
}

const GOOD_ROOT: Record<string, unknown> = { packageManager: 'pnpm@12.30.1' }

const GOOD_LOCK = [
  '---',
  "lockfileVersion: '9.0'",
  'importers:',
  '  .:',
  '    packageManagerDependencies:',
  '      pnpm:',
  '        specifier: 12.30.1',
  '        version: 12.30.1',
  'packages:',
  '  fresh@1.2.3:',
  '    resolution: {integrity: sha512-x}',
  '  old@2.0.0:',
  '    resolution: {integrity: sha512-y}',
  "  '@rolldown/binding-win32-x64-msvc@1.6.0':",
  '    resolution: {integrity: sha512-z}',
  '',
].join('\n')

function rules(workspace: Record<string, unknown> = GOOD_WORKSPACE): string[] {
  return checkDepsPolicy({
    workspace,
    rootManifest: GOOD_ROOT,
    lockfile: GOOD_LOCK,
  }).map((finding) => finding.rule)
}

function workspaceWith(overrides: Record<string, unknown>): Record<string, unknown> {
  return { ...GOOD_WORKSPACE, ...overrides }
}

describe('checkDepsPolicy —— 安全策略在位时零发现', () => {
  it('好的 fixture 全部通过', () => {
    expect(rules()).toEqual([])
  })

  it('允许 `||` 拼多条精确版本，并要求每一条都仍在 lock 里', () => {
    expect(rules(workspaceWith({ minimumReleaseAgeExclude: ['fresh@1.2.3 || 1.2.4'] }))).toEqual([
      'release-age-exclude-stale',
    ])
  })

  it('允许 pnpm 12.26+ 的受 scope 限制名称通配 + 精确版本，且 lock 必须有匹配版本', () => {
    expect(
      rules(
        workspaceWith({
          minimumReleaseAgeExclude: ['@rolldown/binding-*@1.6.0'],
          trustPolicyExclude: ['@rolldown/binding-*@1.6.0'],
        }),
      ),
    ).toEqual([])
    expect(rules(workspaceWith({ minimumReleaseAgeExclude: ['@rolldown/other-*@1.6.0'] }))).toEqual(
      ['release-age-exclude-stale'],
    )
  })
})

describe('checkDepsPolicy —— 单项策略被放松必须判红', () => {
  it.each([
    ['catalog-mode', { catalogMode: 'prefer' }],
    ['save-exact', { saveExact: false }],
    ['release-age', { minimumReleaseAge: 0 }],
    ['release-age', { minimumReleaseAge: undefined }],
    ['release-age-strict', { minimumReleaseAgeStrict: false }],
    ['trust-policy', { trustPolicy: 'off' }],
    ['exotic-subdeps', { blockExoticSubdeps: false }],
    ['strict-dep-builds', { strictDepBuilds: false }],
    ['trust-lockfile', { trustLockfile: true }],
    ['dangerously-allow-all-builds', { dangerouslyAllowAllBuilds: true }],
  ] as const)('%s: %j', (rule, override) => {
    expect(rules(workspaceWith(override))).toContain(rule)
  })

  it('minimumReleaseAge 低于 1440 或不是数字都判红', () => {
    expect(rules(workspaceWith({ minimumReleaseAge: 1439 }))).toContain('release-age')
    expect(rules(workspaceWith({ minimumReleaseAge: '1440' }))).toContain('release-age')
  })
})

describe('checkDepsPolicy —— 例外必须精确且不能陈旧', () => {
  it.each(['@scope/*', 'fresh', 'fresh@^1.2.3', 'fresh@1.2.x', 'a>fresh@1.2.3'])(
    'minimumReleaseAgeExclude 的 %s 不是精确 name@version',
    (entry) => {
      expect(rules(workspaceWith({ minimumReleaseAgeExclude: [entry] }))).toContain(
        'release-age-exclude-exact',
      )
    },
  )

  it('trustPolicyExclude 同样拒绝范围 / 裸名', () => {
    expect(rules(workspaceWith({ trustPolicyExclude: ['old@^2.0.0'] }))).toContain(
      'trust-policy-exclude-exact',
    )
  })

  it('不再被 lock 解析的 exact 豁免判红（本轮清掉的那类陈旧条目）', () => {
    expect(
      rules(workspaceWith({ trustPolicyExclude: ['old@2.0.0', 'chokidar@4.0.3', 'semver@5.7.2'] })),
    ).toEqual(['trust-policy-exclude-stale', 'trust-policy-exclude-stale'])
    expect(rules(workspaceWith({ minimumReleaseAgeExclude: ['gone@9.9.9'] }))).toEqual([
      'release-age-exclude-stale',
    ])
  })

  it('非数组 / 空条目不是「无豁免」而是格式违例', () => {
    expect(rules(workspaceWith({ minimumReleaseAgeExclude: 'fresh@1.2.3' }))).toContain(
      'release-age-exclude-exact',
    )
    expect(rules(workspaceWith({ trustPolicyExclude: [''] }))).toContain(
      'trust-policy-exclude-exact',
    )
  })
})

describe('checkDepsPolicy —— allowBuilds 的 true 必须逐版本批准', () => {
  it('裸名 true 判红', () => {
    expect(rules(workspaceWith({ allowBuilds: { electron: true, esbuild: false } }))).toEqual([
      'allow-builds-exact',
    ])
    expect(rules(workspaceWith({ allowBuilds: { lefthook: true } }))).toEqual([
      'allow-builds-exact',
    ])
  })

  it('精确版本 true 通过；false 的裸名 / 精确版本都允许', () => {
    expect(
      rules(workspaceWith({ allowBuilds: { 'electron@45.8.2': true, lefthook: false } })),
    ).toEqual([])
    expect(
      rules(workspaceWith({ allowBuilds: { 'electron@45.8.2': true, 'core-js': false } })),
    ).toEqual([])
  })

  it('非布尔值判红', () => {
    expect(rules(workspaceWith({ allowBuilds: { electron: 'yes' } }))).toContain(
      'allow-builds-shape',
    )
    expect(rules(workspaceWith({ allowBuilds: [] }))).toContain('allow-builds-shape')
  })
})

describe('checkDepsPolicy —— packageManager 与 lock 锁步', () => {
  it('缺 packageManager / 非精确 pin 判红', () => {
    for (const packageManager of [undefined, 'pnpm@^12.30.1', 'npm@12.30.1', 'pnpm'])
      expect(
        checkDepsPolicy({
          workspace: GOOD_WORKSPACE,
          rootManifest: { packageManager },
          lockfile: GOOD_LOCK,
        }).map((finding) => finding.rule),
      ).toContain('package-manager-pin')
  })

  it('与 lock 的 packageManagerDependencies.pnpm.version 不一致判红', () => {
    expect(
      checkDepsPolicy({
        workspace: GOOD_WORKSPACE,
        rootManifest: { packageManager: 'pnpm@12.30.0' },
        lockfile: GOOD_LOCK,
      }).map((finding) => finding.rule),
    ).toEqual(['package-manager-pin'])
  })

  it('lock 里读不到 packageManagerDependencies 也判红（不是静默通过）', () => {
    const lockWithoutPnpm = "lockfileVersion: '9.0'\npackages: {}\n"
    expect(packageManagerVersionFromLock(lockWithoutPnpm)).toBeNull()
    expect(
      checkDepsPolicy({
        workspace: GOOD_WORKSPACE,
        rootManifest: GOOD_ROOT,
        lockfile: lockWithoutPnpm,
      }).map((finding) => finding.rule),
    ).toContain('package-manager-pin')
  })

  it('无 packages 段的畸形 lock 不会把陈旧例外当成通过', () => {
    expect(
      checkDepsPolicy({
        workspace: GOOD_WORKSPACE,
        rootManifest: GOOD_ROOT,
        lockfile: 'not: [valid',
      }).map((finding) => finding.rule),
    ).toEqual(expect.arrayContaining(['release-age-exclude-stale', 'trust-policy-exclude-stale']))
  })
})

describe('collectDepsPolicyFindings —— 文件读取与前置条件', () => {
  const GOOD_YAML = [
    'catalogMode: strict',
    'saveExact: true',
    'minimumReleaseAge: 1440',
    'minimumReleaseAgeStrict: true',
    'trustPolicy: no-downgrade',
    'blockExoticSubdeps: true',
    'strictDepBuilds: true',
    'minimumReleaseAgeExclude:',
    '  - fresh@1.2.3',
    'trustPolicyExclude:',
    '  - old@2.0.0',
    'allowBuilds:',
    "  'electron@45.8.2': true",
    '  esbuild: false',
    '',
  ].join('\n')

  it('真实文件形态的三件套 → 零发现', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'walnut-deps-policy-'))
    try {
      writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), GOOD_YAML, 'utf8')
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify(GOOD_ROOT), 'utf8')
      writeFileSync(path.join(dir, 'pnpm-lock.yaml'), GOOD_LOCK, 'utf8')
      expect(collectDepsPolicyFindings(dir)).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('缺文件 / 畸形 YAML 返回 precondition（不是静默通过）', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'walnut-deps-policy-'))
    try {
      expect(collectDepsPolicyFindings(dir).map((finding) => finding.rule)).toEqual([
        'precondition',
      ])
      writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'catalog: [', 'utf8')
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify(GOOD_ROOT), 'utf8')
      writeFileSync(path.join(dir, 'pnpm-lock.yaml'), GOOD_LOCK, 'utf8')
      expect(collectDepsPolicyFindings(dir).map((finding) => finding.rule)).toEqual([
        'precondition',
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

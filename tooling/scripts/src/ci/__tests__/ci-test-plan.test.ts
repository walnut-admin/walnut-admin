/**
 * CI 测试计划（Browser Mode 安装开关 + 根文件扫描测试补跑开关）的判据用例。
 *
 * 这道计划的价值全在「该装的一定装、该跑的一定跑、不该跑的不浪费」——所以三个方向都要有
 * 对照用例：命中、未命中、以及 base/head/计划/diff 不可信时的保守分支。
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { BROWSER_TEST_TASK_IDS } from '../browser-test-projects.ts'
import {
  affectedTaskIdsFromDry,
  decideCiPlan,
  formatStepSummary,
  isRootScannedPath,
  isUsableRef,
  publishCiPlan,
  runCiPlan,
  SCRIPTS_TEST_TASK_ID,
} from '../ci-test-plan.ts'

const BASE = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const HEAD = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const ADMIN_TASK = '@walnut/admin#test'

const facts = (overrides: Partial<Parameters<typeof decideCiPlan>[0]> = {}) => ({
  base: BASE,
  head: HEAD,
  affectedTasks: [],
  changedFiles: [],
  ...overrides,
})

describe('isRootScannedPath —— 哪些改动会触发根级扫描测试补跑', () => {
  it('workflow / composite action / deploy 全部命中（含其中的 Markdown）', () => {
    for (const file of [
      '.github/workflows/ci.yml',
      '.github/workflows/release.yml',
      '.github/actions/decrypt-env/action.yml',
      'deploy/post-verify.sh',
      'deploy/docker-compose.yml',
      'deploy/README.md',
      'deploy\\nginx\\conf.d\\api.conf',
    ])
      expect(isRootScannedPath(file), file).toBe(true)
  })

  it('根级非 Markdown 文件命中（配置 / 锁文件 / 脚本）', () => {
    for (const file of [
      'package.json',
      'turbo.json',
      'pnpm-workspace.yaml',
      'pnpm-lock.yaml',
      'lefthook.yml',
      '.oxfmtrc.json',
      'dependency-exceptions.yaml',
      'docker-bake.hcl',
      './commitlint.config.ts',
    ])
      expect(isRootScannedPath(file), file).toBe(true)
  })

  it('根级 Markdown 与包内文件不命中（内容门禁 / 包测试另有触发面）', () => {
    for (const file of [
      'README.md',
      'AGENTS.md',
      'CLAUDE.md',
      'apps/admin/src/foo.ts',
      'apps/admin/vitest.config.ts',
      'packages/platform-any/contract/src/index.ts',
      'tooling/scripts/src/lib/commands.ts',
      '',
    ])
      expect(isRootScannedPath(file), file).toBe(false)
  })
})

describe('isUsableRef —— 缺失 / 全零的 base/head 不可信', () => {
  it('空串、空白、全零与 undefined 都不可用', () => {
    for (const ref of ['', '   ', '0'.repeat(40), '0000000', undefined])
      expect(isUsableRef(ref), String(ref)).toBe(false)
  })

  it('真实 SHA / ref 可用', () => {
    expect(isUsableRef(BASE)).toBe(true)
    expect(isUsableRef('HEAD~1')).toBe(true)
    expect(isUsableRef('origin/main')).toBe(true)
  })
})

describe('decideCiPlan —— 浏览器安装开关', () => {
  it('计划包含 @walnut/admin#test ⇒ 安装浏览器', () => {
    const decision = decideCiPlan(facts({ affectedTasks: [ADMIN_TASK, '@walnut/docs#test'] }))
    expect(decision.browserInstall).toBe(true)
    expect(decision.reasons.join('\n')).toContain(ADMIN_TASK)
  })

  it('计划不含 @walnut/admin#test ⇒ 跳过浏览器安装与缓存', () => {
    const decision = decideCiPlan(
      facts({
        affectedTasks: ['@walnut/contract#test'],
        changedFiles: ['.github/workflows/ci.yml'],
      }),
    )
    expect(decision.browserInstall).toBe(false)
    expect(decision.reasons.join('\n')).toContain('跳过浏览器安装')
  })

  it('只要计划包含 @walnut/admin#test 就安装，不按 diff 路径猜', () => {
    // 脚本只信 affectedTasks；同一个 affected 列表配任何 diff 都一样
    const a = decideCiPlan(
      facts({ affectedTasks: [ADMIN_TASK], changedFiles: ['apps/foo/bar.ts'] }),
    )
    const b = decideCiPlan(facts({ affectedTasks: [ADMIN_TASK], changedFiles: [] }))
    expect(a.browserInstall).toBe(true)
    expect(b.browserInstall).toBe(true)
  })

  it('门禁清单确实含 @walnut/admin#test（与守卫测试同一真源）', () => {
    expect(BROWSER_TEST_TASK_IDS).toContain(ADMIN_TASK)
  })
})

describe('decideCiPlan —— 根级扫描测试补跑开关', () => {
  it('计划已包含 @walnut/scripts#test ⇒ 不重复补跑（即使 diff 命中根文件）', () => {
    const decision = decideCiPlan(
      facts({
        affectedTasks: [ADMIN_TASK, SCRIPTS_TEST_TASK_ID],
        changedFiles: ['.github/workflows/ci.yml', 'deploy/post-verify.sh'],
      }),
    )
    expect(decision.scriptsSupplement).toBe(false)
    expect(decision.reasons.join('\n')).toContain('不重复补跑')
  })

  it('计划不含 scripts#test 且 diff 命中 workflow ⇒ 补跑', () => {
    const decision = decideCiPlan(
      facts({ affectedTasks: [ADMIN_TASK], changedFiles: ['.github/workflows/ci.yml'] }),
    )
    expect(decision.scriptsSupplement).toBe(true)
    expect(decision.reasons.join('\n')).toContain('.github/workflows/ci.yml')
  })

  it('计划不含 scripts#test 且 diff 命中 deploy / 根配置 ⇒ 补跑', () => {
    for (const file of ['deploy/post-verify.sh', 'lefthook.yml', 'turbo.json', 'pnpm-lock.yaml']) {
      const decision = decideCiPlan(facts({ affectedTasks: [], changedFiles: [file] }))
      expect(decision.scriptsSupplement, file).toBe(true)
    }
  })

  it('计划不含 scripts#test 且 diff 只动包内源码 / 根 Markdown ⇒ 不补跑', () => {
    for (const files of [
      ['apps/admin/src/views/foo.ts'],
      ['packages/platform-any/contract/src/index.ts'],
      ['README.md', 'AGENTS.md'],
      [],
    ]) {
      const decision = decideCiPlan(facts({ affectedTasks: [], changedFiles: files }))
      expect(decision.scriptsSupplement, files.join(',')).toBe(false)
    }
  })
})

describe('decideCiPlan —— 不可确定时保守执行（fail-open）', () => {
  it('base/head 缺失或全零 ⇒ 即使传了「空计划」也不采信：装浏览器 + 补跑', () => {
    for (const overrides of [
      { base: undefined, head: undefined },
      { base: '', head: HEAD },
      { base: BASE, head: '' },
      { base: '0'.repeat(40), head: HEAD },
      { base: BASE, head: '0'.repeat(40) },
    ]) {
      const decision = decideCiPlan(facts({ ...overrides, affectedTasks: [], changedFiles: [] }))
      expect(decision.browserInstall, JSON.stringify(overrides)).toBe(true)
      expect(decision.scriptsSupplement, JSON.stringify(overrides)).toBe(true)
      expect(decision.reasons.join('\n')).toContain('base/head')
    }
  })

  it('计划不可解析（affectedTasks=null）⇒ 装浏览器 + 补跑，并带出错误摘要', () => {
    const decision = decideCiPlan(
      facts({
        affectedTasks: null,
        changedFiles: ['apps/admin/src/x.ts'],
        planError: 'turbo plan exploded',
      }),
    )
    expect(decision.browserInstall).toBe(true)
    expect(decision.scriptsSupplement).toBe(true)
    expect(decision.reasons.join('\n')).toContain('turbo plan exploded')
  })

  it('计划正常但不含 scripts#test、diff 拿不到（changedFiles=null）⇒ 补跑', () => {
    const decision = decideCiPlan(
      facts({
        affectedTasks: [],
        changedFiles: null,
        diffError: 'fatal: bad revision',
      }),
    )
    expect(decision.browserInstall).toBe(false)
    expect(decision.scriptsSupplement).toBe(true)
    expect(decision.reasons.join('\n')).toContain('fatal: bad revision')
  })

  it('计划已含 scripts#test 且 diff 拿不到 ⇒ 仍不重复补跑', () => {
    const decision = decideCiPlan(
      facts({ affectedTasks: [SCRIPTS_TEST_TASK_ID], changedFiles: null, diffError: 'x' }),
    )
    expect(decision.scriptsSupplement).toBe(false)
  })
})

describe('affectedTaskIdsFromDry —— 只信 turbo 的 dry=json 形状', () => {
  it('解析 taskId 列表（去重、排序）', () => {
    const raw = JSON.stringify({
      tasks: [
        { taskId: '@walnut/scripts#test', task: 'test' },
        { taskId: '@walnut/admin#test', task: 'test' },
        { taskId: '@walnut/admin#test', task: 'test' },
      ],
      packages: [],
    })
    expect(affectedTaskIdsFromDry(raw)).toEqual(['@walnut/admin#test', '@walnut/scripts#test'])
  })

  it('空计划（tasks: []）合法，返回空数组（不是「解析失败」）', () => {
    expect(affectedTaskIdsFromDry(JSON.stringify({ tasks: [] }))).toEqual([])
  })

  it('turbo 的杂讯在 JSON 前面也能解析（从第一个 { 开始）', () => {
    const raw = `some warning\n${JSON.stringify({ tasks: [{ taskId: ADMIN_TASK }] })}\n`
    expect(affectedTaskIdsFromDry(raw)).toEqual([ADMIN_TASK])
  })

  it('形状不对直接抛：没有 JSON / 没有 tasks / tasks 非数组 / taskId 全缺失', () => {
    expect(() => affectedTaskIdsFromDry('not json at all')).toThrow()
    expect(() => affectedTaskIdsFromDry('{}')).toThrow()
    expect(() => affectedTaskIdsFromDry('{"tasks": "nope"}')).toThrow()
    expect(() => affectedTaskIdsFromDry('{"tasks": [{"task": "test"}]}')).toThrow()
  })
})

describe('runCiPlan —— git / turbo 求解失败时折算为保守 facts', () => {
  it('base/head 不可用 ⇒ 不调 git / turbo，直接保守', () => {
    const readDiff = vi.fn(() => '')
    const readAffected = vi.fn(() => '{"tasks":[]}')
    const decision = runCiPlan(
      '/unused',
      { TURBO_SCM_BASE: '', TURBO_SCM_HEAD: HEAD },
      { readDiff, readAffected },
    )
    expect(readDiff).not.toHaveBeenCalled()
    expect(readAffected).not.toHaveBeenCalled()
    expect(decision.browserInstall).toBe(true)
    expect(decision.scriptsSupplement).toBe(true)
  })

  it('diff 失败、计划为空 ⇒ 浏览器跳过（计划可信）+ 补跑（diff 不可信）', () => {
    const decision = runCiPlan(
      '/unused',
      { TURBO_SCM_BASE: BASE, TURBO_SCM_HEAD: HEAD },
      {
        readDiff: () => {
          throw new Error('bad revision')
        },
        readAffected: () => '{"tasks":[]}',
      },
    )
    expect(decision.browserInstall).toBe(false)
    expect(decision.scriptsSupplement).toBe(true)
    expect(decision.reasons.join('\n')).toContain('bad revision')
  })

  it('turbo 计划失败、diff 只有包内文件 ⇒ 两个开关都保守（浏览器装、scripts 补）', () => {
    const decision = runCiPlan(
      '/unused',
      { TURBO_SCM_BASE: BASE, TURBO_SCM_HEAD: HEAD },
      {
        readDiff: () => 'apps/admin/src/x.ts\n',
        readAffected: () => {
          throw new Error('turbo exploded')
        },
      },
    )
    expect(decision.browserInstall).toBe(true)
    expect(decision.scriptsSupplement).toBe(true)
    expect(decision.reasons.join('\n')).toContain('turbo exploded')
  })

  it('正常路径：diff 命中 workflow 且计划不含 scripts#test ⇒ 只补跑 scripts', () => {
    const decision = runCiPlan(
      '/unused',
      { TURBO_SCM_BASE: BASE, TURBO_SCM_HEAD: HEAD },
      {
        readDiff: () => '.github/workflows/ci.yml\r\napps/docs/README.md\r\n',
        readAffected: () => JSON.stringify({ tasks: [{ taskId: '@walnut/docs#test' }] }),
      },
    )
    expect(decision.browserInstall).toBe(false)
    expect(decision.scriptsSupplement).toBe(true)
    expect(decision.changedFiles).toEqual(['.github/workflows/ci.yml', 'apps/docs/README.md'])
  })

  it('正常路径：计划包含 admin 与 scripts ⇒ 装浏览器但不重复补跑 scripts', () => {
    const decision = runCiPlan(
      '/unused',
      { TURBO_SCM_BASE: BASE, TURBO_SCM_HEAD: HEAD },
      {
        readDiff: () => 'deploy/post-verify.sh\n',
        readAffected: () =>
          JSON.stringify({ tasks: [{ taskId: ADMIN_TASK }, { taskId: SCRIPTS_TEST_TASK_ID }] }),
      },
    )
    expect(decision.browserInstall).toBe(true)
    expect(decision.scriptsSupplement).toBe(false)
  })
})

describe('输出（GITHUB_OUTPUT / GITHUB_STEP_SUMMARY）', () => {
  it('publishCiPlan 写两个布尔输出与可读摘要', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'walnut-ci-plan-'))
    const outputFile = path.join(dir, 'output.txt')
    const summaryFile = path.join(dir, 'summary.md')
    writeFileSync(outputFile, '')
    writeFileSync(summaryFile, '')
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const decision = decideCiPlan({
        base: BASE,
        head: HEAD,
        affectedTasks: [ADMIN_TASK],
        changedFiles: ['.github/workflows/ci.yml'],
      })
      publishCiPlan(decision, { GITHUB_OUTPUT: outputFile, GITHUB_STEP_SUMMARY: summaryFile })
      expect(readFileSync(outputFile, 'utf8')).toBe(
        'browser_install=true\nscripts_supplement=true\n',
      )
      const summary = readFileSync(summaryFile, 'utf8')
      expect(summary).toContain('## CI 测试计划')
      expect(summary).toContain(`| base | \`${BASE}\` |`)
      expect(summary).toContain('| 安装 Chromium headless shell | 是 |')
      expect(summary).toContain('| 补跑 @walnut/scripts 测试 | 是 |')
      expect(summary).toContain('.github/workflows/ci.yml')
    } finally {
      log.mockRestore()
    }
  })

  it('缺少 GITHUB_OUTPUT / GITHUB_STEP_SUMMARY 时只打印、不报错', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      expect(() =>
        publishCiPlan(decideCiPlan(facts({ affectedTasks: [ADMIN_TASK] })), {}),
      ).not.toThrow()
    } finally {
      log.mockRestore()
    }
  })

  it('formatStepSummary：未知文件数写「未知」，不把 null 渲染成 0', () => {
    const summary = formatStepSummary(
      decideCiPlan(facts({ changedFiles: null, affectedTasks: [] })),
    )
    expect(summary).toContain('| 变更文件数 | 未知 |')
  })
})

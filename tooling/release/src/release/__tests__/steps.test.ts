/**
 * 第 4–5 步（steps.ts）：全量电池表的机械审计 + 顺序不变式的源码断言。
 *
 * `runReleaseGates` 仍然**刻意不调**：它会真的起子进程（pnpm / turbo），既需要仓库状态，
 * 也远超单测该碰的边界。要钉的性质用三种方式拿：
 *   ① 表本身通过导出的纯函数读（`releaseBatteryArgvs` / `releaseBatteryIds` …）；
 *   ② 顺序不变式（门禁在打 tag **之前**）用源码文本的索引断言；
 *   ③ `runReleaseBattery` 可以调 —— 它接受可注入执行器（`BatteryExecutor`），用例传假执行器，
 *      于是**记账接线**（跳过段有没有进未验证）能被真循环验到，而不真起子进程。
 */

import type { ReleaseUi } from '../ui.ts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '@walnut/scripts/lib/repo-root'
import { describe, expect, it } from 'vitest'
import {
  buildReleaseBranchPushArgs,
  buildTagPushArgs,
  openapiSyncSkipped,
  parseOpenapiVersion,
  releaseBatteryArgvs,
  releaseBatteryCount,
  releaseBatteryIds,
  releaseBatterySkippedCount,
  releaseBatterySkips,
  releaseBatterySummary,
  releaseBatteryTally,
  runReleaseBattery,
} from '../steps.ts'

describe('releaseBatteryArgvs —— 会跑的那几行', () => {
  it('表非空，且每一行都是非空字符串数组（表被改成空数组会当场失败）', () => {
    const argvs = releaseBatteryArgvs()
    expect(argvs.length).toBeGreaterThan(0)
    for (const argv of argvs) {
      expect(Array.isArray(argv)).toBe(true)
      expect(argv.length).toBeGreaterThan(0)
      for (const token of argv) expect(token.length).toBeGreaterThan(0)
    }
  })

  it('逐行钉住会跑的电池（顺序即执行顺序）', () => {
    expect(releaseBatteryArgvs()).toEqual([
      ['hooks:check'],
      ['boundaries'],
      ['madge:check'],
      ['exec', 'turbo', 'run', 'lint'],
      ['exec', 'turbo', 'run', 'lint:root'],
      ['lint:oxlint'],
      ['format:check'],
      ['exec', 'turbo', 'run', 'types:check'],
      ['types:check:root'],
      ['exec', 'turbo', 'run', 'test'],
      ['syncpack:lint'],
      ['dedupe:check'],
      ['audit:check'],
      ['deps:policy'],
      ['change', 'check'],
      ['lint:workflows'],
      ['lint:workflows-shell'],
      ['lint:dynamic-imports'],
      ['lint:docs-refs'],
      ['lint:docs-home'],
      ['lint:adr'],
      ['lint:doc-ts'],
      ['lint:doc-budget'],
      ['lint:doc-norm'],
      ['lint:emoji'],
      ['lint:encoding'],
      ['lint:evidence'],
      ['lint:no-npx'],
      ['lint:seed'],
      ['openapi:check'],
      ['contract:lint'],
      ['contract:routes'],
      ['contract:coverage'],
      ['contract:permissions'],
      ['contract:i18n'],
      ['lint:dts'],
      ['lint:turbo-cache'],
      ['lint:ui-layers'],
      ['lint:lockfile'],
      ['lint:nginx-headers'],
      ['lint:post-verify'],
      ['lint:secrets'],
      ['lint:exports'],
      ['lint:pre-hooks'],
    ])
  })

  it('根级 lint 走 turbo 根任务 `//#lint:root`，且整条电池里只出现一次', () => {
    const argvs = releaseBatteryArgvs()
    expect(argvs).toContainEqual(['exec', 'turbo', 'run', 'lint:root'])
    // 这条断言曾从「直接跑根脚本」改成 `turbo run lint lint:root`：根 turbo.json 定义了
    // `//#lint:root` 根任务（带精确 inputs）后，走 turbo 才有缓存（冷跑 3.8s → 热跑 0.1s）。
    const hits = argvs.filter((a) => a.join(' ').includes('lint:root'))
    expect(hits, '根级 lint 在电池里只能出现一次').toHaveLength(1)
  })

  it('暂缓的 build 不在会跑的序列里', () => {
    expect(releaseBatteryArgvs()).not.toContainEqual(['build'])
  })

  it('返回的是拷贝：改它不影响下一次调用', () => {
    const first = releaseBatteryArgvs()
    first[0]?.push('被污染的 token')
    expect(releaseBatteryArgvs()[0]).not.toContain('被污染的 token')
  })
})

describe('电池计数与 id 集合', () => {
  it('会跑的条数 + 暂缓的条数 = 整表长度', () => {
    const tableLength = releaseBatteryIds().length
    expect(releaseBatteryCount() + releaseBatterySkippedCount()).toBe(tableLength)
    expect(releaseBatteryArgvs().length).toBe(releaseBatteryCount())
  })

  it('id 无重复且都非空', () => {
    const ids = releaseBatteryIds()
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id.length).toBeGreaterThan(0)
  })

  // 暂缓的**只能是**「本地跑不了 / 要分钟级」的那几条，且每条都要写清理由（不是静默少跑）。
  // 从 1 条变 2 条：新增的 `dist-secrets`（产物去密体检）与 `build` 是一对 ——
  // 它扫的就是 `apps/admin/dist`，本地没构建时它只会报「前置条件未满足」。
  it('被暂缓的只有 build 与 dist-secrets 两行，且暂缓理由都写在表里', () => {
    const skips = releaseBatterySkips()
    expect(skips.map((item) => item.id)).toEqual(['build', 'dist-secrets'])
    for (const item of skips) expect(item.skip.length, `${item.id} 没写暂缓理由`).toBeGreaterThan(0)
    expect(releaseBatterySkippedCount()).toBe(2)
  })
})

/**
 * 「跳过」在发版侧的口径（SKIP 四态化的第二半）。
 *
 * 为什么值得单独一段：`runReleaseBattery` 会真起 pnpm（分钟级），用例碰不到；而它里面
 * **唯一**把「未验证」报出来的地方就是收尾那两行 —— 那两行的措辞是纯函数算的，可以钉死。
 * 没有这一段的话，「有未验证项必须分开报、不许说全绿」这条口径就只写在注释里。
 */
describe('releaseBatterySummary —— 未验证必须单列', () => {
  it('全部真跑通过时保持原话（读者不用重新学）', () => {
    const summary = releaseBatterySummary(26, [])
    expect(summary.ok).toContain('全绿')
    expect(summary.warning).toBeNull()
  })

  it('有未验证项时：分开报数，且**不许**再说全绿', () => {
    const summary = releaseBatterySummary(24, ['workflows', 'workflows-shell'])
    expect(summary.ok).toContain('24 条真跑通过')
    expect(summary.ok).toContain('2 条跳过（未验证）')
    expect(summary.ok).not.toContain('全绿')
    expect(summary.warning, '未验证必须有一条显眼的警告').not.toBeNull()
    expect(summary.warning).toContain('workflows / workflows-shell')
    expect(summary.warning).toContain('≠ 通过')
  })
})

/**
 * `--skip-gates=<id>` 的记账口径。
 *
 * 为什么值得单独一段：这条口径错的时候**没有任何一条别的用例会红** —— 表象是收尾行
 * 替人担保了一件根本没发生的事（把「跳过」算进「真跑通过」），而发版者只读那一行。
 * 断言走纯函数 `releaseBatteryTally`：它不碰子进程，却能证明「谁进了未验证、ranCount 扣了谁」。
 */
describe('releaseBatteryTally —— 没跑的段不许进「真跑通过」', () => {
  it('--skip-gates=lint ⇒ lint 进未验证、ranCount 减它（旧口径会把它算成通过）', () => {
    const total = releaseBatteryCount()
    const tally = releaseBatteryTally(['lint'], [])

    expect(tally.unverifiedIds).toEqual(['lint'])
    expect(tally.ranCount, '跳过项不许被算进「真跑通过」').toBe(total - 1)

    const summary = releaseBatterySummary(tally.ranCount, tally.unverifiedIds)
    expect(summary.ok).toContain(`${total - 1} 条真跑通过`)
    expect(summary.ok).toContain('1 条跳过（未验证）')
    expect(summary.ok, '有跳过项时不许说全绿').not.toContain('全绿')
    // 汇总必须**点名**它 —— 只说「1 条跳过」读者无从知道是哪一段没跑
    expect(summary.warning).toContain('lint')
  })

  it('显式跳过 + 本机缺工具（退 3）同口径：并集去重、回到电池表序、两个都扣', () => {
    const total = releaseBatteryCount()
    // 故意反序且**故意重复**传入：输出必须回到电池表序并去重
    const tally = releaseBatteryTally(['test', 'lint'], ['workflows', 'lint'])

    expect(tally.unverifiedIds).toEqual(['lint', 'test', 'workflows'])
    expect(tally.ranCount).toBe(total - 3)
  })

  it('表内 skip 暂缓项不参与扣减（它本来就不在 releaseBatteryCount 里，扣两次会把账算负）', () => {
    const total = releaseBatteryCount()
    const deferredIds = releaseBatterySkips().map((item) => item.id)
    expect(deferredIds.length).toBeGreaterThan(0)

    const tally = releaseBatteryTally(deferredIds, [])
    expect(tally.unverifiedIds).toEqual([])
    expect(tally.ranCount).toBe(total)
  })
})

/**
 * 记账**接线**（不是记账公式）：真循环 + 假执行器。
 *
 * 为什么必须有这一段：上面那组纯函数用例只证明「给对参数时算得对」，而原来的 bug 是
 * **循环里没把跳过的段喂进去** —— 公式对、接线错，收尾行照样撒谎。这一段让
 * `--skip-gates=lint` 走完整条循环，断言两件事：lint 的 argv 真的没被执行 + 汇总把它列进未验证。
 */
describe('runReleaseBattery —— 跳过段的记账接线', () => {
  function fakeUi(): { ui: ReleaseUi; logs: string[]; warns: string[] } {
    const logs: string[] = []
    const warns: string[] = []
    const ui = {
      log: (msg: string) => logs.push(msg),
      warn: (msg: string) => warns.push(msg),
      banner: () => {},
      emitJson: () => {},
      die: (code: 1 | 2, msg: string): never => {
        throw new Error(`die(${code}): ${msg}`)
      },
      childOptions: () => ({}),
      // 真起子进程 = 用例越界；走到这里说明执行器没被注入
      runPnpmStep: async () => {
        throw new Error('用例不许真起子进程：请注入 BatteryExecutor')
      },
      execPnpmSync: () => ({ code: 0, stdout: '', stderr: '' }),
      isInteractive: () => false,
      ask: async () => '',
      askSecret: async () => '',
    }
    return { ui: ui as unknown as ReleaseUi, logs, warns }
  }

  it('--skip-gates=lint：lint 不执行，且汇总把它列进「跳过（未验证）」、ranCount 减它', async () => {
    const { ui, logs, warns } = fakeUi()
    const ran: string[][] = []
    await runReleaseBattery(ui, new Set(['lint']), async (argv) => {
      ran.push(argv)
    })

    const total = releaseBatteryCount()
    // ① 被跳过的段**没有真的跑**（argv 里那个裸 'lint' 令牌只属于 lint 这一行）
    expect(ran.some((argv) => argv.includes('lint'))).toBe(false)
    expect(ran).toHaveLength(total - 1)
    // ② 汇总按「真跑通过 / 跳过（未验证）」分开报，且**点名** lint
    expect(logs.join('\n')).toContain(`${total - 1} 条真跑通过`)
    expect(logs.join('\n')).toContain('1 条跳过（未验证）')
    expect(logs.join('\n')).not.toContain('全绿')
    expect(warns.join('\n')).toContain('lint')
  })
})

describe('openapi 版本同步（提交前重导的判据）', () => {
  it('parseOpenapiVersion 读 info.version，坏输入返回 null', () => {
    expect(parseOpenapiVersion(JSON.stringify({ info: { version: '0.2.5' } }))).toBe('0.2.5')
    expect(parseOpenapiVersion(JSON.stringify({ info: {} }))).toBeNull()
    expect(parseOpenapiVersion(JSON.stringify({ info: { version: 3 } }))).toBeNull()
    expect(parseOpenapiVersion('{')).toBeNull()
  })

  it('openapiSyncSkipped 只认 --skip-gates=all / =openapi', () => {
    expect(openapiSyncSkipped(null)).toBe(false)
    expect(openapiSyncSkipped(['lint'])).toBe(false)
    expect(openapiSyncSkipped(['openapi'])).toBe(true)
    expect(openapiSyncSkipped(['lint', 'openapi'])).toBe(true)
    expect(openapiSyncSkipped('all')).toBe(true)
  })
})

describe('顺序不变式：门禁在远端写入之前，tag 打在合并提交上', () => {
  // 从**本用例自己的位置**推模块路径，而不是写死仓库相对路径：
  // 写死的那版在「release 从 scripts 包里拆成独立包」时当场失效（ENOENT），
  // 而它要断言的其实是「同一目录下的 steps.ts」——这个关系不随包搬家改变。
  const SOURCE_PATH = path.resolve(import.meta.dirname, '../steps.ts')
  const source = readFileSync(SOURCE_PATH, 'utf8')

  it('源码里 `runReleaseGates()` 的调用早于推 release 分支 / 建 PR / API 合并 / 打 tag', () => {
    const gateIndex = source.indexOf('await runReleaseGates(')
    const markers: [string, string][] = [
      ['推 release 分支', "runArgs('git', buildReleaseBranchPushArgs("],
      ['创建 PR', 'await createPullRequest('],
      ['合并 PR', 'await mergePullRequest('],
      ['打 tag', "'tag',"],
    ]

    expect(
      gateIndex,
      '`await runReleaseGates(` 必须出现在 steps.ts 里（Step 5 的门禁调用）',
    ).toBeGreaterThan(-1)
    for (const [label, marker] of markers) {
      const index = source.indexOf(marker)
      expect(index, `${label}（${marker}）必须出现在 steps.ts 里`).toBeGreaterThan(-1)
      expect(
        gateIndex < index,
        `门禁必须在${label}之前跑：runReleaseGates() 在第 ${gateIndex} 个字符处，${label} 在第 ${index} 个字符处。` +
          '顺序反了会让「本地全绿、发版成功、CI 的 verify 却红」变成可达 —— 那时远端已经有一个指向坏提交的 tag/PR。',
      ).toBe(true)
    }
  })

  it('tag 创建发生在合并与 fast-forward 本地 main 之后（tag 打在合并提交上）', () => {
    const mergeIndex = source.indexOf('await mergePullRequest(')
    const fastForwardIndex = source.indexOf('await fastForwardLocalMain(')
    const tagIndex = source.indexOf("'tag',")

    expect(mergeIndex).toBeGreaterThan(-1)
    expect(fastForwardIndex).toBeGreaterThan(-1)
    expect(tagIndex).toBeGreaterThan(-1)
    expect(
      mergeIndex < fastForwardIndex,
      '合并 PR 早于 fast-forward 本地 main（顺序反了会试图在 pre-merge release 提交上打 tag）',
    ).toBe(true)
    expect(
      fastForwardIndex < tagIndex,
      'fast-forward 本地 main 早于打 tag（tag 必须指向合并提交而不是 pre-merge release 提交）',
    ).toBe(true)
  })

  it('不再直接 push main（`--atomic` 推送已移除）', () => {
    expect(source).not.toContain("'--atomic'")
  })

  it('openapi 生成物的重导早于 `git add -A`（否则 release commit 里永远是旧版本字段）', () => {
    const syncIndex = source.indexOf('await syncOpenapiArtifacts(')
    const addIndex = source.indexOf("['-C', REPO_ROOT, 'add', '-A']")

    expect(
      syncIndex,
      '`await syncOpenapiArtifacts(` 必须出现在 steps.ts 里（提交前的重导）',
    ).toBeGreaterThan(-1)
    expect(addIndex, '`git add -A` 的 argv 字面量必须出现在 steps.ts 里').toBeGreaterThan(-1)
    expect(
      syncIndex < addIndex,
      `openapi 重导必须在 git add -A 之前：重导在第 ${syncIndex} 个字符处，add 在第 ${addIndex} 个字符处。` +
        '顺序反了 ⇒ openapi 门禁（提交后才重导 + git diff）每一次发版都是红的。',
    ).toBe(true)
  })
})

describe('推送 argv：只推 release 分支 / tag，不直接推 main', () => {
  it('release 分支首次创建：HEAD:refs/heads/release/vX.Y.Z（不含 main / --atomic）', () => {
    const args = buildReleaseBranchPushArgs('release/v1.2.3', null)
    expect(args).toEqual(['-C', REPO_ROOT, 'push', 'origin', 'HEAD:refs/heads/release/v1.2.3'])
    expect(args).not.toContain('main')
    expect(args.join(' ')).not.toContain('--atomic')
  })

  it('release 分支已存在且指向别的提交：force-with-lease 绑定旧 sha', () => {
    const sha = 'a'.repeat(40)
    const args = buildReleaseBranchPushArgs('release/v1.2.3', sha)
    expect(args).toEqual([
      '-C',
      REPO_ROOT,
      'push',
      `--force-with-lease=refs/heads/release/v1.2.3:${sha}`,
      'origin',
      'HEAD:refs/heads/release/v1.2.3',
    ])
    expect(() => buildReleaseBranchPushArgs('release/v1.2.3', 'not-a-sha')).toThrow(
      '--force-with-lease 需要完整 commit sha',
    )
  })

  it('tag 推送只带 tag 一个 ref（不推 main、不带 --atomic）', () => {
    const args = buildTagPushArgs('v1.2.3')
    expect(args).toEqual(['-C', REPO_ROOT, 'push', 'origin', 'v1.2.3'])
    expect(args).not.toContain('main')
    expect(args.join(' ')).not.toContain('--atomic')
  })
})

/**
 * 电池表 ↔ 文档表的对账。
 *
 * `release.md` 里那张表是给人看的，但它是手抄的，真源是 `RELEASE_BATTERY` —— 加门禁不加
 * 文档、或删门禁忘了划掉文档，两边就分岔，而读者只会看到文档。
 * 已知边界：只改 md 时 `test --affected` 不会选中本包，这一段不跑；真正要防的方向（改了
 * 电池忘了改表）一定会跑到。md 也不进本任务缓存键（根 turbo.json 排除了 markdown）。
 */
describe('release.md 的电池表与 RELEASE_BATTERY 对账', () => {
  const DOC_PATH = path.join(REPO_ROOT, 'apps/docs/src/zh-CN/content/monorepo/release.md')

  /** 取文档里「| id | 内容 |」那张表，返回 `{ id, desc, text }`（保持文档顺序） */
  function docTableRows(): { id: string; desc: string; text: string }[] {
    const lines = readFileSync(DOC_PATH, 'utf8').split('\n')
    const header = lines.findIndex((line) => /^\|\s*id\s*\|\s*内容\s*\|/.test(line))
    expect(header, `${DOC_PATH} 里找不到「| id | 内容 |」那张表（表头被改过？）`).toBeGreaterThan(
      -1,
    )

    const rows: { id: string; desc: string; text: string }[] = []
    for (const line of lines.slice(header + 2)) {
      if (!line.startsWith('|')) break
      const matched = /^\|\s*`([^`]+)`\s*\|(.*)\|\s*$/.exec(line)
      expect(matched, `表里有一行的第一格不是 \`id\`：${line.slice(0, 40)}…`).not.toBeNull()
      rows.push({ id: matched![1]!, desc: matched![2]!.trim(), text: line })
    }
    return rows
  }

  it('id 与顺序逐字等于 RELEASE_BATTERY（少一条 / 多一条 / 换位置都会红）', () => {
    expect(docTableRows().map((row) => row.id)).toEqual(releaseBatteryIds())
  })

  it('每一行都写了「这条在防什么」，且指向真实命令 / 文件（用反引号引出来）', () => {
    for (const row of docTableRows()) {
      // 刻意不设字符数阈值：那种魔法数字只会误报（第一版写 `> 30`，`test` 那行 29 就挂了）
      expect(row.desc.length, `${row.id} 那行的说明是空的`).toBeGreaterThan(0)
      expect(row.desc, `${row.id} 那行没有用反引号指出它跑的是什么`).toContain('`')
    }
  })

  it('暂缓的条目在文档里也带 ⏭️ 标记（免得读者以为它会跑）', () => {
    const skipped = new Set(releaseBatterySkips().map((item) => item.id))
    expect(skipped.size).toBeGreaterThan(0)
    for (const row of docTableRows()) {
      if (skipped.has(row.id))
        expect(row.text, `${row.id} 在电池里是暂缓的，文档那行必须带 ⏭️`).toContain('⏭️')
      else expect(row.text, `${row.id} 在电池里会跑，文档那行不该带 ⏭️`).not.toContain('⏭️')
    }
  })
})

/**
 * 推送提示的**防腐**：段数不许写死。
 *
 * 那句提示是打到用户屏幕上的（`git push` 之前那一步），而门禁表一直在加段 —— 「11 段并行」
 * 与当时的实际段数已经差了不止一倍，且没有任何门禁拦得住这种腐烂。判据式措辞（「段表在 …，
 * 并行执行、每段报耗时、跳过与通过分开报」）里没有数字，就没有东西会烂；真源永远是
 * `tooling/scripts/src/ci/prepush.ts` 的 `PREPUSH_GATES`。
 */
describe('推送提示 —— 段数写死会腐烂', () => {
  const SOURCE_PATH = path.resolve(import.meta.dirname, '../steps.ts')
  const source = readFileSync(SOURCE_PATH, 'utf8')

  it('提到 prepush 的行里没有写死的段数（段数以 prepush.ts 的表为准）', () => {
    const hintLines = source.split('\n').filter((line) => line.includes('prepush'))
    expect(hintLines.length, '负对照：一句都没提到 prepush 时，这条断言等于没写').toBeGreaterThan(0)
    for (const line of hintLines)
      expect(line, `这句里写死了段数：${line.trim()}`).not.toMatch(/\d+\s*段/)
  })

  it('推送提示里写明「跳过与通过分开报」（否则未验证会被读成通过）', () => {
    const start = source.indexOf('远端 pre-receive 之前')
    expect(start, '找不到推送提示的首句 —— 提示被重写时请同步这条用例').toBeGreaterThan(-1)
    const hint = source.slice(start, start + 700)
    expect(hint).toContain('跳过与通过分开报')
    expect(hint, '提示里又出现了写死的段数').not.toMatch(/\d+\s*段/)
  })
})

/**
 * 推送前门禁表（`src/ci/prepush.ts`）的机械审计。
 *
 * 集中到一张表之后，**新的失败模式是表里写错**（名字打错、`why` 敷衍、id 重名）—— 而这些
 * 一旦错就会**静默地少跑一道闸**，正是本仓最忌讳的形态。所以这里的用例重点不是「跑得对」，
 * 而是「表本身站得住」：每个 `argv` 的首词都得是一个**真实存在的可执行名字**
 * （保留的根脚本或命令表 id），或 pnpm 自己的子命令。
 */

import type { GateExecutor, PrepushGate } from '../prepush.ts'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { ChildRunError } from '../../lib/child-run.ts'
import { COMMANDS, KEPT_ROOT_SCRIPTS, resolveCommandArgv } from '../../lib/commands.ts'
import { SKIPPED_EXIT_CODE } from '../../lib/errors.ts'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import { workspacePackages } from '../../lib/workspace.ts'
import {
  createPnpmGateExecutor,
  formatLine,
  GATE_BUDGET_MS,
  gateBudgetMs,
  hasNativeCrashSignature,
  isNativeCrashFailure,
  nativeCrashNote,
  PREPUSH_BUDGET_ENV,
  PREPUSH_GATES,
  runGates,
  strictFailureMessage,
  summarizeRun,
  TURBO_LANE,
} from '../prepush.ts'

/**
 * 表里 argv 首词的合法集合 = **可执行的名字**：保留的根脚本、命令表 id、pnpm 子命令。
 * 根脚本瘦身后 `package.json` 里只剩保留的那几条，拿它当全集会把所有被移走的门禁判成「不存在」。
 */
const commandIds = new Set(COMMANDS.map((command) => command.id))
const legalNames = new Set<string>([...KEPT_ROOT_SCRIPTS, ...commandIds])

/** `argv[0]` 是 pnpm 自己的子命令（不是可执行名字）时，这几个是合法的例外 */
const PNPM_SUBCOMMANDS = new Set(['exec', 'change'])

describe('pREPUSH_GATES —— 表本身', () => {
  it('id 无重复且都非空', () => {
    const ids = PREPUSH_GATES.map((g) => g.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id, 'id 不能为空').not.toBe('')
  })

  it('每一段的 argv（含 followups）的首词都能落到**真实存在**的可执行名字 / pnpm 子命令上', () => {
    // 这条守卫就是「表里打错一个名字」的拦网：那种错会让整段门禁静默消失。
    // followups 也一并校验 —— 它们是同一段的后续命令，写错了同样是静默少跑一道闸。
    for (const gate of PREPUSH_GATES) {
      for (const [index, argv] of [gate.argv, ...(gate.followups ?? [])].entries()) {
        const where = index === 0 ? 'argv' : `followups[${index - 1}]`
        const head = argv[0]
        expect(head, `${gate.id}.${where}: 不能为空`).toBeTruthy()
        if (PNPM_SUBCOMMANDS.has(head!)) {
          expect(argv.length, `${gate.id}.${where}: pnpm 子命令不该只有一段`).toBeGreaterThan(1)
          continue
        }
        expect(
          legalNames.has(head!),
          `${gate.id}.${where}: 根脚本与命令表里都没有 \`${head}\``,
        ).toBe(true)
      }
    }
  })

  it('openapi 段同时查暂存区（F-53 边界①：已 add 的生成物不许让门禁绿）', () => {
    const openapi = PREPUSH_GATES.find((gate) => gate.id === 'openapi')
    expect(openapi, 'openapi 段不见了 —— 门禁被摘').toBeTruthy()

    const followups = openapi!.followups ?? []
    const staged = followups.find((argv) => argv.includes('--cached'))
    expect(
      staged,
      'openapi 段缺少 `git diff --cached` 这一步：git diff 只比工作区 vs 暂存区，已 add 的生成物会让门禁假绿',
    ).toBeTruthy()

    // 两个生成物都要盯：只查一个等于漏一个
    // 段② 的产物（schema.d.ts）2026-11 批次 4 · D9 起在 packages/generated/api-types 下
    for (const generated of [
      'apps/server/openapi.json',
      'packages/generated/api-types/src/schema.d.ts',
    ]) {
      expect(staged!.includes(generated), `${generated} 不在暂存区比对里`).toBe(true)
    }
  })

  it('circular 段在表里，且链路真的带 --circular（摘掉旗标 = 门禁变成只数文件）', () => {
    const gate = PREPUSH_GATES.find((g) => g.id === 'circular')
    expect(gate, 'circular 段不见了 —— 环会重新变回「没有任何闸看得见」的失效面').toBeTruthy()
    expect(
      gate!.argv[0],
      'circular 段必须写命令表里的那个名字（这样 CI 与发版电池才引用得到同一项）',
    ).toBe('madge:check')

    // 命令表 → apps/server 的同名脚本 → madge 的旗标，链条上任一环写错都让这一段变成空转：
    // 少了 --circular 它只输出文件清单（永远 0 环）；少了 --extensions 它默认只认 .js
    // （本仓 1050 个文件里 .ts 占绝大多数 ⇒ 静默 0 环）。
    const resolved = resolveCommandArgv(['madge:check']).join(' ')
    expect(resolved, '命令表的 madge:check 没指向 apps/server').toContain('apps/server')

    const serverManifest = JSON.parse(
      readFileSync(path.join(REPO_ROOT, 'apps/server/package.json'), 'utf8'),
    ) as { scripts?: Record<string, string> }
    const madgeCmd = serverManifest.scripts?.madge ?? ''
    expect(madgeCmd, 'apps/server 的 madge 脚本没有 --circular').toContain('--circular')
    expect(
      madgeCmd,
      'apps/server 的 madge 脚本没有 --extensions（默认只认 .js ⇒ 静默 0 环）',
    ).toMatch(/--extensions[= ]/)
  })

  it('负对照：真造一个环 madge 必须非零退出；正对照：无环必须零退出', () => {
    // 这条是「环 = 失败」的**实测版**，不是对配置的二次解读：拿 madge 自己跑一个两文件的环。
    // 正对照同时在，防止「永远失败」也能让上一条绿。
    const madgeCli = path.join(REPO_ROOT, 'apps/server/node_modules/madge/bin/cli.js')
    expect(existsSync(madgeCli), `找不到 madge 的入口：${madgeCli}（先 pnpm install）`).toBe(true)

    const run = (files: Record<string, string>): { status: number | null; out: string } => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'walnut-madge-'))
      try {
        for (const [name, body] of Object.entries(files)) writeFileSync(path.join(dir, name), body)
        const r = spawnSync(process.execPath, [madgeCli, '--circular', '--extensions', 'ts', dir], {
          encoding: 'utf8',
        })
        return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
      } finally {
        // 自建的临时目录（os.tmpdir 下，不是仓库内容）
        rmSync(dir, { recursive: true, force: true })
      }
    }

    const cyclic = run({
      'a.ts': "import { b } from './b'\nexport const a = (): unknown => b\n",
      'b.ts': "import { a } from './a'\nexport const b = (): unknown => a\n",
    })
    expect(cyclic.status, `环没被 madge 判红（exit ${cyclic.status}）：\n${cyclic.out}`).not.toBe(0)
    expect(cyclic.out).toMatch(/circular/i)

    const acyclic = run({
      'a.ts': "import { b } from './b'\nexport const a = (): unknown => b\n",
      'b.ts': 'export const b = (): unknown => null\n',
    })
    expect(acyclic.status, `无环却判红了（exit ${acyclic.status}）：\n${acyclic.out}`).toBe(0)
    // 真起两次 madge：默认 5s 在「树很大 / turbo 同时跑别的包」时会假红（2026-11-03 实测 6.5s 超时）。
    // 这是集成型用例，超时是环境变量而不是断言信号。
  }, 30_000)

  it('每一段都写清了「凭什么」（理由不许敷衍）', () => {
    for (const gate of PREPUSH_GATES) {
      expect(gate.why.length, `${gate.id} 的理由太短`).toBeGreaterThan(25)
      expect(gate.label.length, `${gate.id} 的标签太短`).toBeGreaterThan(0)
    }
  })

  it('顺序与 id 稳定 —— 整表列出，不是抽样', () => {
    // 表里的顺序是「读起来该怎么理解」，不是依赖关系（并行跑）。改动它应该是**有意的**。
    expect(PREPUSH_GATES.map((g) => g.id)).toEqual([
      'boundaries',
      'circular',
      'cycles',
      'lint',
      'lint-root',
      'lint:oxlint',
      'format',
      'types',
      'types-root',
      'test',
      'syncpack',
      'workflows',
      'workflows-shell',
      'dynamic-imports',
      'docs-refs',
      'adr',
      'doc-ts',
      'doc-budget',
      'emoji',
      'seed',
      'openapi',
      'contract-lint',
      'contract-diff',
      'contract-routes',
      'contract-coverage',
      'contract-permissions',
      'contract-i18n',
      'dts',
      'turbo-cache',
      'ui-layers',
      'lockfile',
      'dedupe',
      'audit',
      'nginx-headers',
      'post-verify',
      'exports',
      'secrets',
      'pre-hooks',
      'versioning',
    ])
  })

  it('段数不是 0（空表 = 推送前什么都不跑，且不会有任何提示）', () => {
    expect(PREPUSH_GATES.length).toBeGreaterThan(5)
  })

  it('经 turbo 扇出的段都在同一条重道里（漏一段 = 几路扇出又挤回同一台机器，见 PrepushGate.lane）', () => {
    // 判据是「有 workspace 包声明了这个脚本」，不是名单：新加一段 `exec turbo run <包级任务>`
    // 而忘了填 lane，这里就红。只有根任务的不算扇出（`turbo run lint:root` 只跑 `//#lint:root`，一路、秒级）
    const packageScripts = new Set(
      workspacePackages().flatMap((pkg) => Object.keys(pkg.manifest.scripts ?? {})),
    )
    const fansOut = (gate: PrepushGate): boolean => {
      const task = gate.argv[3]
      return (
        gate.argv.slice(0, 3).join(' ') === 'exec turbo run' &&
        task !== undefined &&
        !task.startsWith('//#') &&
        packageScripts.has(task)
      )
    }
    const heavy = PREPUSH_GATES.filter(fansOut)
    // 判据本身失效（比如表里的 argv 不再这么写）时也要红，否则这条守卫会静默变成空转
    expect(heavy.map((gate) => gate.id)).toEqual(expect.arrayContaining(['lint', 'types', 'test']))
    for (const gate of heavy)
      expect(gate.lane, `${gate.id} 经 turbo 扇出，却不在重道 ${TURBO_LANE} 里`).toBe(TURBO_LANE)
  })
})

describe('formatLine —— 结果行（三态）', () => {
  const gate = { id: 'x', label: '某段门禁', argv: ['x'], why: 'y'.repeat(30) }

  it('通过打 ✓、失败打 ✗，并带上秒数', () => {
    expect(formatLine({ gate, status: 'ok', ms: 1234, output: '' })).toBe('  ✓    1.2s  某段门禁')
    expect(formatLine({ gate, status: 'failed', ms: 12_340, output: '' })).toBe(
      '  ✗   12.3s  某段门禁',
    )
  })

  // 这一条是这次的**回归锚**：以前「跳过」与「通过」打的是同一个对勾（子进程 exit 0 + 只在失败时
  // 回放输出），于是推送者以为验过了。跳过必须有自己的标记，且必须在行尾写明「未验证」。
  it('跳过打 `-`，且行尾注明 [SKIP 未验证]（与通过、失败都不同形）', () => {
    const line = formatLine({ gate, status: 'skipped', ms: 1234, output: '' })
    expect(line).toBe('  -    1.2s  某段门禁  [SKIP 未验证]')
    expect(line).not.toContain('✓')
    expect(line).not.toContain('✗')
  })

  it('秒数右对齐（否则这一列参差不齐，正是要修的可读性问题）', () => {
    const short = formatLine({ gate, status: 'ok', ms: 900, output: '' })
    const long = formatLine({ gate, status: 'ok', ms: 12_300, output: '' })
    expect(short.indexOf('某段门禁')).toBe(long.indexOf('某段门禁'))
  })

  it('崩溃后重试过的行在行尾标注（先崩后过不能与一次就过同形）', () => {
    expect(formatLine({ gate, status: 'ok', ms: 1234, output: '', retried: true })).toBe(
      '  ✓    1.2s  某段门禁  [崩溃后重试]',
    )
    // 没有重试过的行一个字符都不变（既有读法不受影响）
    expect(formatLine({ gate, status: 'ok', ms: 1234, output: '' })).toBe('  ✓    1.2s  某段门禁')
  })
})

/**
 * 三态的执行器分支。
 *
 * 为什么必须注入执行器：跳过只有在**子进程真的报退出码 3** 时才会出现，而现场卸载 actionlint
 * 不现实。注入之后这条分支才有真用例 —— 否则它只是一段谁也没跑过的代码。
 */
describe('runGates —— 三态（跳过既不算通过、也不算失败）', () => {
  const mkGate = (id: string) => ({ id, label: `段 ${id}`, argv: ['x'], why: 'y'.repeat(30) })

  it('正常返回 ⇒ ok', async () => {
    const results = await runGates(
      [mkGate('a'), mkGate('b')],
      () => {},
      2,
      async () => {},
    )
    expect(results.map((r) => r.status)).toEqual(['ok', 'ok'])
  })

  it('抛 ChildRunError(…, 3) ⇒ skipped（「环境缺失、未验证」的唯一入口）', async () => {
    const results = await runGates(
      [mkGate('a')],
      () => {},
      1,
      async (gate) => {
        throw new ChildRunError(`${gate.id} 未验证`, SKIPPED_EXIT_CODE)
      },
    )
    expect(results.map((r) => r.status)).toEqual(['skipped'])
  })

  it('抛别的非零退出码 ⇒ failed（1 违规 / 2 前置未满足都算失败，只有 3 是跳过）', async () => {
    const results = await runGates(
      [mkGate('a'), mkGate('b'), mkGate('c')],
      () => {},
      3,
      async (gate) => {
        throw new ChildRunError(`${gate.id} 挂了`, gate.id === 'c' ? 2 : 1)
      },
    )
    expect(results.map((r) => r.status)).toEqual(['failed', 'failed', 'failed'])
  })

  it('混合时逐段分类，且结果顺序仍是表里的顺序（并行不影响断言）', async () => {
    const exitOf: Record<string, number> = { a: 0, b: SKIPPED_EXIT_CODE, c: 1 }
    const results = await runGates(
      [mkGate('a'), mkGate('b'), mkGate('c')],
      () => {},
      3,
      async (gate) => {
        const code = exitOf[gate.id]!
        if (code !== 0) throw new ChildRunError(`${gate.id} 退出码 ${code}`, code)
      },
    )
    expect(results.map((r) => `${r.gate.id}:${r.status}`)).toEqual([
      'a:ok',
      'b:skipped',
      'c:failed',
    ])
  })
})

/**
 * 原生崩溃重试（判据与上游证据见 prepush.ts 的 isNativeCrashFailure 注释）。
 *
 * 用它钉住的四条边：① Windows 上崩溃 → 重试一次 → 绿；② 普通失败不重试；③ 只重试一次；
 * ④ Linux 上同一份输出不重试（CI 口径不变）。超时 / 非 turbo 重道两条边界也在下面。
 */
describe('runGates —— 原生崩溃自动重试一次（Windows 专属，普通失败不重试）', () => {
  /** `lane` 用 `null` 表达「不占道」（不能用 `undefined`：那会触发默认参数） */
  const mkGate = (id: string, lane: string | null = TURBO_LANE): PrepushGate => ({
    id,
    label: `段 ${id}`,
    argv: ['x'],
    why: 'y'.repeat(30),
    ...(lane === null ? {} : { lane }),
  })

  /** turbo 转述崩溃的真实形态（样本取自 2026-11-24 的门禁失败回放） */
  const CRASH_LINE =
    '@walnut/admin#lint:  ERROR  command (apps/admin) pnpm.cmd run lint exited (-1073741819)'

  it('输出里的崩溃转述（exit 1）⇒ 重试一次；第二次通过 ⇒ ok 且 retried（先崩后过）', async () => {
    let attempts = 0
    const [result] = await runGates(
      [mkGate('lint')],
      () => {},
      1,
      async (_gate, write) => {
        attempts += 1
        if (attempts === 1) {
          write(CRASH_LINE)
          throw new ChildRunError('lint 失败：退出码 1', 1)
        }
      },
      { platform: 'win32' },
    )
    expect(attempts).toBe(2)
    expect(result!.status).toBe('ok')
    expect(result!.retried).toBe(true)
    // 第一次的崩溃原文与重试分界线都留在输出里（失败回放时是唯一线索）
    expect(result!.output).toContain('exited (-1073741819)')
    expect(result!.output).toContain('自动重试一次')
  })

  it('直接以崩溃码退出（不经 turbo 转述，exit 3221225477）⇒ 同样重试', async () => {
    let attempts = 0
    const [result] = await runGates(
      [mkGate('lint')],
      () => {},
      1,
      async () => {
        attempts += 1
        if (attempts === 1) throw new ChildRunError('子进程直接崩溃', 3221225477)
      },
      { platform: 'win32' },
    )
    expect(attempts).toBe(2)
    expect(result!.status).toBe('ok')
    expect(result!.retried).toBe(true)
  })

  it('普通失败（exit 1、输出里没有崩溃特征）⇒ 一次都不重试', async () => {
    let attempts = 0
    const [result] = await runGates(
      [mkGate('lint')],
      () => {},
      1,
      async (_gate, write) => {
        attempts += 1
        write('  28:3  error  Prefer using a top-level type-only import')
        throw new ChildRunError('lint 失败：退出码 1', 1)
      },
      { platform: 'win32' },
    )
    expect(attempts).toBe(1)
    expect(result!.status).toBe('failed')
    expect(result!.retried).toBeUndefined()
  })

  it('普通失败里带崩溃码字面量 + 失败摘要 ⇒ 不重试（本仓用例就会打印这种断言）', async () => {
    let attempts = 0
    const [result] = await runGates(
      [mkGate('test')],
      () => {},
      1,
      async (_gate, write) => {
        attempts += 1
        write(
          [
            "expect(stderr).toContain('exit code 3221225477')",
            ' ❯ src/foo.test.ts:12:3',
            '  10| const output = run()',
            '  11| // 崩溃码是本仓用例的断言字面量',
            '  12| expect(output).toContain(crash)',
            ' ✕ foo.test.ts (1 test | 1 failed)',
            ' Test Files  1 failed (1)',
          ].join('\n'),
        )
        throw new ChildRunError('test 失败：退出码 1', 1)
      },
      { platform: 'win32' },
    )
    expect(attempts).toBe(1)
    expect(result!.status).toBe('failed')
    expect(result!.retried).toBeUndefined()
  })

  it('重试后仍崩溃 ⇒ failed，且只重试一次（不无限重试）', async () => {
    let attempts = 0
    const [result] = await runGates(
      [mkGate('lint')],
      () => {},
      1,
      async (_gate, write) => {
        attempts += 1
        write(CRASH_LINE)
        throw new ChildRunError('lint 失败：退出码 1', 1)
      },
      { platform: 'win32' },
    )
    expect(attempts).toBe(2)
    expect(result!.status).toBe('failed')
    expect(result!.retried).toBe(true)
  })

  it('在 Linux 上同一份崩溃输出不重试（CI 行为一行都不变）', async () => {
    let attempts = 0
    const [result] = await runGates(
      [mkGate('lint')],
      () => {},
      1,
      async (_gate, write) => {
        attempts += 1
        write(CRASH_LINE)
        throw new ChildRunError('lint 失败：退出码 1', 1)
      },
      { platform: 'linux' },
    )
    expect(attempts).toBe(1)
    expect(result!.status).toBe('failed')
    expect(result!.retried).toBeUndefined()
  })

  it('非 turbo 重道的段不重试（范围就是实测出崩溃的扇出面）', async () => {
    let attempts = 0
    await runGates(
      [mkGate('lint:adr', null)],
      () => {},
      1,
      async (_gate, write) => {
        attempts += 1
        write(CRASH_LINE)
        throw new ChildRunError('adr 失败', 1)
      },
      { platform: 'win32' },
    )
    expect(attempts).toBe(1)
  })

  it('超时（exit 2）即使输出里带崩溃转述也不重试（重试一次 = 预算翻倍）', async () => {
    let attempts = 0
    await runGates(
      [mkGate('lint')],
      () => {},
      1,
      async (_gate, write) => {
        attempts += 1
        write(CRASH_LINE)
        throw new ChildRunError('超时（>900s）', 2)
      },
      { platform: 'win32' },
    )
    expect(attempts).toBe(1)
  })
})

/**
 * 判据本身（纯函数）：识别崩溃特征，不被普通失败 / 超时 / 跳过 / 裸数字带跑。
 *
 * 「认得出」与「不误认」缺一条都会让重试变成有害机制：认不出 = 机制永远不生效；
 * 误认 = 把一条真的门禁失败重跑一遍，还可能在修不好的机器上把每段都拖成两倍。
 */
describe('isNativeCrashFailure —— 崩溃特征的三条边（平台 / 退出码 / 上下文）', () => {
  const crashOutput = '@walnut/admin#lint: ERROR command ... exited (-1073741819)'
  const plain = '  28:3  error  Prefer using a top-level type-only import'

  it('win32 + turbo 转述 + exit 1 ⇒ true', () => {
    expect(isNativeCrashFailure(new ChildRunError('失败', 1), crashOutput, 'win32')).toBe(true)
  })

  it('win32 + 直接崩溃码（无符号与有符号两种写法）⇒ true', () => {
    for (const code of [3221225477, -1073741819]) {
      expect(isNativeCrashFailure(new ChildRunError('崩溃', code), '', 'win32')).toBe(true)
    }
  })

  it('win32 + 十六进制写法（exit code 0xC0000005）⇒ true；裸数字 ⇒ false', () => {
    expect(
      isNativeCrashFailure(new ChildRunError('失败', 1), 'exit code 0xC0000005', 'win32'),
    ).toBe(true)
    expect(
      isNativeCrashFailure(new ChildRunError('失败', 1), '耗时 3221225477 纳秒', 'win32'),
    ).toBe(false)
  })

  it('冒号形态（Exit code: 3221225477 / exit code: 0xC0000005）同样认得', () => {
    for (const output of ['Exit code: 3221225477', 'exit code: 0xC0000005']) {
      expect(isNativeCrashFailure(new ChildRunError('失败', 1), output, 'win32'), output).toBe(true)
      expect(nativeCrashNote(output, false, 'win32'), output).not.toBeNull()
    }
  })

  it('崩溃转述在输出尾部（最后 5 行）且有失败摘要 ⇒ true', () => {
    const output = [
      ' Tasks:    1 failed, 1 total',
      ' Failed:    @walnut/admin#lint',
      '@walnut/admin#lint:  ERROR  command ... exited (-1073741819)',
    ].join('\n')
    expect(hasNativeCrashSignature(output)).toBe(true)
  })

  it('普通失败：崩溃码字面量在前、失败摘要在后 ⇒ false（不重试也不出提示）', () => {
    const output = [
      "expect(stderr).toContain('exit code 3221225477')",
      ' ❯ src/foo.test.ts:12:3',
      '  10| const output = run()',
      '  11| // 崩溃码是本仓用例的断言字面量',
      '  12| expect(output).toContain(crash)',
      ' ✕ foo.test.ts (1 test | 1 failed)',
      ' Test Files  1 failed (1)',
    ].join('\n')
    expect(hasNativeCrashSignature(output)).toBe(false)
    expect(isNativeCrashFailure(new ChildRunError('失败', 1), output, 'win32')).toBe(false)
    expect(nativeCrashNote(output, false, 'win32')).toBeNull()
  })

  it('exit 2（超时 / 没跑起来 / 被信号结束）与 exit 3（未验证）都不是崩溃', () => {
    expect(isNativeCrashFailure(new ChildRunError('超时', 2), crashOutput, 'win32')).toBe(false)
    expect(isNativeCrashFailure(new ChildRunError('跳过', 3), crashOutput, 'win32')).toBe(false)
  })

  it('非 ChildRunError（执行器自身的编程错误）不算崩溃', () => {
    expect(isNativeCrashFailure(new TypeError('boom'), crashOutput, 'win32')).toBe(false)
  })

  it('非 win32 平台一律 false（同一份输出在 Linux 上不重试）', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      expect(isNativeCrashFailure(new ChildRunError('失败', 1), crashOutput, platform)).toBe(false)
      expect(isNativeCrashFailure(new ChildRunError('崩溃', 3221225477), '', platform)).toBe(false)
    }
  })

  it('普通失败输出 ⇒ false（不许把真违规说成「重跑就好」）', () => {
    expect(isNativeCrashFailure(new ChildRunError('失败', 1), plain, 'win32')).toBe(false)
  })
})

/**
 * 重道互斥（`PrepushGate.lane`）。
 *
 * 现场是「三段 turbo 门禁同时跑把机器抢满 ⇒ vitest 工作进程 60s 内启动不完 ⇒ `test` 段假红」。
 * 那个现场在单测里造不出来（也不该造）。能钉住的是**调度规则本身**：同道的段不同时在跑、
 * 不占道的段不被捎带着串行、道一定会腾出来、被挡住的段最终一定有人跑。
 *
 * 用可以手动放行的假执行器，不靠计时：「谁已经开始、谁还没开始」在读 `started` 的那一刻是确定的。
 */
describe('runGates —— 重道互斥', () => {
  function manual() {
    const started: string[] = []
    const held = new Map<string, { resolve: () => void; reject: (error: Error) => void }>()
    const execute: GateExecutor = async (gate) => {
      started.push(gate.id)
      await new Promise<void>((resolve, reject) => held.set(gate.id, { resolve, reject }))
    }
    /** 放行某一段；带 error = 让它以失败告终 */
    const end = (id: string, error?: Error): void => {
      const release = held.get(id)
      if (error === undefined) release?.resolve()
      else release?.reject(error)
    }
    /** 让已经排队的微任务跑完（放行之后，「下一段开始」发生在几步微任务里） */
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
    return { execute, started, end, settle }
  }

  const mkGate = (id: string, lane?: string): PrepushGate =>
    lane === undefined
      ? { id, label: `段 ${id}`, argv: ['x'], why: 'y'.repeat(30) }
      : { id, label: `段 ${id}`, argv: ['x'], why: 'y'.repeat(30), lane }

  it('同一条重道的两段不同时跑；不占道的段照常与它们并行', async () => {
    const m = manual()
    const run = runGates([mkGate('a', 'x'), mkGate('b'), mkGate('c', 'x')], () => {}, 3, m.execute)

    // 三个 worker 同时领：a 与 b 立刻开始，c 被 a 占着的道挡住
    expect(m.started).toEqual(['a', 'b'])

    // 先结束的是不占道的 b：等着的 worker 被叫醒，但道还占着 ⇒ 白醒一次，继续等（c 仍然没开始）
    m.end('b')
    await m.settle()
    expect(m.started).toEqual(['a', 'b'])

    m.end('a')
    await m.settle()
    expect(m.started).toEqual(['a', 'b', 'c'])

    m.end('c')
    const results = await run
    expect(results.map((r) => `${r.gate.id}:${r.status}`)).toEqual(['a:ok', 'b:ok', 'c:ok'])
  })

  it('被挡住的段最终一定有人跑（提前收工 = 那一段永远不跑、结果表里还缺一行）', async () => {
    // 只开两路：worker 1 跑 a，worker 2 领不到 c 只能等 —— 全部结果都必须在
    const m = manual()
    const run = runGates([mkGate('a', 'x'), mkGate('c', 'x')], () => {}, 2, m.execute)
    expect(m.started).toEqual(['a'])

    m.end('a')
    await m.settle()
    expect(m.started).toEqual(['a', 'c'])

    m.end('c')
    expect((await run).map((r) => r.gate.id)).toEqual(['a', 'c'])
  })

  it('重道里的段以失败 / 跳过告终也腾道（漏腾一次 = 同道的后一段永远不跑 = 静默少跑一道闸）', async () => {
    const m = manual()
    const run = runGates([mkGate('a', 'x'), mkGate('b', 'x')], () => {}, 2, m.execute)
    expect(m.started).toEqual(['a'])

    m.end('a', new ChildRunError('a 未验证', SKIPPED_EXIT_CODE))
    await m.settle()
    expect(m.started, 'a 以跳过告终之后，b 必须开始').toEqual(['a', 'b'])

    m.end('b', new ChildRunError('b 违规', 1))
    const results = await run
    expect(results.map((r) => `${r.gate.id}:${r.status}`)).toEqual(['a:skipped', 'b:failed'])
  })

  it('不同重道互不阻挡（道是「谁和谁抢」的最小范围，不是一把全局大锁）', async () => {
    const m = manual()
    const run = runGates(
      [mkGate('a', 'x'), mkGate('b', 'y'), mkGate('c', 'x')],
      () => {},
      3,
      m.execute,
    )
    expect(m.started).toEqual(['a', 'b'])

    m.end('a')
    await m.settle()
    expect(m.started).toEqual(['a', 'b', 'c'])

    m.end('b')
    m.end('c')
    expect((await run).every((r) => r.status === 'ok')).toBe(true)
  })
})

/**
 * 并行编排的两条**接线**判据 —— 它们都只存在于真执行路径上，纯函数测不到：
 * ① 一段超时只收**它自己**的进程树（兄弟段继续跑完并各自给出真实结论）；
 * ② 段表里的 `budgetMs` 真的变成该段的执行预算。
 *
 * 为什么不用假执行器：① 的现场在 `lib/child-run.ts` 的超时分支（它一度调用**无参**
 * `killActiveChild()` = 杀全部），② 的现场在 `createPnpmGateExecutor` 传不传
 * `budgetDefaultMs`。注入一个假执行器就把这两处全绕开了 —— 测到的只是「runGates 会不会调我」。
 * 所以这里注入 `bin: process.execPath`，把门禁段换成毫秒级的 `node -e` 命令：生产路径
 * （cwd / 预算 / 超时杀树 / 三态归类）一行不改，`turbo run lint` 一次都不跑。
 *
 * 负对照（各做过一次，见批次记录）：把 `killChildTree(child)` 改回 `killActiveChild()` ⇒
 * 「兄弟段被连带杀掉：…」红；把 `budgetDefaultMs: gateBudgetMs(gate)` 改回 `GATE_BUDGET_MS` ⇒
 * 预算那条用例红（那一段会跑满 6s 并通过）。
 */
describe('runGates + createPnpmGateExecutor —— 兄弟段互不牵连（真接线）', () => {
  /** 把多行脚本拼成一条 `node -e` 的 argv（读起来是脚本，不是一坨转义） */
  const script = (lines: string[]): string[] => ['-e', lines.join('\n')]

  /** 门禁段的 argv 会被**原样**交给注入的 bin ⇒ 一段 `node -e` 就是一段假门禁 */
  const fakeGate = {
    /** 跑满 `ms` 之后把 `marker` 写出来再退出 —— 文件存在 = 它真的自己跑完了（被杀不会有） */
    work: (ms: number, marker?: string): string[] => [
      '-e',
      marker === undefined
        ? `setTimeout(() => {}, ${ms})`
        : `setTimeout(() => { process.getBuiltinModule('node:fs').writeFileSync(${JSON.stringify(marker)}, 'done') }, ${ms})`,
    ],
    /**
     * 等 `until` 出现之后再卡住不退出：模拟「这一段卡住了」。
     *
     * 为什么握手而不是直接卡住：兄弟段「在超时之后还活着」这件事必须由**构造**保证，不能靠
     * 「400ms 预算 vs 3s 工作」的余量去赌 —— win32 上 `taskkill` 走同步 `execFileSync`，
     * 实测能阻塞事件循环 1s+；一次 1500ms 预算的用例在 `pnpm prepush` 四路并发下外壳墙钟被推到
     * 4.3s，正是余量型判据抖动的来源。封顶 15s：真回归时别留一条分钟级的孤儿进程。
     */
    hangAfter: (until: string): string[] =>
      script([
        `const fs = process.getBuiltinModule('node:fs')`,
        `const stop = Date.now() + 15_000`,
        `const poll = setInterval(() => {`,
        `  if (!fs.existsSync(${JSON.stringify(until)})) {`,
        `    if (Date.now() > stop) { clearInterval(poll); process.exit(0) }`,
        `    return`,
        `  }`,
        `  clearInterval(poll)`,
        `  setInterval(() => {}, 1_000)`,
        `}, 25)`,
      ]),
    /**
     * 一上来就写 `started`（证明它真的起来了），然后一直等到 `trigger` 出现才写 `marker` 退出。
     *
     * `started` + `trigger` 两个握手文件把「它活到了兄弟段超时之后」变成**布尔事实**：
     * 测试在卡住那段报出来的那一刻读它们，读到的分别是「还没起来」还是「已经跑完」——
     * 两者都不是时钟读数，所以四路并发下不会漂。
     */
    markStartedThenWait: (started: string, trigger: string, marker: string): string[] =>
      script([
        `const fs = process.getBuiltinModule('node:fs')`,
        `fs.writeFileSync(${JSON.stringify(started)}, 'up')`,
        `const stop = Date.now() + 15_000`,
        `const poll = setInterval(() => {`,
        `  if (fs.existsSync(${JSON.stringify(trigger)})) {`,
        `    fs.writeFileSync(${JSON.stringify(marker)}, 'done')`,
        `    clearInterval(poll)`,
        `    process.exit(0)`,
        `  }`,
        `  if (Date.now() > stop) { clearInterval(poll); process.exit(0) }`,
        `}, 25)`,
      ]),
  }

  const mkGate = (id: string, argv: string[], budgetMs?: number) => ({
    id,
    label: `段 ${id}`,
    argv,
    why: 'y'.repeat(30),
    ...(budgetMs === undefined ? {} : { budgetMs }),
  })

  /**
   * 跑一段用例前先把 `PREPUSH_BUDGET_MS` 摘掉：它的优先级**高于**段表 budgetMs（整台机器一起
   * 放宽的入口），留着会让「这一段自己的预算」这类断言随机器环境漂移。退出时原样放回。
   */
  async function withoutBudgetEnv<T>(run: () => Promise<T>): Promise<T> {
    const saved = process.env[PREPUSH_BUDGET_ENV]
    delete process.env[PREPUSH_BUDGET_ENV]
    try {
      return await run()
    } finally {
      if (saved !== undefined) process.env[PREPUSH_BUDGET_ENV] = saved
    }
  }

  it('一段超时只收它自己的树：兄弟段继续跑完，并给出自己的真实结论', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'walnut-prepush-sibling-'))
    try {
      const started = path.join(dir, 'survivor.started')
      const trigger = path.join(dir, 'stuck-done.trigger')
      const marker = path.join(dir, 'survivor.txt')
      // 两段并发（concurrency = 2），但**先后关系由握手确定，不由余量猜**：
      // · 兄弟段一上来写 `started`，然后一直等到 `trigger` 才收工 ⇒ 它必然活过了卡住那段的超时；
      // · 卡住那段先等到 `started`（兄弟段真的起来了）才卡住 ⇒ 「全杀」落地时它跑不掉。
      // 旧写法靠「400ms 预算 vs 3s 工作」的 7 倍余量去赌 win32 `taskkill` 的同步阻塞有多久
      // （实测能阻塞事件循环 1s+），余量一旦被负载吃掉，判据就从「兄弟段没被杀」退化成
      // 「谁先跑完」—— 那正是要在本用例里去掉的东西。
      let startedAtStuckFailure: boolean | undefined
      let finishedAtStuckFailure: boolean | undefined
      const results = await withoutBudgetEnv(() =>
        runGates(
          [
            mkGate('stuck', fakeGate.hangAfter(started), 3_000),
            mkGate('survivor', fakeGate.markStartedThenWait(started, trigger, marker)),
          ],
          (done) => {
            if (done.gate.id !== 'stuck') return
            // 前提读数（布尔，不是时钟）：这一刻兄弟段起来了没有、收工了没有
            startedAtStuckFailure = existsSync(started)
            finishedAtStuckFailure = existsSync(marker)
            writeFileSync(trigger, 'go')
          },
          2,
          createPnpmGateExecutor({ bin: process.execPath }),
        ),
      )
      const [stuck, survivor] = results

      // ⓪ 前提：卡住那段超时的那一刻，兄弟段**已经起来了**（否则「全杀」根本碰不到它 ——
      // 那是本用例的假绿）而且**还没收工**（它的后半辈子都落在超时之后）。
      expect(
        startedAtStuckFailure,
        '兄弟段在卡住那段超时之前还没起来 ⇒ 本用例没覆盖到「超时之后」那段寿命',
      ).toBe(true)
      expect(finishedAtStuckFailure, '兄弟段在卡住那段超时之前就收工了 ⇒ 同上').toBe(false)

      // ① 卡住那段：它自己的失败，理由是**它自己**超时（不是「被信号结束」）
      expect(stuck!.status).toBe('failed')
      expect(stuck!.output).toContain('超时')

      // ② 兄弟段：跑完、绿，而且真的干完了活（marker 是它自己写的）
      expect(survivor!.status, `兄弟段被连带杀掉了：\n${survivor!.output}`).toBe('ok')
      expect(existsSync(marker), '兄弟段没跑完（marker 没写出来）—— 它的子进程被提前收掉了').toBe(
        true,
      )
    } finally {
      // 自建的临时目录（os.tmpdir 下，不是仓库内容）
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it('段表里的 budgetMs 真的收窄该段的预算（改回全局一刀切 ⇒ 这一段会跑满 20s 并通过）', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'walnut-prepush-budget-'))
    try {
      const marker = path.join(dir, 'finished-20s.txt')
      const [result] = await withoutBudgetEnv(() =>
        runGates(
          // 这条假命令要跑满 20s 才写 marker 再退出：**20s 是它自己的耗时**，也就是下面的语义分界
          [mkGate('tight', fakeGate.work(20_000, marker), 1_500)],
          () => {},
          1,
          createPnpmGateExecutor({ bin: process.execPath }),
        ),
      )

      expect(result!.status).toBe('failed')
      // 超时文案念的是**这一段**的预算（>2s = 1500ms 取整），不是全表的 600s
      expect(result!.output).toContain('超时（>2s）')

      // 结构判据（与机器快慢无关）：这条命令只有**跑满 20s** 才会写 marker。
      // marker 不在 ⇒ 它从来没跑完，是被 1.5s 预算截断的；一刀切 600s 时它会写完 marker 再 exit 0。
      expect(existsSync(marker), '20s 的命令居然跑完了 —— 预算没生效（它本该在 1.5s 被截断）').toBe(
        false,
      )

      // 分界用**那条命令自己的 20s**（语义边界），不是外壳墙钟里随手挑的一个数：
      // · 预算生效 ⇒ 约 1.5s 就被收掉，剩下的只有 spawn + win32 `taskkill`（同步 /T）的开销；
      // · 预算没生效 ⇒ 光是它自己的活就要 20s，它不可能在 20s 之前结束。
      // 读的是 `GateResult.ms`（prepush 自己记、结果行里打给用户的那个数），不是测试外壳的
      // `Date.now()` 差 —— 外壳的调度与回收延迟不进这个数。
      // 负载余量：这条线原来是 6s（余量 4.5s，自以为够）。2026-11-23 在 prepush 冷跑（lint 与
      // 类型检查并行抢 CPU）时实测 spawn + taskkill 花了 4.8s，当场假红 —— 于是把命令自己的耗时
      // 拉到 20s：余量 18.5s，而预算生效时的测试耗时一点没变（仍是约 1.5s 加回收开销）。
      expect(result!.ms).toBeLessThan(20_000)
    } finally {
      // 自建的临时目录（os.tmpdir 下，不是仓库内容）
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it('环境变量 PREPUSH_BUDGET_MS 仍然覆盖全表：优先级高于段表 budgetMs（一处放宽/收紧的入口不许失效）', async () => {
    const saved = process.env[PREPUSH_BUDGET_ENV]
    process.env[PREPUSH_BUDGET_ENV] = '400'
    const dir = mkdtempSync(path.join(os.tmpdir(), 'walnut-prepush-env-budget-'))
    try {
      const marker = path.join(dir, 'finished-6s.txt')
      const [result] = await runGates(
        // 段表说 60s（宽松），环境变量说 400ms ⇒ 必须按环境变量收。
        // 假命令要跑满 6s 才算完，于是三种结局可分辨：按 60s 走 ⇒ ok + marker 写出来；
        // 按 400ms 走 ⇒ failed + 没有 marker + 归因文案念的号是 0s。
        [mkGate('env-wins', fakeGate.work(6_000, marker), 60_000)],
        () => {},
        1,
        createPnpmGateExecutor({ bin: process.execPath }),
      )

      // ① 三态本身就是胜负：按段表的 60s 走，这条 6s 的命令会**跑完并通过**（status ok）
      expect(result!.status).toBe('failed')
      // ② 归因文案念的是**生效的那个号**：400ms 取整 = 0s（按段表的 60s 走会念 >60s）
      expect(result!.output).toContain('超时（>0s）')
      // ③ 与机器快慢无关的那条：6s 的命令没跑完 ⇒ 它确实被提前截断了
      expect(existsSync(marker)).toBe(false)
      // ④ 记录值（`GateResult.ms`）对**它自己的 6s**：没生效时它不可能在 6s 之前结束；
      //    生效时 ≈ 0.4s + spawn/taskkill 开销（2026-11 实测那笔开销 ≈2.8s，仍远低于 6s）
      expect(result!.ms).toBeLessThan(6_000)
    } finally {
      // 自建的临时目录（os.tmpdir 下，不是仓库内容）
      rmSync(dir, { recursive: true, force: true })
      if (saved === undefined) delete process.env[PREPUSH_BUDGET_ENV]
      else process.env[PREPUSH_BUDGET_ENV] = saved
    }
  }, 30_000)

  /**
   * 崩溃重试的真接线：假执行器测的是调度策略，这条测的是**生产路径**（runArgs 捕获输出 →
   * ChildRunError → 重试）真的把第一次的 crash 转述交给了判据。子进程按 turbo 的形态打印
   * 转述并以 1 退出（不做真实原生崩溃：那不可控，也不是本用例要证明的东西）。
   */
  it('真子进程：第一次打印崩溃转述并 exit 1，第二次通过 ⇒ 自动重试且段变绿', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'walnut-prepush-crash-retry-'))
    try {
      const counter = path.join(dir, 'attempts.txt')
      const argv = script([
        `const fs = process.getBuiltinModule('node:fs')`,
        `const counter = ${JSON.stringify(counter)}`,
        `let attempts = 0`,
        `try { attempts = Number(fs.readFileSync(counter, 'utf8')) } catch {}`,
        `fs.writeFileSync(counter, String(attempts + 1))`,
        `if (attempts === 0) {`,
        `  fs.writeSync(1, '@walnut/admin#lint:  ERROR  command pnpm.cmd run lint exited (-1073741819)\\n')`,
        `  process.exit(1)`,
        `}`,
      ])
      const gate = {
        id: 'lint',
        label: '段 lint',
        argv,
        why: 'y'.repeat(30),
        lane: TURBO_LANE,
      }
      const [result] = await withoutBudgetEnv(() =>
        runGates([gate], () => {}, 1, createPnpmGateExecutor({ bin: process.execPath }), {
          platform: 'win32',
        }),
      )

      // 结构判据（与机器快慢无关）：计数器由子进程自己写，2 = 真的跑了两次
      expect(readFileSync(counter, 'utf8')).toBe('2')
      expect(result!.status).toBe('ok')
      expect(result!.retried).toBe(true)
      expect(result!.output).toContain('自动重试一次')
    } finally {
      // 自建的临时目录（os.tmpdir 下，不是仓库内容）
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)
})

describe('strictFailureMessage —— PREPUSH_STRICT 的口径', () => {
  it('默认（非严格）时，有跳过也不判红', () => {
    expect(strictFailureMessage(false, ['workflows'])).toBeNull()
  })

  it('严格模式下，没有跳过就不判红', () => {
    expect(strictFailureMessage(true, [])).toBeNull()
  })

  it('严格模式 + 有跳过 ⇒ 给出判红理由，且理由里点名了那几段', () => {
    const message = strictFailureMessage(true, ['workflows', 'workflows-shell'])
    expect(message).not.toBeNull()
    expect(message).toContain('PREPUSH_STRICT=1')
    expect(message).toContain('workflows, workflows-shell')
    expect(message).toContain('未验证')
  })
})

/**
 * 汇总口径：「跳过」必须在**成功汇总里也可见**。
 *
 * 这是本轮修复的验收判据本身 —— 以前成功时只有一句「N 段全部通过」，跳过段连名字都不出现。
 */
describe('summarizeRun —— 成功汇总里也要看得见「跳过」', () => {
  const gate = (id: string) => ({ id, label: `段 ${id}`, argv: ['x'], why: 'y'.repeat(30) })
  const result = (id: string, status: 'ok' | 'failed' | 'skipped') => ({
    gate: gate(id),
    status,
    ms: 1000,
    output: '',
  })
  /** 「崩溃后重试过」的结果（`retried` 只影响可读性，不参与三态） */
  const retried = (id: string, status: 'ok' | 'failed' = 'ok') => ({
    ...result(id, status),
    retried: true,
  })

  it('全都真跑通过：不出现「跳过」字样（没有跳过时那句是噪音）', () => {
    const summary = summarizeRun([result('a', 'ok'), result('b', 'ok')], '3.0', false)
    expect(summary.okLine).toBe('2 段：2 段真跑通过（总 3.0s）')
    expect(summary.okLine).not.toContain('跳过')
    expect(summary.skippedLine).toBeNull()
    expect(summary.strictMessage).toBeNull()
  })

  it('有跳过（其余全过）：汇总里报出跳过段数，且跳过段名单独一行', () => {
    const summary = summarizeRun([result('a', 'ok'), result('workflows', 'skipped')], '1.5', false)
    expect(summary.okLine).toBe('2 段：1 段真跑通过 / 1 段跳过（未验证）（总 1.5s）')
    expect(summary.okLine).not.toContain('全部通过')
    expect(summary.skippedLine).toContain('workflows')
    expect(summary.skippedLine).toContain('跳过不等于通过')
    // 默认（非严格）不判红：没装工具的机器不该被门禁挡住推送
    expect(summary.strictMessage).toBeNull()
  })

  it('严格模式 + 有跳过 ⇒ 同一份结果就要给出判红理由（口径唯一点）', () => {
    const summary = summarizeRun([result('a', 'ok'), result('workflows', 'skipped')], '1.5', true)
    expect(summary.strictMessage).toContain('PREPUSH_STRICT=1')
  })

  it('有失败时：failed 只含失败段，真跑通过数不把跳过算进去', () => {
    const summary = summarizeRun(
      [result('a', 'ok'), result('b', 'failed'), result('workflows', 'skipped')],
      '2.0',
      false,
    )
    expect(summary.failed.map((r) => r.gate.id)).toEqual(['b'])
    expect(summary.skipped.map((r) => r.gate.id)).toEqual(['workflows'])
    expect(summary.okLine).toBe('3 段：1 段真跑通过 / 1 段跳过（未验证）（总 2.0s）')
  })

  it('「崩溃后重试通过」的段在成功汇总里单列（不判红，但机器不稳必须看得见）', () => {
    const summary = summarizeRun([result('a', 'ok'), retried('lint')], '10.0', false)
    expect(summary.failed).toHaveLength(0)
    expect(summary.retriedPassedLine).toContain('lint')
    expect(summary.retriedPassedLine).toContain('先崩后过')
    // 三态报数照旧：先崩后过仍然计入「真跑通过」，不另起一档
    expect(summary.okLine).toBe('2 段：2 段真跑通过（总 10.0s）')
  })

  it('一次就过 / 崩溃后仍失败 ⇒ 没有「重试通过」名单（不制造噪音）', () => {
    expect(summarizeRun([result('a', 'ok')], '1.0', false).retriedPassedLine).toBeNull()
    expect(summarizeRun([retried('lint', 'failed')], '1.0', false).retriedPassedLine).toBeNull()
  })
})

/**
 * 单段预算：冷缓存实测之后调过的那一笔。
 *
 * 为什么值得钉：预算是**把在跑的段判死**的唯一入口。300s 在冷缓存 + 四路并发下会把
 * `lint` 段判超时（实测），而误判一次的代价是整轮假红、人开始绕过门禁 —— 那种失效不会报错。
 * 断言写成**判据**（相对实测值留 ≥2 倍余量）而不是写死 600000：以后往上调不会假红，
 * 往回调到 300s 会当场红。
 */
describe('单段预算 —— 冷缓存下不许把还在跑的段判死', () => {
  /** 冷缓存 + `PREPUSH_CONCURRENCY=4` 下实测越过的那条线（见 prepush.ts 的 GATE_BUDGET_MS 注释） */
  const COLD_CACHE_MEASURED_MS = 300_000

  it('默认预算至少是冷缓存实测值的 2 倍', () => {
    expect(GATE_BUDGET_MS).toBeGreaterThanOrEqual(COLD_CACHE_MEASURED_MS * 2)
  })

  it('覆盖入口是 PREPUSH_BUDGET_MS（超时提示行会把这个名字念给用户，改名等于让人无从调）', () => {
    expect(PREPUSH_BUDGET_ENV).toBe('PREPUSH_BUDGET_MS')
  })

  it('gateBudgetMs：段表 budgetMs 优先，缺省回落到 GATE_BUDGET_MS（方向写反 = 全表静默退回一刀切）', () => {
    const base = { id: 'x', label: 'x', argv: ['x'], why: 'y'.repeat(30) }
    expect(gateBudgetMs({ ...base, budgetMs: 1234 })).toBe(1234)
    expect(gateBudgetMs(base)).toBe(GATE_BUDGET_MS)
  })

  it('只有冷跑最慢的 lint / test 段有自己的预算，且 ≥ 2× 各自实测下界', () => {
    // 下界来自 batch-14 的 r3-review 逐段计时（冷缓存 + 四路并发抢 CPU），两段都是**被截断**的
    // 下界（理由见 prepush.ts 的 SLOW_GATE_BUDGET_MS 注释）。判据写成「≥ 2× 下界」而不是写死
    // 900000：往上调不会假红，往下调回接近实测值会当场红。
    const measuredFloor: Record<string, number> = { lint: 309_500, test: 241_500 }
    for (const [id, floor] of Object.entries(measuredFloor)) {
      const gate = PREPUSH_GATES.find((g) => g.id === id)
      expect(gate, `${id} 段不见了 —— 门禁被摘`).toBeTruthy()
      expect(
        gate!.budgetMs,
        `${id} 段没有自己的预算 ⇒ 冷跑会被全局 ${GATE_BUDGET_MS / 1000}s 判死（实测下界 ${floor / 1000}s）`,
      ).toBeTypeOf('number')
      expect(gateBudgetMs(gate!), `${id} 段的预算不到实测下界的 2 倍`).toBeGreaterThanOrEqual(
        floor * 2,
      )
    }
    // 其余段**不许**顺手放大：按段给预算的用途是「把慢段放开」，不是「全表偷偷放宽」
    for (const gate of PREPUSH_GATES) {
      if (gate.id === 'lint' || gate.id === 'test') continue
      expect(
        gate.budgetMs,
        `${gate.id} 段不该有自己的预算（它没有越过全局值的实测证据）`,
      ).toBeUndefined()
    }
  })
})

/**
 * 原生崩溃的提示（`nativeCrashNote`）。
 *
 * 判据有两条，缺一条这条提示就是有害的：**认得出**真实工具转述退出码的写法（认不出 = 提示永远不出现，
 * 等于没写）；**不误认**裸数字与普通的非零退出（误认 = 把一条真的门禁失败说成「重跑就好」）。
 * 正反两面的样本都取自真实输出（2026-11-24 的 turbo / pnpm 日志）。
 */
describe('nativeCrashNote —— 认得出原生崩溃，也不把它误判到别的失败上', () => {
  it('turbo 与 pnpm 转述的访问冲突退出码 ⇒ 给出提示，且说明「不是查出了问题」与下一步', () => {
    const turbo =
      '@walnut/admin#lint:  ERROR  command (D:\\walnut-admin\\walnut-admin\\apps\\admin) C:\\nvm4w\\nodejs\\pnpm.cmd run lint exited (-1073741819)'
    const pnpmSigned = '[ELIFECYCLE] Command failed with exit code -1073741819.'
    const pnpmUnsigned = 'npm ERR! Exit code 3221225477'
    for (const sample of [turbo, pnpmSigned, pnpmUnsigned]) {
      const note = nativeCrashNote(`…噪音…\n${sample}\n…噪音…`, false, 'win32')
      expect(note, `没认出：${sample}`).not.toBeNull()
      expect(note).toContain('0xC0000005')
      expect(note).toContain('不是这条命令查出了问题')
      expect(note).toContain('重跑')
    }
  })

  it('非 win32 平台 ⇒ null（与 isNativeCrashFailure 同口径，Linux / macOS 不看这段签名）', () => {
    for (const platform of ['linux', 'darwin', 'freebsd'] as const) {
      expect(nativeCrashNote('exit code 0xC0000005', false, platform), platform).toBeNull()
    }
  })

  it('普通失败 ⇒ null（不许把真违规说成「重跑就好」）', () => {
    for (const sample of [
      '',
      '@walnut/admin#lint:   28:3  error  Prefer using a top-level type-only import',
      '@walnut/admin#lint: [ELIFECYCLE] Command failed with exit code 1.',
      '@walnut/admin#lint:  ERROR  command exited (1)',
      '[ELIFECYCLE] Command failed with exit code 134.', // V8 的 OOM 是 abort，有报错原文，不走这条提示
    ]) {
      expect(
        nativeCrashNote(sample, false, 'win32'),
        `误认了：${JSON.stringify(sample)}`,
      ).toBeNull()
    }
  })

  it('裸数字不算（日志里碰巧出现这个数不该触发提示，只认带上下文的写法）', () => {
    for (const sample of [
      '耗时 3221225477 纳秒',
      'hash: -1073741819',
      'exit code 32212254771', // 前缀相同、但不是这个退出码
    ]) {
      expect(nativeCrashNote(sample, false, 'win32'), `误认了：${sample}`).toBeNull()
    }
  })

  it('已自动重试过（retried=true）⇒ 不再说「重跑一次通常就过」，指向抓转储', () => {
    const note = nativeCrashNote('@walnut/admin#lint: exited (-1073741819)', true, 'win32')
    expect(note).not.toBeNull()
    expect(note).toContain('自动重试一次')
    expect(note).toContain('最终仍未通过')
    expect(note).not.toContain('重跑一次通常就过')
  })
})

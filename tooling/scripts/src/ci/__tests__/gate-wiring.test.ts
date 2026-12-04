/**
 * 「门禁接线」的反向断言 —— 补的是本仓唯一 0 覆盖率的接线面。
 *
 * **为什么需要它**：本仓有三张互不知情的清单 —— prepush 门禁表（`src/ci/prepush.ts`）、
 * 发版电池（`@walnut/release` 的 `RELEASE_BATTERY`）、CI 的 workflow 步骤。它们是同一批命令的
 * 三种排列，却**没有任何东西保证三者一致**：
 *
 *   · 删掉/改名一个可执行的名字 ⇒ workflow 里那句 `pnpm xxx` 会当场失败（还算响亮），
 *     但**发版电池里那句**要等到打 tag 前才炸；
 *   · 新增一段门禁却忘了接进 CI ⇒ **只有本地守**，而没有任何提示。
 *
 * 这类「静默少跑一项」正是本仓反复强调的失败形态（见 `prepush.ts` 顶部与
 * `AGENTS.md` 关键纪律 2）。参考仓把同类断言做成了双向核对；本文件是它的最小等价物。
 *
 * **枢纽是「可执行的名字」，不是「根脚本」**（根脚本瘦身后只剩保留的那几条）：
 * 一个名字合法 = 它是保留的根脚本、命令表 id、或 pnpm 子命令。workflow 里的入口形态
 * `pnpm walnut <id>` 按命令表 id 校验；别的形态按根脚本 / pnpm 子命令校验。
 *
 * **判据刻意宽松**（宁可漏报不可误报）：
 *   · 只断言「引用的名字**存在**」与「门禁至少出现在 CI 或电池之一」，
 *     **不比对顺序、不比对参数** —— CI 用的是 `pnpm exec turbo run lint --affected`
 *     这类带旗标的形态，逐字钉会频繁误红；
 *   · 发版电池与 prepush 表按**文本**读取（而非 import）：两者分属不同包，
 *     而本测试要守的正是「这两个文件里的字面量必须自洽」，读文本反而更贴近被守的对象。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { COMMANDS, KEPT_ROOT_SCRIPTS, resolveCommandArgv } from '../../lib/commands.ts'
import { PREPUSH_GATES } from '../prepush.ts'

/**
 * 测试自己解析仓库根（vitest 下 `import.meta.dirname` 不可靠，不依赖被测模块的常量）。
 *
 * 锚点判据是「`pnpm-workspace.yaml` + `.git`」而不是目录名：linked worktree 的目录名
 * 是任意的（`wt-gates-fix` / `wt-release-notes`），按 `walnut-admin/walnut-admin` 判会
 * 在 worktree 里直接抛「找不到仓库根」，整个文件一条用例都跑不了。
 */
function findRoot(start: string): string {
  let dir = path.resolve(start)
  for (;;) {
    if (existsSync(path.join(dir, 'pnpm-workspace.yaml')) && existsSync(path.join(dir, '.git')))
      return dir
    const up = path.dirname(dir)
    if (up === dir) throw new Error(`从 ${start} 向上找不到仓库根`)
    dir = up
  }
}
const ROOT = findRoot(process.cwd())
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8')

const rootScripts = new Set(
  Object.keys((JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts),
)

/** 命令表 id（入口形态里 `pnpm walnut <id>` 的 id 就在这一集里） */
const commandIds = new Set(COMMANDS.map((command) => command.id))

/** 合法的**可执行名字**：保留的根脚本、命令表 id、pnpm 子命令（后者单独判定） */
const legalNames = new Set<string>([...rootScripts, ...commandIds])

/** pnpm 自己的子命令（它们不是可执行名字，见 `prepush.test.ts` 的同一份白名单口径） */
const PNPM_SUBCOMMANDS = new Set([
  'exec',
  'install',
  'deploy',
  'change',
  'version',
  'run',
  'dlx',
  'add',
  'remove',
  'publish',
  'why',
  'outdated',
  'audit',
  'licenses',
  'list',
  'update',
  'patch',
  'rebuild',
  'store',
  'config',
  'root',
  'bin',
  'init',
  'prune',
  'import',
  'link',
  'pack',
  'recursive',
  'filter',
  'ci',
  'clean',
])

const WORKFLOW_DIR = '.github/workflows'
const workflows = readdirSync(path.join(ROOT, WORKFLOW_DIR)).filter((f) => f.endsWith('.yml'))

/** workflow 里所有 `run:` 的正文，带 `文件:行号` 便于报错定位 */
function runCommands(): { file: string; line: number; cmd: string }[] {
  const out: { file: string; line: number; cmd: string }[] = []
  for (const f of workflows) {
    read(path.join(WORKFLOW_DIR, f))
      .split('\n')
      .forEach((l, i) => {
        // 手写而不是正则：`^\s*(?:-\s*)?run:\s*(.*)$` 会被
        // `regexp/no-super-linear-backtracking` 判为可多项式回溯（本仓已有先例）
        const trimmed = l.trimStart()
        const body = trimmed.startsWith('- ') ? trimmed.slice(2).trimStart() : trimmed
        if (!body.startsWith('run:')) return
        const cmd = body.slice('run:'.length).trim()
        if (cmd !== '') out.push({ file: f, line: i + 1, cmd })
      })
  }
  return out
}

/**
 * 从一条 shell 命令里挑出「引用了某个可执行名字」的地方。
 *
 * 两种形态分开记：
 * - `entry`：`pnpm walnut <id>` —— 捕获到的首词是入口脚本名，要接着校验它后面的那个 token 是命令表 id；
 * - `script`：`pnpm <name>` —— 校验 name 是合法名字或 pnpm 子命令。
 */
interface PnpmRef {
  kind: 'entry' | 'script'
  /** entry 形态下是命令表 id；script 形态下是 `pnpm` 后面的那个名字 */
  name: string
  /** 入口形态但后面没跟 id（`pnpm walnut` 光杆）—— 单独判红 */
  missingId?: boolean
}

function pnpmRefs(cmd: string): PnpmRef[] {
  const found: PnpmRef[] = []
  for (const m of cmd.matchAll(/\bpnpm(?:\.cmd)?\s+(?:-[\w-]+\s+)*([\w:.-]+)/g)) {
    const name = m[1]
    if (name === undefined || name.startsWith('-')) continue
    if (name === 'walnut') {
      const rest = cmd.slice((m.index ?? 0) + m[0].length)
      const id = /^\s+([\w:.-]+)/.exec(rest)?.[1]
      found.push(
        id === undefined ? { kind: 'entry', name, missingId: true } : { kind: 'entry', name: id },
      )
      continue
    }
    if (PNPM_SUBCOMMANDS.has(name)) continue
    found.push({ kind: 'script', name })
  }
  return found
}

/** 发版电池里的 argv 首项（`RELEASE_BATTERY` 是 release 包内的常量，按文本读） */
function batteryArgvHeads(): string[] {
  const src = read(path.join('tooling/release/src/release/steps.ts'))
  return [...src.matchAll(/argv: \[([^\]]+)\]/g)].map(
    (m) => (m[1] ?? '').replace(/['\s]/g, '').split(',')[0] ?? '',
  )
}

const ciText = workflows.map((f) => read(path.join(WORKFLOW_DIR, f))).join('\n')
const batteryText = read(path.join('tooling/release/src/release/steps.ts'))

describe('workflow 的 run: 不得引用不存在的可执行名字', () => {
  it('`pnpm <name>` 落到根脚本 / 命令表 id，`pnpm walnut <id>` 的 id 落在命令表里', () => {
    const bad: string[] = []
    for (const { file, line, cmd } of runCommands()) {
      for (const ref of pnpmRefs(cmd)) {
        if (ref.missingId) {
          bad.push(`${file}:${line} 的 \`pnpm walnut\` 后面没跟命令表 id`)
          continue
        }
        const ok = ref.kind === 'entry' ? commandIds.has(ref.name) : legalNames.has(ref.name)
        if (!ok)
          bad.push(
            `${file}:${line} 引用了不存在的${ref.kind === 'entry' ? '命令表 id' : '根脚本 / 命令表 id'} \`${ref.name}\``,
          )
      }
    }
    expect(bad).toEqual([])
  })

  it('确实扫到了东西（空扫描面 = 断言失效，不是「全都对」）', () => {
    const refs = runCommands().flatMap((c) => pnpmRefs(c.cmd))
    // 这条防的是「正则写错 ⇒ 一个都没匹配到 ⇒ 上一条永远绿」
    expect(refs.length).toBeGreaterThan(8)
    expect(refs.filter((ref) => ref.kind === 'entry').length).toBeGreaterThan(5)
    expect(workflows.length).toBeGreaterThanOrEqual(4)
  })

  it('负对照：拼错的名字不会被判成合法', () => {
    const refs = pnpmRefs('run: pnpm definite:nope && pnpm walnut definite-nope')
    expect(refs.map((ref) => ref.kind)).toEqual(['script', 'entry'])
    expect(refs.every((ref) => !legalNames.has(ref.name))).toBe(true)
    expect(pnpmRefs('run: pnpm walnut')[0]?.missingId).toBe(true)
  })
})

/**
 * 触发面豁免表：**每条都必须写清理由**，且由下面的用例拦「清单腐化」
 * （键必须是真实门禁 id、理由不许敷衍）。没有豁免 = 断言更严。
 */
const CI_EXEMPT: Record<string, string> = {
  // actionlint 在 CI 侧由**专门的 workflow**直接下载并执行二进制（`workflow-lint.yml`），
  // 不经过 `pnpm walnut lint:workflows` 这个包装 —— 覆盖是有的，只是入口形态不同。
  workflows: 'CI 侧由 workflow-lint.yml 直接跑 actionlint 二进制，不经过 pnpm 包装脚本',
  // OpenAPI 的**段①（导出 openapi.json）**要引导 AppModule 反射装饰器元数据并连 PG/Redis，
  // 而这里判的是「CI 有没有引用 `openapi:check`」—— CI 的 openapi job 只在有 `ENV_KEYS`
  // 时跑全量；无 secret 的分支跑的是**段②**（`openapi:check:schema`，只读 openapi.json、
  // 不引导 AppModule），那是另一条命令，所以这条豁免仍然成立：
  // 全量段的触发面由本地 prepush 与发版电池（steps.ts 的 openapi 段）承担，两边都要连库、都能连。
  openapi:
    '全量段要 PG/Redis（CI 只在有 ENV_KEYS 时跑）；无 secret 分支跑段② openapi:check:schema，不引用 openapi:check',
}

const BATTERY_EXEMPT: Record<string, string> = {
  // 发版电池在 `tooling/release/src/release/steps.ts`（@walnut/release 维护，不在本仓门禁脚本的
  // 改动面内）。cycles 的触发面仍有两处：prepush 每次推送前跑，release.yml 的 verify job 在打
  // tag 后、镜像构建前再跑一次（比本地电池更不依赖人）。
  cycles:
    '发版电池由 @walnut/release 维护；cycles 在 prepush 与 release.yml 的 verify job 都有触发面',
  // contract:diff 依赖外部 oasdiff 二进制（或 docker daemon），发版机不保证可用；而 CI 的
  // openapi job 每次装 oasdiff 后跑同一条命令 —— 权威触发面在 CI（那里必跑、缺失即红）。
  // 本地 prepush 仍按可用性跑（无工具时退 3 显示「跳过未验证」）。
  'contract-diff':
    'CI 的 openapi job 装 oasdiff 后跑同一条命令（权威触发面）；发版机不保证有 oasdiff / docker',
}

/** 某段门禁在 CI 文本里有没有触发面：`pnpm <name>`、`pnpm run <name>` 或 `pnpm walnut <name>` */
function coveredInCi(name: string): boolean {
  return (
    ciText.includes(`pnpm ${name}`) ||
    ciText.includes(`pnpm run ${name}`) ||
    ciText.includes(`pnpm walnut ${name}`)
  )
}

describe('每一段 prepush 门禁都必须有 CI 与发版电池的触发面', () => {
  it('没有「只有本地守」的门禁（CI 侧）', () => {
    const missing: string[] = []
    for (const g of PREPUSH_GATES) {
      // argv 形如 ['exec','turbo','run','lint:root']、['lint:adr'] 或保留的根脚本名
      const script = g.argv[0] === 'exec' ? g.argv[3] : g.argv[0]
      if (script === undefined || g.id in CI_EXEMPT) continue
      if (!coveredInCi(script))
        missing.push(`${g.id}（可执行名字 \`${script}\`）不在任何 workflow 里 —— 它现在只有本地守`)
    }
    expect(missing).toEqual([])
  })

  it('负对照：一个不存在的名字不会被判成「CI 里有覆盖」', () => {
    expect(coveredInCi('definitely-not-a-gate')).toBe(false)
  })

  it('发版电池是 prepush 的超集（发版面比 CI 面更宽是本仓刻意的口径）', () => {
    const missing: string[] = []
    for (const g of PREPUSH_GATES) {
      const script = g.argv[0] === 'exec' ? g.argv[3] : g.argv[0]
      if (script === undefined || g.id in BATTERY_EXEMPT) continue
      if (!batteryText.includes(`'${script}'`))
        missing.push(`${g.id}（可执行名字 \`${script}\`）不在发版电池里`)
    }
    expect(missing).toEqual([])
  })

  it('豁免清单没有腐化：键必须是真实门禁 id，理由不许敷衍', () => {
    const ids = new Set(PREPUSH_GATES.map((g) => g.id))
    for (const [k, why] of Object.entries({ ...CI_EXEMPT, ...BATTERY_EXEMPT })) {
      expect(ids.has(k), `豁免表里的 \`${k}\` 不是真实门禁 id（门禁已删或改名？）`).toBe(true)
      expect(why.length, `豁免 \`${k}\` 的理由太短，等于没写`).toBeGreaterThan(15)
    }
  })

  it('段数与名字解析正常（防止解析退化后永远绿）', () => {
    expect(PREPUSH_GATES.length).toBeGreaterThan(8)
    for (const g of PREPUSH_GATES) {
      const script = g.argv[0] === 'exec' ? g.argv[3] : g.argv[0]
      expect(script, `${g.id} 的 argv 解析不出可执行名字：${g.argv.join(' ')}`).toBeTruthy()
    }
  })
})

describe('发版电池的引用也必须是真名字', () => {
  it('每条 argv 的首项能落到保留的根脚本 / 命令表 id / pnpm 子命令', () => {
    const bad = batteryArgvHeads().filter((h) => !legalNames.has(h) && !PNPM_SUBCOMMANDS.has(h))
    expect(bad).toEqual([])
  })

  it('电池不是空的、且解析确实生效', () => {
    expect(batteryArgvHeads().length).toBeGreaterThan(10)
  })

  it('`hooks:check` 在电池里（它只能在「不经钩子」的入口生效，见 steps.ts 顶部注释）', () => {
    expect(batteryArgvHeads()).toContain('hooks:check')
  })
})

/**
 * `walnut-*` bin 的引用面。
 *
 * **为什么这是一条测试而不是一段 prepush 门禁**（2026-09-23 分析后下调的定位）：
 * 这个二段跳的失效模式**不是静默的** —— 引用的名字指向不存在的 bin 时，`pnpm <name>` 会当场
 * `command not found` 非 0 退出；而「表里的名字能不能落地」由 `prepush.test.ts` 已经在守。
 * 真正剩下的只有「孤儿 bin（声明了没有任何地方用）」这一项，为它新开一段门禁（外加四处接线）
 * 不划算。放在测试里则**零接线成本**就拿到了 CI 与发版电池两个触发面（两者都跑 `pnpm test`）。
 *
 * 引用面是两处：根 `package.json` 的脚本值 + **命令表的 argv**。根脚本瘦身之后，
 * 绝大多数 bin 只剩后者 —— 只扫根脚本会把它们全判成孤儿。
 */
describe('bin ↔ 引用面的二段跳', () => {
  const BIN_PACKAGES = ['tooling/scripts', 'tooling/release']

  const declaredBins = new Map<string, { dir: string; target: string }>()
  for (const dir of BIN_PACKAGES) {
    const pkg = JSON.parse(read(path.join(dir, 'package.json'))) as { bin?: Record<string, string> }
    for (const [name, target] of Object.entries(pkg.bin ?? {}))
      declaredBins.set(name, { dir, target: target.replace(/^\.\//, '') })
  }

  /** 引用面里的 `walnut-*`：根脚本值 + 命令表 argv 元素 */
  const referenced = new Set<string>()
  for (const cmd of Object.values(
    JSON.parse(read('package.json')).scripts as Record<string, string>,
  )) {
    for (const m of cmd.matchAll(/\b(walnut-[\w-]+)/g)) referenced.add(m[1]!)
  }
  for (const command of COMMANDS) {
    if (!('argv' in command)) continue
    for (const token of command.argv) {
      if (token.startsWith('walnut-')) referenced.add(token)
    }
  }

  it('每个声明的 bin，其目标文件真实存在', () => {
    const missing = [...declaredBins]
      .filter(([, v]) => !existsSync(path.join(ROOT, v.dir, v.target)))
      .map(([n, v]) => `${n} → ${v.dir}/${v.target} 不存在`)
    expect(missing).toEqual([])
  })

  it('引用面里的每个 bin 都已声明（否则是拼错的 bin 名）', () => {
    const dangling = [...referenced].filter((r) => !declaredBins.has(r))
    expect(dangling).toEqual([])
  })

  it('没有孤儿 bin（声明了但根脚本与命令表都没引用 = 死代码）', () => {
    const orphans = [...declaredBins.keys()].filter((b) => !referenced.has(b))
    expect(orphans).toEqual([])
  })

  it('解析确实生效（两个集合都非空，防止正则写错后永远绿）', () => {
    expect(declaredBins.size).toBeGreaterThan(5)
    expect(referenced.size).toBeGreaterThan(5)
  })

  it('`walnut-run` 不是 bin（入口由 node 直接启动，见 ADR 0029）', () => {
    expect(declaredBins.has('walnut-run')).toBe(false)
  })
})

/**
 * 可执行名字的**形态**（待办 P1-18，来自交叉对比的 C3）。
 *
 * 参考仓用「白名单 + 形态正则 + 理由」三件套管它的脚本面；本仓**只搬前两段**：
 * ① 名字形态；② 值里不许出现 shell 连接子。它那三条 forbidden 与本仓语境无关，不搬。
 *
 * **为什么值里不许有连接子值得单列一条**：`package-scripts.md` 写着「根 scripts 保持
 * 一句话委托」「不写 mega-scripts」，但那是**散文约定、零判据** —— 而本仓恰好有过一次
 * 「11 段门禁写成一条 300+ 字符 `a && b && …`」的历史（第 16 批拆掉的），
 * 那正是这条要防的形态。判据是机械的：出现 `&&` / `||` / `;` / `|` 就红。
 *
 * 覆盖面是**保留的根脚本 + 命令表 id**（根脚本瘦身后，命令表才是仓库级命令的主面）。
 * 这里**不查**「每个值必须指向 bin / turbo / eslint」那种白名单 —— 命令表合法地直接调
 * `eslint` / `tsc` / `syncpack` / `docker` / `cross-env` 等一大票工具，白名单会变成一份
 * **要不停维护的名单**。只对 `lint*` 收了紧：那一段是本仓的门禁面，形态必须收敛。
 */
describe('可执行名字的形态（P1-18）', () => {
  const scripts = JSON.parse(read('package.json')).scripts as Record<string, string>

  /** 小写 kebab，`:` 分段，无空段（`build:stage` / `lint:root:fix` / `check:deps:update` 都合法） */
  const NAME_SHAPE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?::[a-z][a-z0-9]*(?:-[a-z0-9]+)*)*$/

  /** shell 里能把两条命令接起来的字符 —— 出现即说明它不再是「一句话委托」 */
  const CONNECTORS = [
    { token: '&&', why: '条件串联' },
    { token: '||', why: '条件串联' },
    { token: ';', why: '顺序串联' },
    { token: '|', why: '管道' },
  ]

  /**
   * `lint*` 门禁的合法形态：`exec walnut-*`、`exec eslint` / `exec oxlint` / `exec turbo`、
   * 或直接 eslint / oxlint / turbo。
   *
   * `oxlint` 是 2026-11 批次 5（P3）起的第二个 lint 引擎（双轨期）。这条断言拦的是
   * 「门禁面自由发挥」（比如拿 `exec tsc` 冒充 `lint:xxx`），不是拦新引擎 —— 判据仍然是
   * 「有没有 linter 语义」，所以把 oxlint 与 eslint 并列放行，而不是给它开一条豁免。
   */
  function lintShapeOk(argv: readonly string[]): boolean {
    if (argv[0] === 'exec')
      return (
        argv[1]?.startsWith('walnut-') === true ||
        argv[1] === 'eslint' ||
        argv[1] === 'oxlint' ||
        argv[1] === 'turbo'
      )
    // `lint` / `lint:fix` 自己就是保留的根脚本：它们由根脚本执行，不走命令表展开
    return (
      argv[0] === 'eslint' ||
      argv[0] === 'oxlint' ||
      argv[0] === 'turbo' ||
      KEPT_ROOT_SCRIPTS.has(argv[0] ?? '')
    )
  }

  it('名字形态：小写 kebab + `:` 分段（保留的根脚本与命令表 id 都查）', () => {
    const bad = [...new Set([...rootScripts, ...commandIds])].filter((n) => !NAME_SHAPE.test(n))
    expect(bad, `这些名字不符合形态：${bad.join(', ')}`).toEqual([])
  })

  it('根脚本的值里不许出现 shell 连接子（`&&` / `||` / `;` / `|`）—— 这就是「一句话委托」的机械版本', () => {
    const bad: string[] = []
    for (const [name, cmd] of Object.entries(scripts)) {
      for (const { token, why } of CONNECTORS) {
        if (cmd.includes(token)) bad.push(`\`${name}\` 的值里有 ${token}（${why}）：${cmd}`)
      }
    }
    expect(bad).toEqual([])
  })

  it('命令表的 argv 元素里也不许出现连接子（runArgs 是 shell: false，连接子会被原样交给工具）', () => {
    const bad: string[] = []
    for (const command of COMMANDS) {
      if (!('argv' in command)) continue
      for (const token of command.argv) {
        for (const { token: connector, why } of CONNECTORS) {
          if (token.includes(connector))
            bad.push(`${command.id}: \`${token}\` 含 ${connector}（${why}）`)
        }
      }
    }
    expect(bad).toEqual([])
  })

  it('`lint*` 命令必须落到 eslint / oxlint / turbo / `walnut-*` bin 四种形态之一（门禁面不许自由发挥）', () => {
    const bad: string[] = []
    for (const id of commandIds) {
      if (!id.startsWith('lint')) continue
      const resolved = resolveCommandArgv([id])
      if (!lintShapeOk(resolved))
        bad.push(
          `\`${id}\` 解析为 \`${resolved.join(' ')}\` —— 既不是 exec walnut-* / eslint / oxlint / turbo`,
        )
    }
    expect(bad).toEqual([])
  })

  it('形态断言确实覆盖到了东西（防止读错后变成空转）', () => {
    // 命令表是仓库级命令的主面：它的下限由 `commands.test.ts` 与这里各守一次
    expect(COMMANDS.length).toBeGreaterThan(30)
    // 根脚本只剩保留的那几条 —— 下限要跟着结构走，别写「恰好 N 条」（那是会腐烂的计数）
    expect(Object.keys(scripts).length).toBeGreaterThan(5)
    expect([...commandIds].filter((n) => n.startsWith('lint')).length).toBeGreaterThan(5)
  })

  it('负对照：形态正则、连接子与 lint 形态判定本身是有效的', () => {
    // 正则不靠"当前恰好没有坏名字"来成立 —— 拿几个**故意坏**的名字验一遍
    for (const bad of ['Lint', 'lint::root', 'lint:Root', '-lint', 'lint:', 'lint_thing'])
      expect(NAME_SHAPE.test(bad), `\`${bad}\` 不该通过形态检查`).toBe(false)
    for (const good of [
      'lint',
      'lint:root',
      'lint:root:fix',
      'check:deps:update',
      'inspect:node-modules',
    ])
      expect(NAME_SHAPE.test(good), `\`${good}\` 应该通过形态检查`).toBe(true)
    // 连接子判定：拿本仓历史上那个真实的坏形态验
    expect('a && b'.includes('&&')).toBe(true)
    // lint 形态：坏例子必须判红，好例子必须放行
    expect(lintShapeOk(['exec', 'tsc', '-p', 'tsconfig.json'])).toBe(false)
    expect(lintShapeOk(['exec', 'walnut-check-adr'])).toBe(true)
    expect(lintShapeOk(['exec', 'eslint', '*.ts'])).toBe(true)
    expect(lintShapeOk(['exec', 'oxlint', '--quiet'])).toBe(true)
    expect(lintShapeOk(['exec', 'turbo', 'run', 'lint'])).toBe(true)
  })
})

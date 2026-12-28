/**
 * 「门禁接线」的反向断言 —— 补的是本仓唯一 0 覆盖率的接线面。
 *
 * **为什么需要它**：本仓有三张互不知情的清单 —— prepush 门禁表（`src/ci/prepush.ts`）、
 * 发版电池（`@walnut/release` 的 `RELEASE_BATTERY`）、CI 的 workflow 步骤。它们是同一批命令的
 * 三种排列，却**没有任何东西保证三者一致**：
 *
 *   · 删掉/改名一个可执行的名字 ⇒ workflow 里那句 `pnpm xxx` 会当场失败（还算响亮），
 *     但**发版电池里那句**要等到打 tag 前才炸；
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'

import { COMMANDS, KEPT_ROOT_SCRIPTS, resolveCommandArgv } from '../../lib/commands.ts'
import { PREPUSH_GATES } from '../prepush.ts'

/**
 * 测试自己解析仓库根（vitest 下 `import.meta.dirname` 不可靠，不依赖被测模块的常量）。
 *
 * 锚点判据是「`pnpm-workspace.yaml` + `.git`」而不是目录名：linked worktree 的目录名
 * 是任意的（`wt-gates-fix` / `wt-release-notes`），按 `walnut-admin/walnut-admin` 判会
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

/** workflow 里所有 `run:` 的正文，带 `文件:行号` 与所在 step 的 working-directory */
interface RunCommand {
  file: string
  line: number
  cmd: string
  /** step 的 `working-directory`（缺省 = 仓库根，用空串表示） */
  workingDirectory: string
}

function indentWidth(line: string): number {
  return line.length - line.trimStart().length
}

function unquote(value: string): string {
  return value.replace(/^['"`]+|['"`]+$/g, '')
}

/**
 * 找 `run:` 所在 step 的 `working-directory`。
 *
 * 只在**同缩进或更深**的相邻行里找（YAML 里它通常与 `run:` 同级），遇到缩进更浅的
 * 下一个 step / 父键就停 —— 不引入 YAML 解析器，保持这份门禁零依赖。
 */
function workingDirectoryAt(lines: readonly string[], runIndex: number): string {
  const runIndent = indentWidth(lines[runIndex] ?? '')
  const findAt = (line: string | undefined): string | undefined => {
    if (line === undefined) return undefined
    if (indentWidth(line) < runIndent) return undefined
    const trimmed = line.trim()
    if (!trimmed.startsWith('working-directory:')) return undefined
    return unquote(trimmed.slice('working-directory:'.length).trim())
  }

  for (let i = runIndex - 1; i >= 0; i--) {
    const line = lines[i]
    if (line === undefined || line.trim() === '') continue
    if (indentWidth(line) < runIndent) break
    const found = findAt(line)
    if (found !== undefined) return found
  }
  for (let i = runIndex + 1; i < lines.length; i++) {
    const line = lines[i]
    if (line === undefined || line.trim() === '') continue
    if (indentWidth(line) < runIndent) break
    const found = findAt(line)
    if (found !== undefined) return found
  }
  return ''
}

function runCommands(): RunCommand[] {
  const out: RunCommand[] = []
  for (const f of workflows) {
    const lines = read(path.join(WORKFLOW_DIR, f)).split('\n')
    lines.forEach((l, i) => {
      // 手写而不是正则：`^\s*(?:-\s*)?run:\s*(.*)$` 会被
      // `regexp/no-super-linear-backtracking` 判为可多项式回溯（本仓已有先例）
      const trimmed = l.trimStart()
      const body = trimmed.startsWith('- ') ? trimmed.slice(2).trimStart() : trimmed
      if (!body.startsWith('run:')) return
      const cmd = body.slice('run:'.length).trim()
      if (cmd !== '') {
        out.push({ file: f, line: i + 1, cmd, workingDirectory: workingDirectoryAt(lines, i) })
      }
    })
  }
  return out
}

/**
 * 从一条 shell 命令里挑出「引用了某个可执行名字」的地方。
 *
 * 两种形态分开记：
 * - `entry`：`pnpm walnut <id>` —— 捕获到的首词是入口脚本名，要接着校验它后面的那个 token 是命令表 id；
 * - `script`：`pnpm <name>` —— 校验 name 在**该命令的 working-directory** 对应包的 scripts 里。
 *
 * `pnpm -C <dir>` / `--dir` / `--prefix` 会把目录覆盖到命令级；其余 `-x` 旗标按下一位
 * 是值/不是值交给 pnpm 自己判，这里只跳过旗标本身（fail-closed：名字解析不出来就判红）。
 */
interface PnpmRef {
  kind: 'entry' | 'script'
  /** entry 形态下是命令表 id；script 形态下是 `pnpm` 后面的那个名字 */
  name: string
  /** 入口形态但后面没跟 id（`pnpm walnut` 光杆）—— 单独判红 */
  missingId?: boolean
  /** 该引用解析时所在的目录（空串 = 仓库根） */
  workingDirectory: string
}

/** 归一化目录：`./apps/server/` → `apps/server`；`.` / 空串 → 仓库根（空串） */
function normalizeDir(dir: string): string {
  const normalized = unquote(dir).replace(/^\.\//, '').replace(/\/+$/, '')
  return normalized === '.' ? '' : normalized
}

const packageScriptsCache = new Map<string, Set<string>>()

/** 某个目录对应包的 scripts；目录 / package.json 不存在时返回空集（引用即判红） */
function packageScriptsAt(dir: string): Set<string> {
  const normalized = normalizeDir(dir)
  if (normalized === '') return rootScripts

  const cached = packageScriptsCache.get(normalized)
  if (cached !== undefined) return cached

  let scripts = new Set<string>()
  try {
    const pkg = JSON.parse(read(path.join(normalized, 'package.json'))) as {
      scripts?: Record<string, string>
    }
    scripts = new Set(Object.keys(pkg.scripts ?? {}))
  } catch {
    // fail-closed：目录不存在 / package.json 不可读 ⇒ 空集，引用它的脚本名字会判红
  }
  packageScriptsCache.set(normalized, scripts)
  return scripts
}

function isLegalRef(ref: PnpmRef, fallbackWorkingDirectory = ''): boolean {
  if (ref.kind === 'entry') return commandIds.has(ref.name)
  return packageScriptsAt(ref.workingDirectory || fallbackWorkingDirectory).has(ref.name)
}

function pnpmRefs(cmd: string, defaultWorkingDirectory = ''): PnpmRef[] {
  const found: PnpmRef[] = []
  for (const m of cmd.matchAll(/\bpnpm(?:\.cmd)?\b/g)) {
    const tokens = cmd
      .slice((m.index ?? 0) + m[0].length)
      .trimStart()
      .split(/\s+/)
      .filter((token) => token !== '')

    let index = 0
    let workingDirectory = normalizeDir(defaultWorkingDirectory)
    /** `--filter <pkg>` 选的是 workspace 包，不是当前 working-directory；旧实现从未校验这一形态 */
    let filtered = false

    // 命令级 `-C <dir>` / `--dir <dir>` / `--prefix <dir>` 覆盖 step 级 working-directory
    while (index < tokens.length) {
      const token = tokens[index]!
      if (!token.startsWith('-')) break
      if (['--filter', '-F'].includes(token)) {
        filtered = true
        index += 2
        continue
      }
      if (['-C', '--dir', '--prefix'].includes(token)) {
        const value = tokens[index + 1]
        if (value === undefined) break
        workingDirectory = normalizeDir(value)
        index += 2
        continue
      }
      index += 1
    }

    if (filtered) continue

    const name = tokens[index]?.replace(/^[`"']+|[`"',;)]+$/g, '')
    if (name === undefined || name === '') continue

    if (name === 'walnut') {
      const id = tokens[index + 1]?.replace(/^[`"']+|[`"',;)]+$/g, '')
      found.push(
        id === undefined
          ? { kind: 'entry', name, missingId: true, workingDirectory }
          : { kind: 'entry', name: id, workingDirectory },
      )
      continue
    }

    if (PNPM_SUBCOMMANDS.has(name)) continue
    found.push({ kind: 'script', name, workingDirectory })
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

interface WorkflowDoc {
  on?: unknown
  jobs?: Record<string, { steps?: { name?: string; run?: string }[] }>
}

function workflowDoc(file: string): WorkflowDoc {
  return (parseYaml(read(path.join(WORKFLOW_DIR, file))) ?? {}) as WorkflowDoc
}

/**
 * 只看顶层 `on` 里真正声明的触发事件（用仓库已有的 yaml 解析器，不搜正文）：
 * 注释里提到 pull_request、或 tag-only workflow 里的同一条命令，都不算 PR 触发面。
 */
function isTriggeredByPullRequest(file: string): boolean {
  const on = workflowDoc(file).on
  if (typeof on === 'string') return on === 'pull_request'
  if (Array.isArray(on)) return on.includes('pull_request')
  return typeof on === 'object' && on !== null && 'pull_request' in on
}

const pullRequestWorkflows = workflows.filter(isTriggeredByPullRequest)
/**
 * 只看 PR 触发的 workflow：`release.yml` 是 tag-only，它里面的 `pnpm walnut lint:cycles`
 * 曾让「cycles 有 CI 覆盖」的断言假通过（I-07）。别再把全部 workflow 拼成一份文本。
 */
const prCiText = pullRequestWorkflows.map((f) => read(path.join(WORKFLOW_DIR, f))).join('\n')
const batteryText = read(path.join('tooling/release/src/release/steps.ts'))

describe('workflow 的 run: 不得引用不存在的可执行名字', () => {
  it('`pnpm <name>` 落到 working-directory 对应包的 scripts，`pnpm walnut <id>` 的 id 落在命令表里', () => {
    const bad: string[] = []
    for (const { file, line, cmd, workingDirectory } of runCommands()) {
      for (const ref of pnpmRefs(cmd, workingDirectory)) {
        if (ref.missingId) {
          bad.push(`${file}:${line} 的 \`pnpm walnut\` 后面没跟命令表 id`)
          continue
        }
        if (!isLegalRef(ref, workingDirectory)) {
          const where =
            ref.workingDirectory === '' ? '' : `（working-directory: ${ref.workingDirectory}）`
          bad.push(
            `${file}:${line} 引用了不存在的${ref.kind === 'entry' ? '命令表 id' : '根脚本 / 包 scripts'} \`${ref.name}\`${where}`,
          )
        }
      }
    }
    expect(bad).toEqual([])
  })

  it('确实扫到了东西（空扫描面 = 断言失效，不是「全都对」）', () => {
    const refs = runCommands().flatMap((c) => pnpmRefs(c.cmd, c.workingDirectory))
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

  it('负对照：working-directory / `pnpm -C` 下拼错的脚本仍然判红', () => {
    // 正例：apps/server 真实存在的脚本（CI auth-api job 用的就是它）
    const valid = pnpmRefs('run: pnpm test:integration', 'apps/server')
    expect(valid.map((ref) => ref.kind)).toEqual(['script'])
    expect(isLegalRef(valid[0]!, 'apps/server')).toBe(true)

    // 反例：同一 working-directory 下拼错的脚本必须不合法
    const typo = pnpmRefs('run: pnpm definitely-nope', 'apps/server')
    expect(typo.map((ref) => ref.kind)).toEqual(['script'])
    expect(isLegalRef(typo[0]!, 'apps/server')).toBe(false)

    // `pnpm -C <dir> <script>` 与 step 级 working-directory 同口径
    const viaC = pnpmRefs('run: pnpm -C apps/server test:integration')
    expect(isLegalRef(viaC[0]!, '')).toBe(true)
    const viaCTypo = pnpmRefs('run: pnpm -C apps/server definitely-nope')
    expect(isLegalRef(viaCTypo[0]!, '')).toBe(false)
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
  // 而这里判的是「CI 有没有引用 `openapi:check`」—— GitHub CI 的 openapi job 只跑不需要
  // 数据库 / secret 的**段②**（`openapi:check:schema`，只读 openapi.json、
  openapi:
    '全量段要引导 AppModule 并连 PG/Redis，只在本地 prepush 跑；GitHub CI 的 openapi job 只跑段② openapi:check:schema，不引用 openapi:check',
}

const BATTERY_EXEMPT: Record<string, string> = {
  // 发版电池在 `tooling/release/src/release/steps.ts`（@walnut/release 维护，不在本仓门禁脚本的
  // 改动面内）。cycles 的触发面有三处：prepush、PR 的 ci.yml quality，以及 release.yml 的 verify
  // job（tag 后、镜像构建前）；本表判的是发版电池，仍豁免。
  cycles:
    '发版电池由 @walnut/release 维护；cycles 在 prepush、PR 的 ci.yml quality 与 release.yml verify 都有触发面',
  // contract:diff 依赖外部 oasdiff 二进制（或 docker daemon），发版机不保证可用；而 CI 的
  // openapi job 每次装 oasdiff 后跑同一条命令 —— 权威触发面在 CI（那里必跑、缺失即红）。
  // 本地 prepush 仍按可用性跑（无工具时退 3 显示「跳过未验证」）。
  'contract-diff':
    'CI 的 openapi job 装 oasdiff 后跑同一条命令（权威触发面）；发版机不保证有 oasdiff / docker',
}

/**
 * 某段门禁在 **PR 触发的 workflow** 里有没有触发面：`pnpm <name>`、`pnpm run <name>` 或
 * `pnpm walnut <name>`。只看 `pull_request` 触发的文件 —— tag-only 的 release.yml 不能充数。
 */
function coveredInCi(name: string): boolean {
  return (
    prCiText.includes(`pnpm ${name}`) ||
    prCiText.includes(`pnpm run ${name}`) ||
    prCiText.includes(`pnpm walnut ${name}`)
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
        missing.push(
          `${g.id}（可执行名字 \`${script}\`）不在任何 PR 触发的 workflow 里 —— 它现在只有本地守`,
        )
    }
    expect(missing).toEqual([])
  })

  it('负对照：一个不存在的名字不会被判成「CI 里有覆盖」', () => {
    expect(coveredInCi('definitely-not-a-gate')).toBe(false)
  })

  it('发版电池覆盖 prepush 门禁（豁免项除外；两者各自覆盖，并非互为超集）', () => {
    // 单向检查：除 BATTERY_EXEMPT 外，每段 prepush 门禁的可执行名字都出现在发版电池里；
    // 这不代表 prepush 与发版电池互为超集——两边各有独立编排与豁免项。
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

describe('前端循环依赖（cycles）必须由 PR 触发的 ci.yml quality 覆盖', () => {
  it('ci.yml 由 pull_request 触发（tag-only / 手动 workflow 不算）', () => {
    expect(isTriggeredByPullRequest('ci.yml')).toBe(true)
    expect(pullRequestWorkflows).toContain('ci.yml')
  })

  it('quality job 里有独立的 `pnpm walnut lint:cycles` step，不靠注释或别的 workflow', () => {
    const steps = workflowDoc('ci.yml').jobs?.quality?.steps
    expect(steps, 'ci.yml 的 quality job 应当有 steps').toBeDefined()
    const cyclesSteps = (steps ?? []).filter(
      (step) => typeof step.run === 'string' && step.run.trim() === 'pnpm walnut lint:cycles',
    )
    expect(
      cyclesSteps,
      'quality 里应当有且只有一条独立执行 `pnpm walnut lint:cycles` 的 step',
    ).toHaveLength(1)
    expect(cyclesSteps[0]?.name, 'cycles step 应当有清晰的名字（不是内联脚本）').toBeTruthy()
  })

  it('负对照：tag-only 的 release.yml 不算 PR 覆盖', () => {
    expect(isTriggeredByPullRequest('release.yml')).toBe(false)
    expect(pullRequestWorkflows).not.toContain('release.yml')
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
 * **为什么这是一条测试而不是一段 prepush 门禁**（分析后下调的定位）：
 * 这个二段跳的失效模式**不是静默的** —— 引用的名字指向不存在的 bin 时，`pnpm <name>` 会当场
 * `command not found` 非 0 退出；而「表里的名字能不能落地」由 `prepush.test.ts` 已经在守。
 * 真正剩下的只有「孤儿 bin（声明了没有任何地方用）」这一项，为它新开一段门禁（外加四处接线）
 * 不划算。放在测试里则**零接线成本**就拿到了 CI 与发版电池两个触发面（两者都跑 `pnpm test`）。
 *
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
 * 可执行名字的**形态**（待办，来自交叉对比的 C3）。
 *
 * 参考仓用「白名单 + 形态正则 + 理由」三件套管它的脚本面；本仓**只搬前两段**：
 * ① 名字形态；② 值里不许出现 shell 连接子。它那三条 forbidden 与本仓语境无关，不搬。
 *
 * **为什么值里不许有连接子值得单列一条**：`package-scripts.md` 写着「根 scripts 保持
 * 一句话委托」「不写 mega-scripts」，但那是**散文约定、零判据** —— 而本仓恰好有过一次
 * 「11 段门禁写成一条 300+ 字符 `a && b && …`」的历史（拆掉的），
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
   * `oxlint` 是双轨期的第二个 lint 引擎。这条断言拦的是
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

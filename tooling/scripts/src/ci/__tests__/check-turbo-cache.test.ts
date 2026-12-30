import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  ciStepsWritingBuildProducts,
  collectFindings,
  declaredOutDirs,
  globMatchesSomething,
  loadTurboDry,
  nestOutDir,
  packageDirs,
  readTurboJson,
} from '../check-turbo-cache.ts'

/**
 * 测试自己解析仓库根：被测模块的 `REPO_ROOT` 走 `import.meta.dirname`，
 * 那个值在**vitest 的转换管线**下与 Node 直跑时不一致（生产路径是 Node 直跑 bin，
 * 不受影响）。测试一律显式传 `cwd`，不依赖任何模块级常量。
 *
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
const read = (rel: string) => readTurboJson(path.join(ROOT, rel))
const dry = loadTurboDry(ROOT)

/**
 * **三个用例的前提：`apps/admin/env-local/` 存在**（= 那台机器解过密）。
 *
 * 这道门禁有三条不变量读的是**解密后的 env**（`VITE_BUILD_OUT_DIR` → 产物目录；`env-local/**`
 * 是否在 inputs 里）；`env-local/` 被 gitignore，**干净检出里根本没有** ⇒ 门禁按"不适用"跳过。
 *
 * 实测到代价：这些用例只在有 env-local 的机器上通过，**CI 上一条不变量都不跑**
 * 于是三条断言全红（而它的发现是：这段测试此前从没在 CI 上跑过 —— `turbo run test --affected`
 * 只在改了 `tooling/scripts` 的推送里才选中它）。
 */
const hasEnvLocal = existsSync(path.join(ROOT, 'apps/admin/env-local'))

describe('readTurboJson', () => {
  it('按 JSONC 读根 turbo.json（里面有注释，JSON.parse 会炸）', () => {
    const cfg = read('turbo.json') as { tasks: Record<string, { dependsOn?: string[] }> }
    expect(Object.keys(cfg.tasks)).toContain('transit')
    expect(cfg.tasks['types:check']?.dependsOn).toContain('transit')
  })

  it('包级 turbo.json 也能读', () => {
    const cfg = read('apps/docs/turbo.json') as { extends: string[] }
    expect(cfg.extends).toEqual(['//'])
  })
})

describe('globMatchesSomething', () => {
  it('命中真实文件', () => {
    expect(globMatchesSomething('package.json', ROOT)).toBe(true)
    expect(globMatchesSomething('tooling/tsconfig/*.json', ROOT)).toBe(true)
    expect(globMatchesSomething('tooling/vitest-config/*.ts', ROOT)).toBe(true)
  })

  it('匹配不到就返回 false —— 这是「globalDependencies 写错一个字」的判据', () => {
    expect(globMatchesSomething('tooling/tsconfig/NOPE-*.json', ROOT)).toBe(false)
    expect(globMatchesSomething('apps/docs/does-not-exist.ts', ROOT)).toBe(false)
    expect(globMatchesSomething('packages/*/*/nowhere.ts', ROOT)).toBe(false)
  })
})

describe('declaredOutDirs', () => {
  it('从 env 文件里读出真实产物目录（去掉引号）', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'walnut-outdir-'))
    const f = path.join(dir, '.env.stage')
    writeFileSync(f, 'FOO=1\nVITE_BUILD_OUT_DIR="dist-staging"\nBAR=2\n')
    expect(declaredOutDirs(f)).toEqual(['dist-staging'])
  })

  it('文件不存在时返回空数组（CI 没解密 env 属前置条件未满足，不算失败）', () => {
    expect(declaredOutDirs(path.join(tmpdir(), 'definitely-missing-env-file'))).toEqual([])
  })

  it('文件里没有这一项时也返回空数组', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'walnut-outdir-'))
    const f = path.join(dir, '.env.production')
    writeFileSync(f, 'VITE_PUBLIC_PATH="/"\n')
    expect(declaredOutDirs(f)).toEqual([])
  })
})

describe('nestOutDir —— server 侧产物目录的真源在 tsconfig', () => {
  const app = path.join(ROOT, 'apps/server')

  it('prod 落 dist、stage 落 dist-stage（两条流程不许共用目录）', () => {
    expect(nestOutDir(app, 'prod')).toBe('dist')
    expect(nestOutDir(app, 'stage')).toBe('dist-stage')
  })

  it('dev 落 dist（dev 不经 turbo 缓存，与 prod 共目录是有意的）', () => {
    expect(nestOutDir(app, 'dev')).toBe('dist')
  })

  it('配置不存在时返回 null（而不是编一个默认值出来）', () => {
    expect(nestOutDir(path.join(ROOT, 'apps/docs'), 'stage')).toBeNull()
  })
})

describe('collectFindings（对着真实仓库跑）', () => {
  it('本仓当前全部不变量都成立', () => {
    // 断言直接落在 «规则 id + 细节» 上：失败时能一眼看出是哪一条不变量、差在哪
    expect(collectFindings(dry, ROOT).map((f) => `${f.rule} :: ${f.detail}`)).toEqual([])
  })

  it('解析到全部 workspace 包（下界断言，新包加入时不必回头改这里）', () => {
    // 这里曾写死 toHaveLength(15) —— api-types 包加入当场红。与 package-scripts 的
    // 先例同口径：要的是「扫描面非空且随仓库增长」，不是恰好某个数。
    // 删掉 @walnut/ui 后从 16 降到 15：本条只做下界护栏，包数真源是 pnpm-workspace.yaml。
    expect(packageDirs(dry, ROOT).length).toBeGreaterThanOrEqual(15)
  })

  it.skipIf(!hasEnvLocal)('产物目录掉出 outputs 会被报出来（dist-staging 那个 bug 的守卫）', () => {
    const broken = structuredClone(dry)
    const t = broken.tasks.find((x) => x.taskId === '@walnut/admin#build:stage')!
    t.resolvedTaskDefinition.outputs = ['dist/**', '.vitepress/dist/**']
    const hit = collectFindings(broken, ROOT).filter((f) => f.rule === 'outputs-cover-artifacts')
    expect(hit).toHaveLength(1)
    expect(hit[0]?.detail).toContain('dist-staging')
  })

  it.skipIf(!hasEnvLocal)('env-local 掉出 inputs 会被报出来', () => {
    const broken = structuredClone(dry)
    for (const t of broken.tasks) {
      if (t.task === 'build' && t.resolvedTaskDefinition.inputs)
        t.resolvedTaskDefinition.inputs = t.resolvedTaskDefinition.inputs.filter(
          (i) => i !== 'env-local/**',
        )
    }
    const hit = collectFindings(broken, ROOT).filter((f) => f.rule === 'env-local-in-inputs')
    expect(hit.length).toBeGreaterThan(0)
    expect(hit[0]?.detail).toContain('env-local/**')
  })

  // 反面：干净检出（CI）里那三条不变量**跳过**，而不是误报 —— 这条断言在两种环境下都跑
  it('env-local 不存在时，读 env 的那三条不变量安静跳过（不是误报）', () => {
    const rules = ['env-local-in-inputs', 'outputs-cover-artifacts']
    const fired = collectFindings(dry, ROOT).filter((f) => rules.includes(f.rule))
    if (hasEnvLocal) expect(fired, '有 env-local 时这面本来就该是干净的').toEqual([])
    else expect(fired, '没有 env-local ⇒ 前置条件不满足，门禁不该报').toEqual([])
  })

  it('docs#build 的输入里没有 .md 会被报出来', () => {
    const broken = structuredClone(dry)
    const t = broken.tasks.find((x) => x.taskId === '@walnut/docs#build')!
    t.inputs = Object.fromEntries(
      Object.entries(t.inputs ?? {}).filter(([k]) => !k.endsWith('.md')),
    )
    expect(collectFindings(broken, ROOT).map((f) => f.rule)).toContain('docs-build-sees-markdown')
  })
})

describe('//#lint:root —— 根级文件也要能被缓存', () => {
  it('任务存在，且 inputs 逐字等于根脚本那三个 glob', () => {
    const task = (read('turbo.json') as { tasks: Record<string, { inputs?: string[] }> }).tasks[
      '//#lint:root'
    ]
    expect(task?.inputs).toEqual([
      '$TURBO_ROOT$/*.ts',
      '$TURBO_ROOT$/*.json',
      '$TURBO_ROOT$/*.yaml',
    ])
  })

  it('它真的在 turbo 的图里（不是只写在配置里没人调）', () => {
    expect(dry.tasks.some((t) => t.taskId === '//#lint:root')).toBe(true)
  })

  it('根 package.json 里真的有 lint:root 脚本 —— 否则 turbo 把任务标成 <NONEXISTENT>、跑 0 个任务仍退 0', () => {
    // 实测：根脚本瘦身时删掉 lint:root，`turbo run lint:root` 变成
    // 「Tasks: 0 successful, 0 total」并退出 0 —— prepush 与发版电池的 lint-root 段静默空转。
    const scripts = (read('package.json') as { scripts: Record<string, string> }).scripts
    expect(scripts['lint:root'], '根 turbo 的 //#lint:root 任务要跑根上同名脚本').toBeTruthy()
    const task = dry.tasks.find((t) => t.taskId === '//#lint:root')
    expect(task?.command, 'turbo 认不出 //#lint:root 的命令（脚本缺失？）').not.toBe(
      '<NONEXISTENT>',
    )
  })

  it('inputs 与脚本不一致时会被报出来（两个方向）', () => {
    // 直接打桩：把 package.json 的脚本读成多一个 glob 的样子做不到（断言读的是真文件），
    // 所以这条靠**负向注入实验**覆盖（见 turbo-cache-boundary.md 第六节）。
    // 这里只钉住「当前状态是自洽的」这一半。
    const f = collectFindings(dry, ROOT).filter((x) => x.rule === 'lint-root-inputs')
    expect(f).toEqual([])
  })
})

describe('边界本身（哈希层的不变量回归）', () => {
  it('admin#types:check 经 transit 串到上游包 —— 断了这条边就回放假绿', () => {
    const t = dry.tasks.find((x) => x.taskId === '@walnut/admin#types:check')!
    expect(t.resolvedTaskDefinition.dependsOn).toContain('transit')
    const transit = dry.tasks.find((x) => x.taskId === '@walnut/admin#transit')!
    // 共享包（源码直消费）都该在上游：contract / types / utils / client / http / ui 至少各有一个
    expect((transit.dependencies ?? []).length).toBeGreaterThanOrEqual(6)
  })

  it('build:stage 的产物面覆盖 admin 的 staging 目录', () => {
    const t = dry.tasks.find((x) => x.taskId === '@walnut/admin#build:stage')!
    expect(t.resolvedTaskDefinition.outputs).toContain('dist-staging/**')
  })

  it('docs#build 把 .md 算进输入 —— 它就是死链校验的输入', () => {
    const t = dry.tasks.find((x) => x.taskId === '@walnut/docs#build')!
    expect(Object.keys(t.inputs ?? {}).filter((k) => k.endsWith('.md')).length).toBeGreaterThan(100)
  })

  it('`.md` 仍被代码包的 build 排除（改 README 不该重建）', () => {
    const t = dry.tasks.find((x) => x.taskId === '@walnut/admin#build')!
    expect(Object.keys(t.inputs ?? {}).filter((k) => k.endsWith('.md'))).toEqual([])
  })

  // 同上前提：干净检出里 `env-local/` 不存在 ⇒ turbo 的 inputs 里也不会有它的文件
  it.skipIf(!hasEnvLocal)(
    'env-local 在 build 的输入里（它被 gitignore，只能靠显式 glob 捞回来）',
    () => {
      for (const id of ['@walnut/admin#build', '@walnut/admin#build:stage']) {
        const t = dry.tasks.find((x) => x.taskId === id)!
        expect(
          Object.keys(t.inputs ?? {}).filter((k) => k.startsWith('env-local/')).length,
          id,
        ).toBeGreaterThan(0)
      }
    },
  )

  it('全局依赖的关键成员仍在（globalCacheInputs 是它的真源）', () => {
    const files = Object.keys(dry.globalCacheInputs.files)
    expect(files).toContain('pnpm-workspace.yaml')
    expect(files).toContain('eslint.config.ts')
    expect(files).toContain('tooling/tsconfig/base.json')
  })
})

/**
 * tags 的五条不变量（+ 三轴）：形态 / 平台一致 / 轴覆盖 / 轴取值 / 反向断言。
 *
 * 这一段**没法靠改 `dry` 注入**：tags 是 `collectFindings` 从**盘上的 turbo.json** 读的，
 * 不在 dry 里。所以这里搭一个**临时夹具仓库**（`cwd` 指向 tmp），把 `dry` 里的 `directory`
 * 指到夹具包上 —— `packageDirs()` 就是靠 `directory` + `cwd` 还原包目录的。
 */
describe('tags —— 形态 / 平台一致 / 三轴覆盖 / 三轴取值 / 反向断言', () => {
  const ROOT_TURBO = {
    globalDependencies: [],
    boundaries: { tags: { 'kind-lib': { dependencies: { deny: ['kind-app'] } } } },
    tasks: {
      transit: { dependsOn: ['^transit'] },
      'types:check': { dependsOn: ['transit'] },
      // 与命令表里 lint:root 的三个 glob 逐字一致（不变量 ⑧ 现在读命令表，不再读根 package.json）
      '//#lint:root': {
        inputs: ['$TURBO_ROOT$/*.ts', '$TURBO_ROOT$/*.json', '$TURBO_ROOT$/*.yaml'],
      },
    },
  }

  /** 造一个只含一个包的夹具仓库；`tags` 决定那个包的 turbo.json 长什么样 */
  function fixture(dir: string, tags: unknown): { cwd: string; dry: ReturnType<typeof fakeDry> } {
    const cwd = mkdtempSync(path.join(tmpdir(), 'walnut-tags-'))
    const pkgRoot = path.join(cwd, dir)
    mkdirSync(pkgRoot, { recursive: true })
    writeFileSync(path.join(cwd, 'turbo.json'), JSON.stringify(ROOT_TURBO, null, 2))
    writeFileSync(
      path.join(cwd, 'package.json'),
      JSON.stringify({ scripts: { 'lint:root': 'eslint *.ts *.json *.yaml' } }),
    )
    writeFileSync(
      path.join(pkgRoot, 'turbo.json'),
      JSON.stringify({ extends: ['//'], tags }, null, 2),
    )
    return { cwd, dry: fakeDry(cwd, dir) }
  }

  function fakeDry(cwd: string, dir: string) {
    return {
      tasks: [
        {
          taskId: 'pkg#build',
          task: 'build',
          package: 'pkg',
          directory: path.join(cwd, dir),
          hash: 'x',
          resolvedTaskDefinition: { outputs: [], inputs: [] },
        },
      ],
      packages: ['//', 'pkg'],
      globalCacheInputs: { files: {} },
    } as unknown as Parameters<typeof collectFindings>[0]
  }

  const rulesOf = (f: ReturnType<typeof fixture>) =>
    collectFindings(f.dry, f.cwd).map((x) => x.rule)

  it('合规的包里里外外都通过（夹具本身是绿的，才谈得上负对照）', () => {
    expect(rulesOf(fixture('packages/platform-any/a', ['kind-lib', 'platform-any']))).toEqual([])
    expect(
      rulesOf(fixture('packages/platform-any/a', ['kind-lib', 'platform-any', 'layer-infra'])),
    ).toEqual([])
  })

  it('tags 写成大写/下划线 → 报 tag-shape（它匹配不上 boundaries 里任何一条规则）', () => {
    expect(rulesOf(fixture('packages/platform-any/a', ['kind-lib', 'Platform_Web']))).toContain(
      'tag-shape',
    )
  })

  it('tags 有重复 → 报 tag-shape', () => {
    expect(
      rulesOf(fixture('packages/platform-any/a', ['kind-lib', 'kind-lib', 'platform-any'])),
    ).toContain('tag-shape')
  })

  it('同一轴声明两个 kind tag → 报 tag-axis-coverage（每轴恰好 1 个）', () => {
    expect(
      rulesOf(fixture('packages/platform-any/a', ['kind-lib', 'kind-generated', 'platform-any'])),
    ).toContain('tag-axis-coverage')
  })

  it('漏了 kind 轴 → 报 tag-axis-coverage', () => {
    expect(rulesOf(fixture('packages/platform-any/a', ['platform-any']))).toContain(
      'tag-axis-coverage',
    )
  })

  it('layer 轴超过 1 个 → 报 tag-axis-coverage（预留轴允许 0..1 个）', () => {
    expect(
      rulesOf(
        fixture('packages/platform-any/a', [
          'kind-lib',
          'platform-any',
          'layer-infra',
          'layer-legacy',
        ]),
      ),
    ).toContain('tag-axis-coverage')
  })

  it('platform-webb 骗得过前缀计数，但骗不过白名单 → 只报 tag-axis-value', () => {
    const rules = rulesOf(fixture('packages/platform-any/a', ['kind-lib', 'platform-webb']))
    expect(rules).toContain('tag-axis-value')
    // 恰好 1 个 platform-* 前缀 ⇒ coverage 是绿的 —— 这正是两条规则分开的理由
    expect(rules).not.toContain('tag-axis-coverage')
  })

  it('platform-mini 是白名单里的合法轴值（apps/miniapp 形态）', () => {
    // 夹具根 turbo 只有 kind-lib 一条规则，apps 夹具会因此报 boundary-rule-has-subject
    // （夹具的产物，与本用例无关 —— 与 apps/* 平台一致性用例同一处理）。
    const rules = rulesOf(fixture('apps/miniapp', ['kind-app', 'platform-mini']))
    expect(rules).not.toContain('tag-axis-value')
    expect(rules).not.toContain('tag-axis-coverage')
    expect(rules).not.toContain('platform-tag-matches-dir')
  })

  it('platform-minii 这种近似拼写仍要报 tag-axis-value', () => {
    const rules = rulesOf(fixture('apps/miniapp', ['kind-app', 'platform-minii']))
    expect(rules).toContain('tag-axis-value')
    expect(rules).not.toContain('tag-axis-coverage')
  })

  it('旧轴 tag / 冒号形态 → 报 tag-axis-value', () => {
    expect(
      rulesOf(fixture('packages/platform-any/a', ['kind-lib', 'platform-any', 'shared'])),
    ).toContain('tag-axis-value')
    expect(rulesOf(fixture('packages/platform-any/a', ['kind:app', 'platform-any']))).toContain(
      'tag-axis-value',
    )
  })

  it('platform-any 目录下的包漏了 platform-any → 报', () => {
    expect(rulesOf(fixture('packages/platform-any/a', ['kind-lib']))).toContain(
      'platform-tag-matches-dir',
    )
  })

  it('platform-any 目录组容器下的嵌套子包（sdk/sign）同样要求 platform-any', () => {
    expect(
      rulesOf(fixture('packages/platform-any/sdk/sign', ['kind-lib', 'platform-any'])),
    ).toEqual([])
    expect(
      rulesOf(fixture('packages/platform-any/sdk/sign', ['kind-lib', 'platform-web'])),
    ).toContain('platform-tag-matches-dir')
  })

  it('platform-any 目录组容器下的嵌套子包（sdk/crypto）同样要求 platform-any', () => {
    expect(
      rulesOf(fixture('packages/platform-any/sdk/crypto', ['kind-lib', 'platform-any'])),
    ).toEqual([])
    expect(
      rulesOf(fixture('packages/platform-any/sdk/crypto', ['kind-lib', 'platform-web'])),
    ).toContain('platform-tag-matches-dir')
  })

  it('platform-any 目录组容器下的嵌套子包（sdk/auth）同样要求 platform-any', () => {
    expect(
      rulesOf(fixture('packages/platform-any/sdk/auth', ['kind-lib', 'platform-any'])),
    ).toEqual([])
    expect(
      rulesOf(fixture('packages/platform-any/sdk/auth', ['kind-lib', 'platform-web'])),
    ).toContain('platform-tag-matches-dir')
  })

  it('platform-any 目录组容器下的嵌套子包（sdk/storage）同样要求 platform-any', () => {
    expect(
      rulesOf(fixture('packages/platform-any/sdk/storage', ['kind-lib', 'platform-any'])),
    ).toEqual([])
    expect(
      rulesOf(fixture('packages/platform-any/sdk/storage', ['kind-lib', 'platform-web'])),
    ).toContain('platform-tag-matches-dir')
  })

  it('platform-any 目录组容器下的嵌套子包（sdk/session-key）同样要求 platform-any', () => {
    expect(
      rulesOf(fixture('packages/platform-any/sdk/session-key', ['kind-lib', 'platform-any'])),
    ).toEqual([])
    expect(
      rulesOf(fixture('packages/platform-any/sdk/session-key', ['kind-lib', 'platform-web'])),
    ).toContain('platform-tag-matches-dir')
  })

  it('platform-web 目录下的包必须同时含 kind-lib 与 platform-web（漏 kind-lib 也要报）', () => {
    expect(rulesOf(fixture('packages/platform-web/ui/base', ['kind-lib', 'platform-web']))).toEqual(
      [],
    )
    expect(rulesOf(fixture('packages/platform-web/ui/base', ['platform-web']))).toContain(
      'platform-tag-matches-dir',
    )
  })

  it('platform-any 目录下的包声明了 platform-web → 报（规则会套到错的一侧）', () => {
    expect(
      rulesOf(fixture('packages/platform-any/a', ['kind-lib', 'platform-any', 'platform-web'])),
    ).toContain('platform-tag-matches-dir')
  })

  it('boundaries.tags 里有一条没有任何包声明它 → 报 boundary-rule-has-subject（恒关的规则 = 没有规则）', () => {
    const f = fixture('packages/platform-any/a', ['platform-any']) // 没有 `kind-lib`
    expect(rulesOf(f)).toContain('boundary-rule-has-subject')
  })

  it('apps/* 不参与平台 tag 一致性检查（目录名与平台 tag 没有对应关系）', () => {
    // 夹具里没有 kind-lib 包 ⇒ 根规则 boundary-rule-has-subject 会响，那是夹具的产物；
    // 本用例只关心「平台 tag 与目录组」这条规则不套到 apps/* 上。
    expect(rulesOf(fixture('apps/docs', ['kind-app', 'platform-web']))).not.toContain(
      'platform-tag-matches-dir',
    )
  })
})

describe('跨平台：这一段门禁必须能在 CI 的 Linux runner 上跑', () => {
  /**
   * **必须先剥注释再断言** —— 这是参考仓安全评审里明确记过的一条教训：
   * 「子串匹配的断言可以被一行注释满足」。第一版这里直接扫源码，结果**被我自己写的
   * 那条「以前是 `execFileSync('cmd', …)`」的说明注释当场判红**（注释里当然有那个子串）。
   * 断言必须落在**代码位置**上，而不是文本里有没有出现过某个词。
   */
  function stripComments(src: string): string {
    return src
      .replace(/\/\*[\s\S]*?\*\//g, '') // 块注释
      .replace(/(^|\s)\/\/.*$/gm, '$1') // 行注释（`://` 不会被吃掉）
  }
  const code = stripComments(
    readFileSync(path.join(ROOT, 'tooling/scripts/src/ci/check-turbo-cache.ts'), 'utf8'),
  )

  // 读出来的真 bug：loadTurboDry 原本是 `execFileSync('cmd', ['/c', '… 2>nul'])`，
  // 那是**只在 Windows 上成立**的写法 —— CI 的 runner 是 ubuntu-latest，那里没有 `cmd`，
  // 会直接 ENOENT ⇒ 整段门禁在 CI 上从来没成立过（当时这些提交还没推过，所以没红过）。
  it('剥掉注释后的代码里不许再出现 cmd.exe / 2>nul', () => {
    expect(code, '又退回 Windows-only 了').not.toMatch(/execFileSync\(\s*'cmd'/)
    expect(code).not.toContain('2>nul')
  })

  it('改用 getPnpmBin()（本仓唯一被认可起 pnpm 的方式）', () => {
    expect(code).toContain('getPnpmBin()')
  })

  it('剥注释这一步本身是对的（否则上面两条可能是空转）', () => {
    const raw = readFileSync(path.join(ROOT, 'tooling/scripts/src/ci/check-turbo-cache.ts'), 'utf8')
    expect(raw, '说明注释里应当提到那个旧写法').toContain('2>nul')
    expect(code, '剥完就该没有了').not.toContain('2>nul')
  })
})

/**
 * 不变量 ⑨：**CI 那份跨 run 的缓存里只许有元数据条目**（实测踩到后补的）。
 *
 * 用**合成 YAML** 覆盖各个方向，不依赖真 workflow —— 真文件只能证明"现在是干净的"，
 * 而这里要守的是"以后改坏了会红"。
 */
describe('ci.yml 的缓存范围：有产物的构建任务不许落在缓存步骤之后', () => {
  const scripts = {
    build: 'turbo build',
    'build:stage': 'turbo build:stage',
    'build:docs': 'turbo build --filter=@walnut/docs',
    lint: 'turbo lint',
  }
  /** 缓存步骤在前、可选步骤在中、另一个 job 在后（用来验「只扫同一个 job」） */
  const workflow = (steps: string) => `jobs:
  quality:
    steps:
      - uses: actions/checkout@v5
      - name: Restore turbo cache (quality gates)
        uses: actions/cache@v5
        with:
          path: .turbo/cache
${steps}
  build:
    steps:
      - name: Build admin
        run: pnpm build
`

  it('真 ci.yml 现在是干净的', () => {
    const ci = readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8')
    const real = (read('package.json') as { scripts: Record<string, string> }).scripts
    expect(ciStepsWritingBuildProducts(ci, real)).toEqual([])
  })

  it('入口形态（pnpm walnut build:docs）也认得出是构建任务（没教它认之前这条会假绿）', () => {
    const yaml = workflow('      - name: Docs build\n        run: pnpm walnut build:docs')
    const found = ciStepsWritingBuildProducts(yaml, scripts)
    expect(found).toHaveLength(1)
    expect(found[0]?.kind).toBe('missing')
  })

  it('官方写法（--cache-dir 直接跟在 id 后、不写 --）放行', () => {
    const yaml = workflow(
      '      - name: Docs build\n        run: pnpm walnut build:docs --cache-dir=.turbo/cache-docs',
    )
    expect(ciStepsWritingBuildProducts(yaml, scripts)).toEqual([])
  })

  it('缓存步骤之后跑 build:docs 却不给缓存目录 ⇒ 报 missing', () => {
    const yaml = workflow('      - name: Docs build\n        run: pnpm build:docs')
    const found = ciStepsWritingBuildProducts(yaml, scripts)
    expect(found).toHaveLength(1)
    expect(found[0]?.kind).toBe('missing')
    expect(found[0]?.step).toBe('Docs build')
  })

  it('--cache-dir 写在 `--` 之后 ⇒ 报 passthrough（缓存污染守卫按旗标是否在 -- 之前判定）', () => {
    const yaml = workflow(
      '      - name: Docs build\n        run: pnpm walnut build:docs -- --cache-dir=.turbo/cache-docs',
    )
    const found = ciStepsWritingBuildProducts(yaml, scripts)
    expect(found).toHaveLength(1)
    expect(found[0]?.kind).toBe('passthrough')
  })

  it('跑在缓存步骤**之前** ⇒ 不管（产物进不了这份缓存）', () => {
    const yaml = `jobs:
  quality:
    steps:
      - name: Docs build
        run: pnpm walnut build:docs
      - name: Restore turbo cache (quality gates)
        uses: actions/cache@v5
        with:
          path: .turbo/cache
`
    expect(ciStepsWritingBuildProducts(yaml, scripts)).toEqual([])
  })

  it('在**另一个 job** 里跑 ⇒ 不管（缓存步骤是 job 级的）', () => {
    expect(
      ciStepsWritingBuildProducts(
        workflow('      - name: Lint\n        run: pnpm walnut lint'),
        scripts,
      ),
    ).toEqual([])
  })

  it('没有产物的任务（lint）不受影响', () => {
    const yaml = workflow('      - name: Lint (affected)\n        run: pnpm walnut lint')
    expect(ciStepsWritingBuildProducts(yaml, scripts)).toEqual([])
  })

  it('入口形态里拼错的 id ⇒ 不当成构建任务（解析器不是校验器，门禁不替它背锅）', () => {
    const yaml = workflow('      - name: Docs build\n        run: pnpm walnut build:doc')
    expect(ciStepsWritingBuildProducts(yaml, scripts)).toEqual([])
  })

  it('文件里根本没有缓存步骤 ⇒ 不管（没有跨 run 缓存，也就无所谓）', () => {
    expect(
      ciStepsWritingBuildProducts(
        'jobs:\n  quality:\n    steps:\n      - run: pnpm build\n',
        scripts,
      ),
    ).toEqual([])
  })
})

describe('@walnut/scripts#test 的根文件 inputs —— workflow / 根配置变更的本地缓存盲区', () => {
  const task = dry.tasks.find((item) => item.taskId === '@walnut/scripts#test')
  const inputKeys = Object.keys(task?.inputs ?? {})

  it('tooling/scripts/turbo.json 显式声明根文件 inputs（排除根 Markdown 与本地 .env.keys）', () => {
    const cfg = read('tooling/scripts/turbo.json') as {
      tasks?: { test?: { inputs?: string[] } }
    }
    expect(cfg.tasks?.test?.inputs).toEqual(
      expect.arrayContaining([
        '$TURBO_DEFAULT$',
        '!**/*.md',
        '$TURBO_ROOT$/.github/**',
        '$TURBO_ROOT$/deploy/**',
        '$TURBO_ROOT$/*',
        '!$TURBO_ROOT$/*.md',
        '!$TURBO_ROOT$/.env.keys',
      ]),
    )
  })

  it('turbo 解析出的 inputs 真实覆盖 workflow / deploy / 根配置（不是写错前缀的空 glob）', () => {
    for (const file of [
      '../../.github/workflows/ci.yml',
      '../../.github/actions/decrypt-env/action.yml',
      '../../deploy/post-verify.sh',
      '../../lefthook.yml',
      '../../turbo.json',
      '../../package.json',
      '../../pnpm-workspace.yaml',
    ])
      expect(inputKeys, `${file} 应在 @walnut/scripts#test 的 inputs 里`).toContain(file)
  })

  it('不把根级 Markdown 与本地密钥文件纳入（避免无关失效 / 哈希本地 secret）', () => {
    expect(inputKeys).not.toContain('../../README.md')
    expect(inputKeys).not.toContain('../../AGENTS.md')
    expect(inputKeys).not.toContain('../../.env.keys')
  })
})

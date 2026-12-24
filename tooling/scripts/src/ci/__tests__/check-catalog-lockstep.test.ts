import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  collectFindings,
  collectWorktreeFindings,
  compareCatalogs,
  isExactVersion,
  main,
  parseDeclaredCatalog,
  parseDeclaredOverrides,
  parseLockedCatalog,
  parseLockedOverrides,
  parseOverrideSelector,
  readHeadBlob,
  readWorktreeBlob,
  satisfiesRange,
  topLevelSection,
} from '../check-catalog-lockstep.ts'

/** 按「`pnpm-workspace.yaml` + `.git`」锚点找仓库根（worktree 的目录名任意，不能按名字判） */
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

describe('topLevelSection', () => {
  it('取到下一个顶层键为止', () => {
    const sec = topLevelSection('a:\n  x: 1\nb:\n  y: 2\n', 'a')
    expect(sec?.lines).toEqual(['  x: 1'])
  })

  it('`last` 取最后一次出现（两段式 YAML 的关键）', () => {
    const sec = topLevelSection('k:\n  first: 1\nother:\nk:\n  second: 2\n', 'k', 'last')
    // 最后一次出现一直延伸到文件末，所以会带上结尾的空行 —— 不是问题，
    // 下面两个解析器都只按行正则取值
    expect(sec?.lines.filter((l) => l.trim() !== '')).toEqual(['  second: 2'])
  })
})

describe('parseDeclaredCatalog', () => {
  it('剥掉包名两侧的引号', () => {
    // 这条是实测踩出来的：不剥引号时 243 条里会误报 97 条（catalog 里
    // `'@scope/name': 1.0.0` 是常见写法，而锁文件那侧本来就不带引号）
    const m = parseDeclaredCatalog("catalog:\n  '@a/b': 1.0.0\n  plain: 2.0.0\n")
    expect([...m.entries()]).toEqual([
      ['@a/b', '1.0.0'],
      ['plain', '2.0.0'],
    ])
  })

  it('注释与空行不算条目', () => {
    const m = parseDeclaredCatalog('catalog:\n  # 注释\n\n  a: 1.0.0\n')
    expect([...m.keys()]).toEqual(['a'])
  })

  it('没有 catalog 段时返回空', () => {
    expect(parseDeclaredCatalog('packages:\n  - "apps/*"\n').size).toBe(0)
  })
})

describe('parseLockedCatalog', () => {
  it('从 `catalogs.default` 下取 specifier / version', () => {
    const m = parseLockedCatalog(
      "catalogs:\n  default:\n    '@a/b':\n      specifier: 1.0.0\n      version: 1.0.0\n",
    )
    expect(m.get('@a/b')).toEqual({ specifier: '1.0.0', version: '1.0.0' })
  })

  it('两段式锁文件里只认第二段（第一段是根桩）', () => {
    // 模拟：第一段有个同名但内容不同的 catalogs，第二段才是真的
    const text = [
      'catalogs:',
      '  default:',
      '    a:',
      '      specifier: 0.0.1',
      '      version: 0.0.1',
      'packages:',
      '  x: 1',
      'catalogs:',
      '  default:',
      '    a:',
      '      specifier: 9.9.9',
      '      version: 9.9.9',
      '',
    ].join('\n')
    expect(parseLockedCatalog(text).get('a')?.version).toBe('9.9.9')
  })
})

describe('parseLockedOverrides', () => {
  it('从顶层 overrides: 取包名到覆盖值，剥引号', () => {
    const m = parseLockedOverrides(
      "catalogs:\n  default:\n    a:\n      specifier: 1.0.0\n      version: 1.0.0\noverrides:\n  typescript: npm:typescript-native-bridge@6.0.3\n  'quoted': 2.0.0\n",
    )
    expect([...m.entries()]).toEqual([
      ['typescript', 'npm:typescript-native-bridge@6.0.3'],
      ['quoted', '2.0.0'],
    ])
  })

  it('inline 嵌套对象值跳过（不是可比的版本值）', () => {
    const m = parseLockedOverrides('overrides:\n  a: 1.0.0\n  b: {x: 2}\n  c:\n    d: 3\n')
    expect([...m.entries()]).toEqual([['a', '1.0.0']])
  })

  it('没有 overrides: 段时返回空', () => {
    expect(parseLockedOverrides('catalogs:\n  default:\n    a: {}\n').size).toBe(0)
  })
})

describe('parseDeclaredOverrides', () => {
  it('从 workspace yaml 顶层 overrides: 取包名到覆盖值，并跳过 inline 对象', () => {
    const m = parseDeclaredOverrides(
      "overrides:\n  'typescript': npm:typescript-native-bridge@6.0.3\n  b: {x: 1}\ncatalog:\n  a: 1.0.0\n",
    )
    expect([...m.entries()]).toEqual([['typescript', 'npm:typescript-native-bridge@6.0.3']])
  })

  it('没有 overrides: 段时返回空', () => {
    expect(parseDeclaredOverrides('catalog:\n  a: 1.0.0\n').size).toBe(0)
  })
})

describe('isExactVersion', () => {
  it('精确版本为真，范围写法为假', () => {
    expect(isExactVersion('1.2.3')).toBe(true)
    expect(isExactVersion('1.2.3-beta.1')).toBe(true)
    for (const r of ['^1.2.3', '~1.2.3', '>=1.0.0', '<2', '1.x', '*', '1 || 2'])
      expect(isExactVersion(r), r).toBe(false)
  })
})

describe('compareCatalogs（纯函数）', () => {
  const ws = 'catalog:\n  a: 1.0.0\n  b: 2.0.0\n'
  const lockOk = [
    'catalogs:',
    '  default:',
    '    a:',
    '      specifier: 1.0.0',
    '      version: 1.0.0',
    '    b:',
    '      specifier: 2.0.0',
    '      version: 2.0.0',
    '',
  ].join('\n')

  it('一致时没有发现', () => {
    expect(compareCatalogs(ws, lockOk)).toEqual([])
  })

  it('声明改了、锁文件没跟上 ⇒ 报出是哪一条（这正是 CI 只报「lockfile 不是最新」时缺的信息）', () => {
    const stale = lockOk
      .replace('specifier: 1.0.0', 'specifier: 0.9.0')
      .replace('version: 1.0.0', 'version: 0.9.0')
    const f = compareCatalogs(ws, stale)
    expect(f.map((x) => x.rule)).toEqual(['catalog-lockstep', 'catalog-lockstep'])
    expect(f[0]!.detail).toContain('`a`')
  })

  it('锁文件里有、catalog 删了 ⇒ 也报', () => {
    const extra = `${lockOk}    c:\n      specifier: 3.0.0\n      version: 3.0.0\n`
    expect(compareCatalogs(ws, extra).some((f) => f.detail.includes('`c`'))).toBe(true)
  })

  it('范围写法不做版本比对（否则必误报）', () => {
    const ranged = 'catalog:\n  a: ^1.0.0\n'
    const lock = 'catalogs:\n  default:\n    a:\n      specifier: ^1.0.0\n      version: 1.4.2\n'
    expect(compareCatalogs(ranged, lock)).toEqual([])
  })

  it('catalog 条目被同名 override 覆盖（pnpm 不写 catalogs: 段）⇒ 视为已锁定，绿', () => {
    // 的 typescript（TNB 转正）就是这个形态：catalog 里有，锁文件
    // catalogs: 段没有、overrides: 段有同名同值条目。旧判据在这里误报「锁文件里没有」。
    const ws2 =
      'overrides:\n  typescript: npm:typescript-native-bridge@6.0.3\ncatalog:\n  a: 1.0.0\n  typescript: npm:typescript-native-bridge@6.0.3\n'
    const lock = [
      'catalogs:',
      '  default:',
      '    a:',
      '      specifier: 1.0.0',
      '      version: 1.0.0',
      'overrides:',
      '  typescript: npm:typescript-native-bridge@6.0.3',
      '',
    ].join('\n')
    expect(compareCatalogs(ws2, lock)).toEqual([])
  })

  it('同名 override 的值与 catalog 声明不一致 ⇒ 仍判红（override 不豁免锁步比对）', () => {
    // workspace 的 override 与锁文件一致（两侧对称绿），但 catalog 声明比它们新 ⇒ 只报 catalog 那条
    const ws2 =
      'overrides:\n  typescript: npm:typescript-native-bridge@5.9.0\ncatalog:\n  a: 1.0.0\n  typescript: npm:typescript-native-bridge@6.0.3\n'
    const stale = [
      'catalogs:',
      '  default:',
      '    a:',
      '      specifier: 1.0.0',
      '      version: 1.0.0',
      'overrides:',
      '  typescript: npm:typescript-native-bridge@5.9.0',
      '',
    ].join('\n')
    const f = compareCatalogs(ws2, stale)
    expect(f.map((x) => x.rule)).toEqual(['catalog-lockstep'])
    expect(f[0]!.detail).toContain('`typescript`')
    expect(f[0]!.detail).toContain('同名 override')
  })

  it('catalog 声明是范围时，同名 override 值不同也跳过比对（否则必误报）', () => {
    // catalog 声明 ^2.0.0，override 是 npm: 别名；两者本来就不该相等
    const ws2 = 'overrides:\n  r: npm:r@2.3.0\ncatalog:\n  a: 1.0.0\n  r: ^2.0.0\n'
    const lock = [
      'catalogs:',
      '  default:',
      '    a:',
      '      specifier: 1.0.0',
      '      version: 1.0.0',
      'overrides:',
      '  r: npm:r@2.3.0',
      '',
    ].join('\n')
    expect(compareCatalogs(ws2, lock)).toEqual([])
  })

  it('catalog 条目在 catalogs: 与 overrides: 两处都有且值不同 ⇒ 以 catalogs: 为准（既有口径）', () => {
    const ws2 = 'overrides:\n  a: 2.0.0\ncatalog:\n  a: 1.0.0\n'
    const lock = [
      'catalogs:',
      '  default:',
      '    a:',
      '      specifier: 1.0.0',
      '      version: 1.0.0',
      'overrides:',
      '  a: 2.0.0',
      '',
    ].join('\n')
    expect(compareCatalogs(ws2, lock)).toEqual([])
  })

  it('inline 嵌套对象值两侧都跳过比对（不是版本值）', () => {
    const ws2 = 'overrides:\n  b: {x: 1}\ncatalog:\n  a: 1.0.0\n'
    const lock = [
      'catalogs:',
      '  default:',
      '    a:',
      '      specifier: 1.0.0',
      '      version: 1.0.0',
      'overrides:',
      '  b: {x: 2}',
      '',
    ].join('\n')
    expect(compareCatalogs(ws2, lock)).toEqual([])
  })

  it('workspace overrides 改了、锁文件没跟上 ⇒ 报 overrides-lockstep（值不同）', () => {
    const ws2 = 'overrides:\n  x: 1.0.0\ncatalog:\n  a: 1.0.0\n'
    const lock = [
      'catalogs:',
      '  default:',
      '    a:',
      '      specifier: 1.0.0',
      '      version: 1.0.0',
      'overrides:',
      '  x: 0.9.0',
      '',
    ].join('\n')
    const f = compareCatalogs(ws2, lock)
    expect(f.map((x) => x.rule)).toEqual(['overrides-lockstep'])
    expect(f[0]!.detail).toContain('`x`')
    expect(f[0]!.detail).toContain('1.0.0')
    expect(f[0]!.detail).toContain('0.9.0')
  })

  it('workspace 新增 override 但锁文件没有 ⇒ 报 overrides-lockstep（少值）', () => {
    const ws2 = 'overrides:\n  x: 1.0.0\ncatalog:\n  a: 1.0.0\n'
    const lock = 'catalogs:\n  default:\n    a:\n      specifier: 1.0.0\n      version: 1.0.0\n'
    const f = compareCatalogs(ws2, lock)
    expect(f.map((x) => x.rule)).toEqual(['overrides-lockstep'])
    expect(f[0]!.detail).toContain('锁文件 overrides 里没有')
  })

  it('锁文件 override 还在但 workspace 已删 ⇒ 报 overrides-lockstep（多值）', () => {
    const ws2 = 'catalog:\n  a: 1.0.0\n'
    const lock = [
      'catalogs:',
      '  default:',
      '    a:',
      '      specifier: 1.0.0',
      '      version: 1.0.0',
      'overrides:',
      '  x: 1.0.0',
      '',
    ].join('\n')
    const f = compareCatalogs(ws2, lock)
    expect(f.map((x) => x.rule)).toEqual(['overrides-lockstep'])
    expect(f[0]!.detail).toContain('workspace overrides 已删')
  })

  it('catalog 条目既不在 catalogs: 也不在 overrides: ⇒ 仍判红（覆盖不是豁免）', () => {
    const ws2 = 'catalog:\n  a: 1.0.0\n  typescript: npm:typescript-native-bridge@6.0.3\n'
    const lockAOnly = [
      'catalogs:',
      '  default:',
      '    a:',
      '      specifier: 1.0.0',
      '      version: 1.0.0',
      '',
    ].join('\n')
    const f = compareCatalogs(ws2, lockAOnly)
    expect(f.map((x) => x.rule)).toEqual(['catalog-lockstep'])
    expect(f[0]!.detail).toContain('`typescript`')
    expect(f[0]!.detail).toContain('锁文件里没有')
  })

  it('解析不出来时按前置条件报错，不静默通过', () => {
    expect(compareCatalogs('packages:\n  - x\n', lockOk).map((f) => f.rule)).toEqual([
      'precondition',
    ])
    expect(compareCatalogs(ws, 'packages:\n  - x\n').map((f) => f.rule)).toEqual(['precondition'])
  })
})

describe('parseOverrideSelector', () => {
  it('拆出 name@range；裸名 / parent>child 不算 selector', () => {
    expect(parseOverrideSelector('@babel/core@^7')).toEqual({ name: '@babel/core', range: '^7' })
    expect(parseOverrideSelector('brace-expansion@^1')).toEqual({
      name: 'brace-expansion',
      range: '^1',
    })
    expect(parseOverrideSelector('glob@10.2.6')).toEqual({ name: 'glob', range: '10.2.6' })
    expect(parseOverrideSelector('@babel/core')).toBeNull()
    expect(parseOverrideSelector('axios')).toBeNull()
    expect(parseOverrideSelector('follow-redirects>debug')).toBeNull()
  })
})

describe('satisfiesRange（selector 实际用到的语法子集）', () => {
  it('caret / 并列比较 / 精确版本 / 不认识的写法', () => {
    expect(satisfiesRange('7.29.17', '^7')).toBe(true)
    expect(satisfiesRange('8.1.5', '^7')).toBe(false)
    expect(satisfiesRange('11.0.10', '>=11.0.0 <12')).toBe(true)
    expect(satisfiesRange('12.0.0', '>=11.0.0 <12')).toBe(false)
    expect(satisfiesRange('10.5.0', '10.5.0')).toBe(true)
    expect(satisfiesRange('10.5.0', '10.2.6')).toBe(false)
    expect(satisfiesRange('7.29.17', '^7 || ^8')).toBe(true)
    // semver 的范围默认不匹配 prerelease（范围自身没带 prerelease 时）
    expect(satisfiesRange('7.29.17-beta.1', '^7')).toBe(false)
    // 不支持 `1.x` 这类前缀写法：返回 null（调用方按「无法证明被覆盖」保守处理）
    expect(satisfiesRange('7.29.17', '1.x')).toBeNull()
  })
})

describe('compareCatalogs：scoped override（`pkg@range` selector）', () => {
  const wsScoped =
    "overrides:\n  '@babel/core@^7': 7.29.17\ncatalog:\n  a: 1.0.0\n  '@babel/core': 7.29.17\n"

  /**
   * 合成锁文件：`catalogs:` 里只有 a（`@babel/core` 被 scoped override 挤掉），
   * `packages:` 里按给定版本造出解析记录。
   */
  function lockWithBabel(versions: string[]): string {
    return [
      'catalogs:',
      '  default:',
      '    a:',
      '      specifier: 1.0.0',
      '      version: 1.0.0',
      'overrides:',
      "  '@babel/core@^7': 7.29.17",
      'packages:',
      ...versions.flatMap((v) => [
        `  '@babel/core@${v}':`,
        '    resolution: {integrity: sha512-x}',
      ]),
      '',
    ].join('\n')
  }

  it('scoped override + catalog 共存：直接声明者 7.29.17、^8 声明者 8.1.5 ⇒ 绿', () => {
    // 的 weapp-vite 接入就是这个形态：catalog 里 `@babel/core: 7.29.17`，
    // override 用 `@babel/core@^7` 只钉 Babel 7 链，weapp-vite 的 ^8 解析出 8.1.5 不受影响。
    // 旧判据按同名匹配 ⇒ 误报「catalog 声明了 @babel/core 但锁文件里没有」。
    expect(compareCatalogs(wsScoped, lockWithBabel(['7.29.17', '8.1.5']))).toEqual([])
  })

  it('scoped override 与裸 override 并存：裸名照旧比对，不重复报', () => {
    const ws2 = "overrides:\n  foo: 2.0.0\n  'foo@^1': 1.5.0\ncatalog:\n  a: 1.0.0\n  foo: 2.0.0\n"
    const lock = [
      'catalogs:',
      '  default:',
      '    a:',
      '      specifier: 1.0.0',
      '      version: 1.0.0',
      'overrides:',
      '  foo: 2.0.0',
      "  'foo@^1': 1.5.0",
      'packages:',
      '  foo@2.0.0:',
      '    resolution: {integrity: sha512-x}',
      '  foo@1.5.0:',
      '    resolution: {integrity: sha512-y}',
      '',
    ].join('\n')
    expect(compareCatalogs(ws2, lock)).toEqual([])
  })

  it('scoped range 覆盖 catalog 声明值但 override 值不同 ⇒ 红（直接声明者会被降级）', () => {
    const ws2 =
      "overrides:\n  '@babel/core@^7': 7.28.6\ncatalog:\n  a: 1.0.0\n  '@babel/core': 7.29.17\n"
    const lock = [
      'catalogs:',
      '  default:',
      '    a:',
      '      specifier: 1.0.0',
      '      version: 1.0.0',
      'overrides:',
      "  '@babel/core@^7': 7.28.6",
      'packages:',
      "  '@babel/core@7.28.6':",
      '    resolution: {integrity: sha512-x}',
      "  '@babel/core@8.1.5':",
      '    resolution: {integrity: sha512-y}',
      '',
    ].join('\n')
    const f = compareCatalogs(ws2, lock)
    expect(f.map((x) => x.rule)).toEqual(['catalog-lockstep'])
    expect(f[0]!.detail).toContain('`@babel/core`')
    expect(f[0]!.detail).toContain('直接声明者钉到 7.28.6')
  })

  it('解析版本落在 scoped range 内却不等于 override 值 ⇒ 红（override 未生效）', () => {
    const f = compareCatalogs(wsScoped, lockWithBabel(['7.28.6', '8.1.5']))
    expect(f.map((x) => x.rule)).toEqual(['catalog-lockstep'])
    expect(f[0]!.detail).toContain('7.28.6')
    expect(f[0]!.detail).toContain('override 未生效')
  })
})

describe('collectFindings（比对 HEAD 里那一对）', () => {
  it('hEAD 里的 catalog 与锁文件锁步', () => {
    expect(collectFindings(ROOT).map((f) => `${f.rule} :: ${f.detail}`)).toEqual([])
  })

  it('hEAD 里那一对是**两段式锁文件**也能解析（只认第二段的 catalogs）', () => {
    const lock = readHeadBlob('pnpm-lock.yaml', ROOT)!
    const declared = parseDeclaredCatalog(readHeadBlob('pnpm-workspace.yaml', ROOT)!)
    const locked = parseLockedCatalog(lock)
    const overrides = parseLockedOverrides(lock)
    expect(declared.size).toBeGreaterThan(100)
    // 被 override 覆盖的条目按 pnpm 的锁文件形态**不在** catalogs: 段，
    // 所以不变量是「每个声明都能在 catalogs:、overrides:（裸名或 `name@range` selector）里找到」
    const overridden = new Set(
      [...overrides.keys()].map((k) => parseOverrideSelector(k)?.name ?? k),
    )
    expect([...declared.keys()].filter((k) => !locked.has(k) && !overridden.has(k))).toEqual([])
    expect(locked.size).toBeGreaterThan(100)
  })

  it('读不到 HEAD 时按前置条件报错（不是静默通过）', () => {
    // 必须用**仓库之外**的目录：`git show` 会向上找仓库根，传仓内子目录照样读得到
    // （那是好行为 —— 门禁对 cwd 不敏感）。第一次拿 `apps/docs` 当反例，测试就假失败了。
    expect(collectFindings(tmpdir()).map((f) => f.rule)).toContain('precondition')
  })
})

describe('collectWorktreeFindings（deps verify 用的工作区那一对）', () => {
  const WORKSPACE = 'catalog:\n  foo: 1.0.0\n'
  const LOCK = [
    "lockfileVersion: '9.0'",
    'catalogs:',
    '  default:',
    '    foo:',
    '      specifier: 1.0.0',
    '      version: 1.0.0',
    'packages:',
    '  foo@1.0.0:',
    '    resolution: {integrity: sha512-x}',
    '',
  ].join('\n')

  function withFixture(run: (dir: string) => void): void {
    const dir = mkdtempSync(path.join(tmpdir(), 'walnut-catalog-lockstep-'))
    try {
      writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), WORKSPACE, 'utf8')
      writeFileSync(path.join(dir, 'pnpm-lock.yaml'), LOCK, 'utf8')
      run(dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it('工作区一致 → 零发现；读工作区字节的函数与直接文件一致', () => {
    withFixture((dir) => {
      expect(readWorktreeBlob('pnpm-workspace.yaml', dir)).toBe(WORKSPACE)
      expect(collectWorktreeFindings(dir)).toEqual([])
    })
  })

  it('只改工作区 catalog、lock 未跟 → 红（即使 HEAD 对不上也无关：这个目录不是 git 仓库）', () => {
    withFixture((dir) => {
      writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'catalog:\n  foo: 1.0.1\n', 'utf8')
      const ruleSet = new Set(collectWorktreeFindings(dir).map((finding) => finding.rule))
      expect(ruleSet).toEqual(new Set(['catalog-lockstep']))
    })
  })

  it('缺工作区文件 → precondition（不是静默通过）', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'walnut-catalog-lockstep-'))
    try {
      expect(collectWorktreeFindings(dir).map((finding) => finding.rule)).toEqual(['precondition'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('`main(["--worktree"])` 走工作区模式；未知参数按前置条件拒绝', () => {
    withFixture((dir) => {
      expect(() => main(['--worktree'], dir)).not.toThrow()
      writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'catalog:\n  foo: 1.0.1\n', 'utf8')
      expect(() => main(['--worktree'], dir)).toThrow()
      expect(() => main(['--nope'], dir)).toThrow()
    })
  })
})

/**
 * 前端循环依赖门禁的纯逻辑用例。
 *
 * 这张图的价值全在判据上，所以用例钉三件事：
 * ① **解析面**：`@/*` / `~/*` / workspace 子路径 / `.vue` / `.d.ts` / 资源各自落到哪一侧；
 * ② **边的分类**：type-only 与 lazy 不进运行时图，eager glob 的 value 边照常参与判定
 *    （`viaGlob` 只标来源；glob 的否定模式按 Vite 语义做减法）；
 * ③ **基线比对**：新增 SCC / 新增互引对必须红，减少只提示 —— 两个方向都要有负对照。
 */
import type { CycleAnalysis, FileScan, ResolvedEdge, SourceFs } from '../check-cycles.ts'
import { describe, expect, it } from 'vitest'

import {
  analyzeScans,
  BASELINE_MUTUAL_PAIRS,
  BASELINE_RUNTIME_SCCS,
  compareWithBaseline,
  expandGlob,
  mutualPairsOf,
  resolveSpecifier,
  scanFile,
} from '../check-cycles.ts'

/** 内存文件系统：键是仓库相对路径（正斜杠） */
function memoryFs(files: Record<string, string>): SourceFs {
  const entries = new Map(Object.entries(files))
  return {
    isFile: (rel) => entries.has(rel),
    readFile: (rel) => {
      const text = entries.get(rel)
      if (text === undefined) throw new Error(`fixture 里没有 ${rel}`)
      return text
    },
    listFiles: (rootRel) =>
      [...entries.keys()].filter((file) => file.startsWith(`${rootRel}/`)).sort(),
  }
}

function scan(file: string, code: string, fs: SourceFs): FileScan {
  return scanFile(file, code, fs)
}

describe('resolveSpecifier —— 说明符落到哪一侧', () => {
  const fs = memoryFs({
    'apps/admin/src/hooks/useA.ts': '',
    'apps/admin/src/views/Home/index.vue': '',
    'apps/admin/types/env.d.ts': '',
    'packages/platform-web/client/src/browser/shared.ts': '',
  })

  it('`@/*` / `~/*` / 目录 index / workspace 子路径都能解析', () => {
    expect(resolveSpecifier('apps/admin/src/x.ts', '@/hooks/useA', fs)).toBe(
      'apps/admin/src/hooks/useA.ts',
    )
    expect(resolveSpecifier('apps/admin/src/x.ts', '@/views/Home', fs)).toBe(
      'apps/admin/src/views/Home/index.vue',
    )
    expect(resolveSpecifier('apps/admin/src/x.ts', '@walnut/client/browser/shared', fs)).toBe(
      'packages/platform-web/client/src/browser/shared.ts',
    )
  })

  it('`.d.ts` / 第三方 / 资源按 external 处理（声明文件没有运行时边）', () => {
    expect(resolveSpecifier('apps/admin/src/x.ts', '~/env', fs)).toBe('external')
    expect(resolveSpecifier('apps/admin/src/x.ts', 'vue', fs)).toBe('external')
    expect(resolveSpecifier('apps/admin/src/x.ts', 'node:path', fs)).toBe('external')
    expect(resolveSpecifier('apps/admin/src/x.ts', './style.css', fs)).toBe('external')
    expect(resolveSpecifier('apps/admin/src/x.ts', './logo.svg?url', fs)).toBe('external')
  })

  it('看着像本地模块却找不到 ⇒ unresolved（要进输出，但不判红）', () => {
    expect(resolveSpecifier('apps/admin/src/x.ts', '@/missing', fs)).toBe('unresolved')
    expect(resolveSpecifier('apps/admin/src/x.ts', './missing', fs)).toBe('unresolved')
  })
})

describe('scanFile —— import 抽取与边分类', () => {
  const fs = memoryFs({
    'apps/admin/src/a.ts': '',
    'apps/admin/src/types.ts': '',
    'apps/admin/src/re-export.ts': '',
    'apps/admin/src/lazy.ts': '',
    'apps/admin/src/views/Lazy.vue': '',
    'apps/admin/src/eager/Eager.vue': '',
  })

  it('type-only / value / lazy 三种边各归各位', () => {
    const result = scan(
      'apps/admin/src/main.ts',
      [
        "import type { T } from './types'",
        "import { a } from './a'",
        "export type { U } from './types'",
        "export * from './re-export'",
        "const lazy = () => import('./lazy')",
      ].join('\n'),
      fs,
    )
    const kinds = Object.fromEntries(result.edges.map((e) => [e.to.split('/').pop(), e.kind]))
    expect(kinds['types.ts']).toBe('type-only')
    expect(kinds['a.ts']).toBe('value')
    expect(kinds['re-export.ts']).toBe('value')
    expect(kinds['lazy.ts']).toBe('lazy')
  })

  it('import.meta.glob：eager 是 value，非 eager 是 lazy；两者都标 viaGlob', () => {
    const fsWithViews = memoryFs({
      'apps/admin/src/views/Lazy.vue': '',
      'apps/admin/src/eager/Eager.vue': '',
    })
    const result = scan(
      'apps/admin/src/glob.ts',
      [
        "import.meta.glob('./views/*.vue')",
        "import.meta.glob('./eager/*.vue', { eager: true })",
      ].join('\n'),
      fsWithViews,
    )
    const lazy = result.edges.find((e) => e.to.endsWith('Lazy.vue'))
    const eager = result.edges.find((e) => e.to.endsWith('Eager.vue'))
    expect(lazy).toEqual(expect.objectContaining({ kind: 'lazy', viaGlob: true }))
    expect(eager).toEqual(expect.objectContaining({ kind: 'value', viaGlob: true }))
  })

  it('glob 数组里的否定模式从展开结果里减掉（`!./index.vue` 排除自身）', () => {
    const fsWithViews = memoryFs({
      'apps/admin/src/views/index.vue': '',
      'apps/admin/src/views/a.vue': '',
    })
    const result = scan(
      'apps/admin/src/views/index.vue',
      [
        '<script setup lang="ts">',
        "import.meta.glob(['./*.vue', '!./index.vue'], { eager: true })",
        '</script>',
      ].join('\n'),
      fsWithViews,
    )
    expect(result.edges.map((e) => e.to)).toEqual(['apps/admin/src/views/a.vue'])
  })

  it('同一对文件重复导入时：value 压过 type-only；手写边压过 glob 边', () => {
    const fsWithViews = memoryFs({ 'apps/admin/src/a.ts': '' })
    const result = scan(
      'apps/admin/src/main.ts',
      [
        "import type { A } from './a'",
        "import { a } from './a'",
        "import.meta.glob('./a.ts', { eager: true })",
      ].join('\n'),
      fsWithViews,
    )
    expect(result.edges).toEqual([{ to: 'apps/admin/src/a.ts', kind: 'value', viaGlob: false }])
  })

  it('.vue 只解析 <script> 块，模板里的 import 字样不算边', () => {
    const fsVue = memoryFs({
      'apps/admin/src/a.ts': '',
      'apps/admin/src/types.ts': '',
      'apps/admin/src/fake.ts': '',
    })
    const sfc = [
      '<template><div>import "./fake"</div></template>',
      '<script setup lang="ts">',
      "import { a } from '@/a'",
      "import type { T } from '@/types'",
      '</script>',
    ].join('\n')
    const result = scan('apps/admin/src/App.vue', sfc, fsVue)
    const targets = result.edges.map((e) => e.to)
    expect(targets).toContain('apps/admin/src/a.ts')
    expect(targets).toContain('apps/admin/src/types.ts')
    expect(targets).not.toContain('apps/admin/src/fake.ts')
  })
})

describe('expandGlob —— 模式匹配', () => {
  const fs = memoryFs({
    'apps/admin/src/views/a.vue': '',
    'apps/admin/src/views/b.vue': '',
    'apps/admin/src/views/nested/c.vue': '',
    'apps/admin/src/views/note.md': '',
  })

  it('`*` 只跨一段，`**` 可跨目录', () => {
    expect(expandGlob('apps/admin/src/x.ts', './views/*.vue', fs)).toEqual([
      'apps/admin/src/views/a.vue',
      'apps/admin/src/views/b.vue',
    ])
    expect(expandGlob('apps/admin/src/x.ts', './views/**/*.vue', fs)).toEqual([
      'apps/admin/src/views/a.vue',
      'apps/admin/src/views/b.vue',
      'apps/admin/src/views/nested/c.vue',
    ])
  })

  it('`@/` 基址是 apps/admin/src；无通配符时按单文件解析', () => {
    expect(expandGlob('apps/admin/src/x.ts', '@/views/a.vue', fs)).toEqual([
      'apps/admin/src/views/a.vue',
    ])
  })
})

/** 直接构造一条边（用例只关心分类，不关心说明符） */
function edge(to: string, kind: ResolvedEdge['kind'], viaGlob = false): ResolvedEdge {
  return { to, kind, viaGlob }
}

function graph(entries: Record<string, ResolvedEdge[]>): FileScan[] {
  return Object.entries(entries).map(([file, edges]) => ({ file, edges, unresolved: [] }))
}

describe('analyzeScans / mutualPairsOf —— 运行时环看全部 value 静态边（含 eager glob）', () => {
  it('双向 value import ⇒ 1 个 SCC + 1 对互引', () => {
    const scans = graph({
      'a.ts': [edge('b.ts', 'value')],
      'b.ts': [edge('a.ts', 'value')],
    })
    const analysis = analyzeScans(scans)
    expect(analysis.runtimeSccs).toHaveLength(1)
    expect(analysis.mutualPairs).toEqual(['a.ts|b.ts'])
    expect(mutualPairsOf(scans)).toEqual(['a.ts|b.ts'])
  })

  it('只有 lazy / type-only 的双向边 ⇒ 0 个运行时 SCC，但进「可见性」统计', () => {
    const lazy = analyzeScans(
      graph({
        'a.ts': [edge('b.ts', 'lazy')],
        'b.ts': [edge('a.ts', 'lazy')],
      }),
    )
    expect(lazy.runtimeSccs).toEqual([])
    expect(lazy.mutualPairs).toEqual([])
    expect(lazy.harmless.sccCount).toBe(1)
    expect(lazy.harmless.samples[0]).toEqual(
      expect.objectContaining({ kind: 'lazy', cycle: ['a.ts', 'b.ts', 'a.ts'] }),
    )

    const typeOnly = analyzeScans(
      graph({
        'a.ts': [edge('b.ts', 'type-only')],
        'b.ts': [edge('a.ts', 'type-only')],
      }),
    )
    expect(typeOnly.runtimeSccs).toEqual([])
    expect(typeOnly.harmless.samples[0]?.kind).toBe('type-only')
  })

  it('eager glob 组成的双向边算运行时环 + 互引对（glob 边纳入判定）', () => {
    const analysis = analyzeScans(
      graph({
        'a.vue': [edge('b.vue', 'value', true)],
        'b.vue': [edge('a.vue', 'value', true)],
      }),
    )
    expect(analysis.runtimeSccs).toHaveLength(1)
    expect(analysis.mutualPairs).toEqual(['a.vue|b.vue'])
    expect(analysis.counts.glob).toBe(2)
    expect(analysis.counts.globValue).toBe(2)
    expect(analysis.harmless.sccCount).toBe(0)
  })

  it('自环（value）算一个运行时 SCC', () => {
    const analysis = analyzeScans(graph({ 'a.ts': [edge('a.ts', 'value')] }))
    expect(analysis.runtimeSccs).toHaveLength(1)
    expect(analysis.runtimeSccs[0]?.cycle).toEqual(['a.ts', 'a.ts'])
  })

  it('eager glob 的自环（`glob("./*.vue")` 把自己也算进去）算运行时 SCC', () => {
    const analysis = analyzeScans(
      graph({ 'views/index.vue': [edge('views/index.vue', 'value', true)] }),
    )
    expect(analysis.runtimeSccs).toHaveLength(1)
    expect(analysis.runtimeSccs[0]?.cycle).toEqual(['views/index.vue', 'views/index.vue'])
    expect(analysis.counts.globValue).toBe(1)
    expect(analysis.harmless.sccCount).toBe(0)
  })
})

/** 只给比对用的最小 Analysis（SCC 的成员内容不影响比对口径） */
function analysisOf(sccCount: number, pairs: readonly string[]): CycleAnalysis {
  return {
    files: 1,
    counts: { value: 0, typeOnly: 0, lazy: 0, glob: 0, globValue: 0, unresolved: 0 },
    runtimeSccs: Array.from({ length: sccCount }, (_, i) => ({
      nodes: [`n${i}.ts`],
      cycle: [`n${i}.ts`, `n${i}.ts`],
    })),
    mutualPairs: [...pairs].sort(),
    harmless: { sccCount: 0, lazyOnly: 0, typeOnlyOnly: 0, samples: [] },
  }
}

describe('compareWithBaseline —— 新增红、减少只提示', () => {
  it('基线本身是良构的（1 对、canonical、无重复、落在扫描面内）', () => {
    expect(BASELINE_RUNTIME_SCCS).toBe(1)
    expect(BASELINE_MUTUAL_PAIRS).toHaveLength(1)
    expect(new Set(BASELINE_MUTUAL_PAIRS).size).toBe(1)
    for (const pair of BASELINE_MUTUAL_PAIRS) {
      const [a, b] = pair.split('|')
      expect(a).toBeDefined()
      expect(b).toBeDefined()
      expect(a!.startsWith('apps/admin/src/')).toBe(true)
      expect(b!.startsWith('apps/admin/src/')).toBe(true)
      expect(a! < b!).toBe(true)
    }
  })

  it('等于基线 ⇒ 无违规、无提示', () => {
    const comparison = compareWithBaseline(analysisOf(BASELINE_RUNTIME_SCCS, BASELINE_MUTUAL_PAIRS))
    expect(comparison).toEqual({ violations: [], warnings: [] })
  })

  it('新增互引对 ⇒ 红（即使 SCC 数没变）', () => {
    const comparison = compareWithBaseline(
      analysisOf(BASELINE_RUNTIME_SCCS, [
        ...BASELINE_MUTUAL_PAIRS,
        'apps/admin/src/x.ts|apps/admin/src/y.ts',
      ]),
    )
    expect(comparison.violations).toHaveLength(1)
    expect(comparison.violations[0]).toContain('新增互引对')
    expect(comparison.violations[0]).toContain('apps/admin/src/x.ts ↔ apps/admin/src/y.ts')
  })

  it('新增 SCC ⇒ 红', () => {
    const comparison = compareWithBaseline(
      analysisOf(BASELINE_RUNTIME_SCCS + 1, BASELINE_MUTUAL_PAIRS),
    )
    expect(comparison.violations).toHaveLength(1)
    expect(comparison.violations[0]).toContain('运行时 SCC')
  })

  it('减少 ⇒ 只提示更新基线（不判红）', () => {
    const comparison = compareWithBaseline(
      analysisOf(BASELINE_RUNTIME_SCCS - 1, BASELINE_MUTUAL_PAIRS.slice(1)),
    )
    expect(comparison.violations).toEqual([])
    expect(comparison.warnings).toHaveLength(2)
    expect(comparison.warnings.join('\n')).toContain('同步更新')
    expect(comparison.warnings.join('\n')).toContain('删掉它')
  })
})

/**
 * CJS 产物形状门禁（tsdown 接管打包之后新增）。
 *
 * 守两件**打包器特有的**静默失败：
 * ① `default` 导出变形 —— CJS 里 `export { default as foo }` 不会 unwrap，消费者拿到的是
 *    `{ default: foo }`；本仓公共模块禁止 default 导出（`src/index.ts` 的 barrel 也只做具名再导出）。
 * ② barrel 漏跑 —— `scripts/build-barrel.ts` 覆盖 `dist/index.cjs`；它没跑时 index 只剩
 *    tsdown 自己 bundle 的那一份，键集会变。
 * ③ barrel **偏离公共 API** —— CJS 面是「对每个子模块通配聚合」生成的，天然是子模块并集的
 *    超集；只比「并集」抓不到「`src/index.ts` 少导出 / 多导出」。M4 起再加一条：产物 index 的
 *    键集必须**等于 `src/index.ts` 的运行时导出集**（选择性 barrel 才是公共 API）。
 *
 * 读的是**真实产物**。构建由 turbo 图保证：本包 `turbo.json` 给 `test` 配了
 * `dependsOn: ["^build", "build"]`，`turbo run test` 会先构建本包再跑用例。
 * 不把 `pnpm run build` 写进 `test` 脚本：tsdown 的 clean 会清空 dist，测试侧重建会与
 * 并行读 dist 的消费者（apps/e2e 经 createRequire 读 dist/index.cjs）竞态；直接跑
 * `vitest run` 时需先 `pnpm --filter @walnut/contract build`。
 */
import { existsSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const require_ = createRequire(import.meta.url)
const distDir = join(import.meta.dirname, '..', 'dist')

/**
 * 纯类型模块：`src` 里只有 `interface` / `type`，CJS 产物只有 `__esModule` 标记、没有运行时键。
 * 这张名单同时被下面的「空产物名单必须恰好等于它」钉住 —— 新增一个空模块会立刻变红，
 * 不让它静默混进「允许为空」的豁免里。
 */
const TYPE_ONLY_MODULES = ['response', 'token'] as const

describe('dist 产物形状（CJS）', () => {
  it('dist 存在（前置条件：build 已跑）', () => {
    expect(existsSync(distDir), 'dist 不存在：先跑 pnpm --filter @walnut/contract build').toBe(true)
  })

  it('每个 dist/*.cjs 都有具名导出，且不含 default（禁止 default 导出的契约）', () => {
    const files = readdirSync(distDir).filter((f) => f.endsWith('.cjs'))
    expect(files.length, 'dist 里没有任何 .cjs 产物').toBeGreaterThan(0)

    for (const file of files) {
      const mod = require_(join(distDir, file)) as Record<string, unknown>
      // 纯类型模块例外（名单与依据见下方那条用例）
      if (
        !TYPE_ONLY_MODULES.includes(
          file.slice(0, -'.cjs'.length) as (typeof TYPE_ONLY_MODULES)[number],
        )
      )
        expect(Object.keys(mod).length, `${file} 没有任何导出`).toBeGreaterThan(0)
      expect(
        Object.hasOwn(mod, 'default'),
        `${file} 出现了 default 导出（tsdown 的 export { default as x } 不会 unwrap）`,
      ).toBe(false)
    }
  })

  it('空产物名单恰好是纯类型模块（新增空模块必须显式登记）', () => {
    const files = readdirSync(distDir).filter((f) => f.endsWith('.cjs'))
    const empty = files
      .filter((file) => Object.keys(require_(join(distDir, file)) as object).length === 0)
      .map((file) => file.slice(0, -'.cjs'.length))
      .sort()
    expect(empty).toEqual([...TYPE_ONLY_MODULES].sort())
  })

  it('index.cjs 的键集 = 所有子模块键集的并集（barrel 语义，键不允许变形）', () => {
    const files = readdirSync(distDir).filter((f) => f.endsWith('.cjs') && f !== 'index.cjs')
    const indexKeys = Object.keys(require_(join(distDir, 'index.cjs')) as object).sort()

    const union = new Set<string>()
    for (const file of files) {
      for (const key of Object.keys(require_(join(distDir, file)) as object)) union.add(key)
    }

    expect(indexKeys).toEqual([...union].sort())
  })

  it('index.cjs 的键集 = src/index.ts 的运行时导出集（通配 barrel 不许偏离公共 API）', async () => {
    const indexKeys = Object.keys(require_(join(distDir, 'index.cjs')) as object).sort()
    // vitest 直接转译 TS：拿到的就是 `src/index.ts` 的**运行时**导出集（`export type` 不出现）。
    // 与上面「并集」断言分工：那条抓产物漂移，这条抓 barrel 与公共 API 的偏离。
    const sourceKeys = Object.keys(await import('../src/index.ts')).sort()
    expect(indexKeys).toEqual(sourceKeys)
  })
})

/**
 * ESM 产物形状门禁（P0：`exports.import` 从 src/*.ts 改为 dist/*.js 之后新增）。
 *
 * 守的是「CJS 绿、ESM 死」这一类只在 `import()` 消费者/`pnpm deploy` 场景暴露的失败：
 * 产物缺失、`export { default as x }` 变形、barrel 键集漂移。用**真实 `import()`** 逐个加载，
 * 因为 cjs-module-lexer 那套静态键检测对 ESM 不适用，能证明门户可用的只有解析器自己。
 */
describe('dist 产物形状（ESM）', () => {
  const importDist = async (file: string): Promise<Record<string, unknown>> =>
    (await import(pathToFileURL(join(distDir, file)).href)) as Record<string, unknown>

  it('每个 dist/*.js 都能被 `import()` 加载，且不含 default（禁止 default 导出的契约）', async () => {
    const files = readdirSync(distDir).filter((f) => f.endsWith('.js'))
    expect(files.length, 'dist 里没有任何 .js 产物').toBeGreaterThan(0)

    for (const file of files) {
      const mod = await importDist(file)
      if (
        !TYPE_ONLY_MODULES.includes(
          file.slice(0, -'.js'.length) as (typeof TYPE_ONLY_MODULES)[number],
        )
      )
        expect(Object.keys(mod).length, `${file} 没有任何导出`).toBeGreaterThan(0)
      expect(
        Object.hasOwn(mod, 'default'),
        `${file} 出现了 default 导出（tsdown 的 export { default as x } 不会 unwrap）`,
      ).toBe(false)
    }
  })

  it('空产物名单（ESM）恰好是纯类型模块（与 CJS 同一张名单）', async () => {
    const files = readdirSync(distDir).filter((f) => f.endsWith('.js'))
    const empty: string[] = []
    for (const file of files) {
      if (Object.keys(await importDist(file)).length === 0) empty.push(file.slice(0, -'.js'.length))
    }
    expect(empty.sort()).toEqual([...TYPE_ONLY_MODULES].sort())
  })

  it('index.js 的键集 = 所有子模块键集的并集（ESM barrel 语义）', async () => {
    const files = readdirSync(distDir).filter((f) => f.endsWith('.js') && f !== 'index.js')
    const indexKeys = Object.keys(await importDist('index.js')).sort()

    const union = new Set<string>()
    for (const file of files) {
      for (const key of Object.keys(await importDist(file))) union.add(key)
    }

    expect(indexKeys).toEqual([...union].sort())
  })

  it('index.js 的键集 = src/index.ts 的运行时导出集（选择性 barrel 不许偏离公共 API）', async () => {
    const indexKeys = Object.keys(await importDist('index.js')).sort()
    // ESM 产物由 tsdown 从 `src/index.ts` 生成；这条与 CJS 那条同判据（M4 §2.1），
    // 差别只在产物形态 —— CJS 是通配聚合，ESM 是选择性 barrel，两边都不能偏离源入口。
    const sourceKeys = Object.keys(await import('../src/index.ts')).sort()
    expect(indexKeys).toEqual(sourceKeys)
  })

  it('子路径 ESM 入口（dist/<module>.js）可直接 import 且具名导出可用', async () => {
    const module_ = await importDist('pagination.js')
    expect(typeof module_.FilterOpValues).toBe('object')
    expect(Object.keys(module_.FilterOpValues as object).length).toBeGreaterThan(0)
  })
})

/**
 * 双格式产物形状门禁（`exports.import` 从 src/*.ts 改为 dist/*.js 之后新增）。
 *
 * 守的是「CJS 绿、ESM 死」这一类只在 `import()` 消费者/`pnpm deploy` 场景暴露的失败：
 * 产物缺失、`export { default as x }` 变形、入口键集漂移。用**真实 `import()`** 逐个加载，
 * 因为静态键检测对 ESM 不适用，能证明门户可用的只有解析器自己。
 *
 * 读的是**真实产物**。构建由 turbo 图保证：本包 `turbo.json` 给 `test` 配了
 * `dependsOn: ["^build", "build"]`，`turbo run test` 会先构建本包再跑用例。
 */
import { existsSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const require_ = createRequire(import.meta.url)
const distDir = join(import.meta.dirname, '..', 'dist')

/** 纯类型模块名单：本包公共模块全部有运行时导出，留空并钉住「空集合 = 空名单」。 */
const TYPE_ONLY_MODULES: readonly string[] = []

const importDist = async (file: string): Promise<Record<string, unknown>> =>
  (await import(pathToFileURL(join(distDir, file)).href)) as Record<string, unknown>

describe('dist 产物形状（CJS）', () => {
  it('dist 存在（前置条件：build 已跑）', () => {
    expect(existsSync(distDir), 'dist 不存在：先跑 pnpm --filter @walnut/utils build').toBe(true)
  })

  it('每个 dist/*.cjs 都有具名导出，且不含 default', () => {
    const files = readdirSync(distDir).filter((f) => f.endsWith('.cjs'))
    expect(files.length, 'dist 里没有任何 .cjs 产物').toBeGreaterThan(0)

    for (const file of files) {
      const mod = require_(join(distDir, file)) as Record<string, unknown>
      expect(Object.keys(mod).length, `${file} 没有任何导出`).toBeGreaterThan(0)
      expect(Object.hasOwn(mod, 'default'), `${file} 出现了 default 导出`).toBe(false)
    }
  })
})

describe('dist 产物形状（ESM）', () => {
  it('每个 dist/*.js 都能被 `import()` 加载，且不含 default', async () => {
    const files = readdirSync(distDir).filter((f) => f.endsWith('.js'))
    expect(files.length, 'dist 里没有任何 .js 产物').toBeGreaterThan(0)

    for (const file of files) {
      const mod = await importDist(file)
      expect(Object.keys(mod).length, `${file} 没有任何导出`).toBeGreaterThan(0)
      expect(Object.hasOwn(mod, 'default'), `${file} 出现了 default 导出`).toBe(false)
    }
  })

  it('空产物名单（ESM）恰好是纯类型模块（本包应为空）', async () => {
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

  it('子路径 ESM 入口（dist/sign-raw.js）可直接 import，且只保留 v2 canonical（v1 buildSignRaw 已删）', async () => {
    const module_ = await importDist('sign-raw.js')
    expect(typeof module_.buildSignV2Raw).toBe('function')
    expect(typeof module_.splitPathAndQuery).toBe('function')
    expect(Object.hasOwn(module_, 'buildSignRaw')).toBe(false)

    const index = await importDist('index.js')
    expect(Object.hasOwn(index, 'buildSignRaw')).toBe(false)
    expect(Object.hasOwn(index, 'SignRawParts')).toBe(false)
  })
})

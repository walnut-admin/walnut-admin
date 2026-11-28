/**
 * 首屏载荷预算门禁的用例。
 *
 * 判据是「产物事实」，所以用例在**临时目录**里造小产物（不碰仓库里的 `apps/admin/dist`）：
 * ① 入口 / modulepreload 的抽取（属性顺序不固定）；
 * ② 静态 import 的 BFS（动态 import 不许进初始闭包）；
 * ③ 预算与 sourcemap 两条 finding 都要能证明自己会红；
 * ④ 产物缺失报 `PreconditionError`（退出码 2 的形态），不是「通过」。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { PreconditionError } from '../../lib/errors.ts'
import {
  collectBundleResult,
  entryUrlsOfHtml,
  INITIAL_JS_GZIP_BUDGET_BYTES,
  initialClosure,
  staticImportsOf,
} from '../check-bundle-budget.ts'

const dirs: string[] = []

/** 造一份临时产物；返回目录绝对路径 */
function makeDist(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'walnut-bundle-'))
  dirs.push(dir)
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const HTML = [
  '<!doctype html>',
  '<html><head>',
  '<link rel="stylesheet" href="/static/css/style.css">',
  '<script type="module" crossorigin src="/static/js/index.js"></script>',
  '<link rel="modulepreload" href="/static/js/preload.js">',
  '<link crossorigin rel="modulepreload" href="/static/js/other.js">',
  '<script src="/static/js/legacy.js"></script>',
  '</head></html>',
].join('\n')

describe('entryUrlsOfHtml —— 入口与 modulepreload', () => {
  it('只取 type=module 脚本与 modulepreload，且忽略样式 / 普通脚本', () => {
    expect(entryUrlsOfHtml(HTML)).toEqual({
      entries: ['/static/js/index.js'],
      preloads: ['/static/js/preload.js', '/static/js/other.js'],
    })
  })

  it('属性顺序变化不影响抽取（rel 在 href 前、type 在 src 前）', () => {
    const html =
      '<script src="/a.js" type="module"></script><link href="/b.js" rel="modulepreload">'
    expect(entryUrlsOfHtml(html)).toEqual({ entries: ['/a.js'], preloads: ['/b.js'] })
  })

  it('非 JS 的 preload（字体 / 图片）不进闭包', () => {
    expect(entryUrlsOfHtml('<link rel="modulepreload" href="/font.woff2">').preloads).toEqual([])
  })
})

describe('staticImportsOf —— 只认静态 import / export-from', () => {
  it('minified 产物里的三种静态形态都能取到', () => {
    const code =
      'import{a as b}from"./a.js";export{c}from"./c.js";import"./side.js";' +
      'const x=import("./lazy.js");const y=require("./req.js");import.meta.url;'
    expect(staticImportsOf(code)).toEqual(['./a.js', './c.js', './side.js'])
  })

  it('动态 import 与 require 不算首屏静态边', () => {
    expect(staticImportsOf('const x=()=>import("./lazy.js");require("./req.js")')).toEqual([])
  })
})

describe('initialClosure —— 沿静态 import 做 BFS', () => {
  it('入口 + preload 出发，静态依赖进闭包，动态依赖不进', () => {
    const dir = makeDist({
      'index.html': HTML,
      'static/js/index.js': 'import "./shared.js";const lazy=()=>import("./lazy.js")',
      'static/js/preload.js': 'export { x } from "./pre.js"',
      'static/js/shared.js': 'import "./dep.js"',
      'static/js/dep.js': '',
      'static/js/pre.js': '',
      'static/js/lazy.js': '',
      'static/js/legacy.js': '',
      'static/js/other.js': '',
    })
    const urls = entryUrlsOfHtml(HTML)
    const closure = initialClosure(dir, urls).map((file) =>
      file.slice(dir.length + 1).replaceAll('\\', '/'),
    )
    expect(closure.sort()).toEqual([
      'static/js/dep.js',
      'static/js/index.js',
      'static/js/other.js',
      'static/js/pre.js',
      'static/js/preload.js',
      'static/js/shared.js',
    ])
    expect(closure).not.toContain('static/js/lazy.js')
  })
})

describe('collectBundleResult —— 预算与 sourcemap', () => {
  const baseFiles = {
    'index.html': HTML,
    'static/js/index.js': 'import "./shared.js"',
    'static/js/shared.js': `// ${'x'.repeat(4096)}`,
    'static/js/preload.js': '',
    'static/js/other.js': '',
    'static/js/legacy.js': '',
  }

  it('预算内且无 .map ⇒ 0 findings，top 5 按 gz 降序', () => {
    const dir = makeDist(baseFiles)
    const result = collectBundleResult(dir)
    expect(result.findings).toEqual([])
    expect(result.stats.sourceMaps).toEqual([])
    expect(result.stats.totalGzipBytes).toBeGreaterThan(0)
    expect(result.stats.totalGzipBytes).toBeLessThanOrEqual(INITIAL_JS_GZIP_BUDGET_BYTES)
    expect(result.stats.top.length).toBeGreaterThan(0)
    const sizes = result.stats.top.map((chunk) => chunk.gzipBytes)
    expect(sizes).toEqual([...sizes].sort((a, b) => b - a))
    expect(result.stats.top[0]?.file).toBe('static/js/shared.js')
  })

  it('预算被突破 ⇒ bundle-budget finding（用例注入小预算，不改生产常量）', () => {
    const dir = makeDist(baseFiles)
    const result = collectBundleResult(dir, 8)
    expect(result.findings.map((finding) => finding.rule)).toContain('bundle-budget')
    expect(result.findings[0]?.detail).toContain('超出')
    expect(result.stats.budgetBytes).toBe(8)
  })

  it('.map 残留 ⇒ sourcemap finding（哪怕预算内）', () => {
    const dir = makeDist({
      ...baseFiles,
      'static/js/shared.js.map': '{"version":3}',
      'static/js/app.js.map': '{"version":3}',
    })
    const result = collectBundleResult(dir)
    const finding = result.findings.find((item) => item.rule === 'sourcemap')
    expect(finding).toBeDefined()
    expect(finding?.detail).toContain('2 个 .map 文件')
    expect(finding?.detail).toContain('filesToDeleteAfterUpload')
    expect(result.stats.sourceMaps).toEqual(['static/js/app.js.map', 'static/js/shared.js.map'])
  })

  it('dist 里没有 index.html ⇒ PreconditionError（不是通过）', () => {
    const dir = makeDist({ 'static/js/index.js': '' })
    expect(() => collectBundleResult(dir)).toThrow(PreconditionError)
  })

  it('index.html 里没有 type=module 入口 ⇒ PreconditionError（拒绝把空扫描面当绿灯）', () => {
    const dir = makeDist({ 'index.html': '<script src="/x.js"></script>' })
    expect(() => collectBundleResult(dir)).toThrow(PreconditionError)
  })
})

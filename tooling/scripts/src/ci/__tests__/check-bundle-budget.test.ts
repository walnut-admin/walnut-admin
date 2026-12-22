/**
 * 首屏载荷预算门禁的用例。
 *
 * 判据是「产物事实」，所以用例在**临时目录**里造小产物（不碰仓库里的 `apps/admin/dist`）：
 * ① 入口 / modulepreload 的抽取（属性顺序不固定）；
 * ② 静态 import 的 BFS（动态 import 不许进初始闭包）；
 * ③ 登录页闭包 = 入口闭包 ∪ 登录 chunk 的静态闭包（登录 chunk 靠内容标记定位）；
 * ④ 四条 finding（入口预算 / 登录预算 / 重依赖黑名单 / sourcemap）都要能证明自己会红；
 * ⑤ 产物缺失、标记表过期报 `PreconditionError`（退出码 2 的形态），不是「通过」。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { PreconditionError } from '../../lib/errors.ts'
import {
  collectBundleResult,
  entryUrlsOfHtml,
  findLoginChunk,
  INITIAL_JS_GZIP_BUDGET_BYTES,
  initialClosure,
  LOGIN_JS_GZIP_BUDGET_BYTES,
  normalizeChunkName,
  parseBundleArgs,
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

/** 登录视图 chunk 的内容（两个标记都要在；另外静态 import 一个表单 chunk） */
const LOGIN_CHUNK =
  'const beian="https://beian.miit.gov.cn/";const id="untyper1";import "./login-form.js";'
const LOGIN_CHUNK_FILE = 'static/js/auth-AbCdEf12.js'

const baseFiles: Record<string, string> = {
  'index.html': HTML,
  'static/js/index.js': 'import "./shared.js"',
  'static/js/shared.js': `// ${'x'.repeat(4096)}`,
  'static/js/preload.js': '',
  'static/js/other.js': '',
  'static/js/legacy.js': '',
  [LOGIN_CHUNK_FILE]: LOGIN_CHUNK,
  'static/js/login-form.js': 'export const form = 1',
}

/** 所有用例都用这条最小黑名单（生产常量另有 16 项，用例不该被它绑定） */
const DEMO_PACKAGES = [{ pkg: 'demo-heavy', chunk: 'vendor-demo.js' }]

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
      ...baseFiles,
      'static/js/index.js': 'import "./shared.js";const lazy=()=>import("./lazy.js")',
      'static/js/preload.js': 'export { x } from "./pre.js"',
      'static/js/shared.js': 'import "./dep.js"',
      'static/js/dep.js': '',
      'static/js/pre.js': '',
      'static/js/lazy.js': '',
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
    expect(closure).not.toContain(LOGIN_CHUNK_FILE)
  })
})

describe('normalizeChunkName —— 去 hash 归一化', () => {
  it('去掉 8 位 hash；不带 hash 的原样返回', () => {
    expect(normalizeChunkName('static/js/vendor-phone-fNq16ToR.js')).toBe('vendor-phone.js')
    expect(normalizeChunkName('static/js/auth-AbCdEf12.js')).toBe('auth.js')
    expect(normalizeChunkName('static/js/index.js')).toBe('index.js')
  })

  it('chunk 名里本身就带短段时不误伤', () => {
    expect(normalizeChunkName('static/js/vendor-echarts-B5javtkl.js')).toBe('vendor-echarts.js')
    expect(normalizeChunkName('static/js/vendor-hljs-languages-CuRew5BL.js')).toBe(
      'vendor-hljs-languages.js',
    )
    expect(normalizeChunkName('static/js/vendor-tinymce-D-TgUzXn.js')).toBe('vendor-tinymce.js')
  })
})

describe('findLoginChunk —— 用内容标记定位登录视图 chunk', () => {
  it('标记全中的唯一 chunk 就是登录 chunk', () => {
    const dir = makeDist(baseFiles)
    expect(findLoginChunk(dir, Object.keys(baseFiles))).toBe(LOGIN_CHUNK_FILE)
  })

  it('标记缺失 ⇒ PreconditionError（提示同步 LOGIN_CHUNK_MARKERS）', () => {
    const dir = makeDist({ ...baseFiles, [LOGIN_CHUNK_FILE]: 'const x=1' })
    expect(() => findLoginChunk(dir, Object.keys(baseFiles))).toThrow(PreconditionError)
    expect(() => findLoginChunk(dir, Object.keys(baseFiles))).toThrow(/LOGIN_CHUNK_MARKERS/)
  })

  it('多个候选且没有 auth.js ⇒ PreconditionError（拒绝在歧义上继续算）', () => {
    const extra = {
      'static/js/other-view-ZZZZZZZZ.js': LOGIN_CHUNK,
      'static/js/another-view-YYYYYYYY.js': LOGIN_CHUNK,
    }
    const dir = makeDist({ ...baseFiles, [LOGIN_CHUNK_FILE]: 'const x=1', ...extra })
    const files = [...Object.keys(baseFiles), ...Object.keys(extra)]
    expect(() => findLoginChunk(dir, files)).toThrow(/定位不唯一/)
  })
})

describe('collectBundleResult —— 登录页闭包与三条判据', () => {
  it('预算内 + 黑名单在闭包外 + 无 .map ⇒ 0 findings；登录闭包含登录 chunk 与它的静态依赖', () => {
    const dir = makeDist({
      ...baseFiles,
      'static/js/vendor-demo-AbCdEf12.js': 'export const demo=1',
    })
    const result = collectBundleResult(dir, { packages: DEMO_PACKAGES })
    expect(result.findings).toEqual([])
    expect(result.stats.totalGzipBytes).toBeLessThanOrEqual(INITIAL_JS_GZIP_BUDGET_BYTES)
    expect(result.stats.login.totalGzipBytes).toBeLessThanOrEqual(LOGIN_JS_GZIP_BUDGET_BYTES)
    expect(result.stats.login.chunk).toBe(LOGIN_CHUNK_FILE)
    expect(result.stats.login.added.map((chunk) => chunk.file)).toEqual([
      LOGIN_CHUNK_FILE,
      'static/js/login-form.js',
    ])
    expect(result.stats.login.totalGzipBytes).toBeGreaterThan(result.stats.totalGzipBytes)
    expect(result.stats.packages[0]).toMatchObject({
      pkg: 'demo-heavy',
      inInitial: false,
      inLogin: false,
      files: ['static/js/vendor-demo-AbCdEf12.js'],
    })
  })

  it('登录 chunk 的**动态** import 不进登录闭包', () => {
    const dir = makeDist({
      ...baseFiles,
      [LOGIN_CHUNK_FILE]: `${LOGIN_CHUNK};const lazy=()=>import("./lazy-only.js")`,
      'static/js/lazy-only.js': `// ${'y'.repeat(2048)}`,
    })
    const result = collectBundleResult(dir, { packages: DEMO_PACKAGES })
    expect(result.stats.login.added.map((chunk) => chunk.file)).not.toContain(
      'static/js/lazy-only.js',
    )
  })

  it('入口预算被突破 ⇒ bundle-budget（用例注入小预算，不改生产常量）', () => {
    const dir = makeDist(baseFiles)
    const result = collectBundleResult(dir, { initialBudgetBytes: 8, packages: DEMO_PACKAGES })
    expect(result.findings.map((finding) => finding.rule)).toContain('bundle-budget')
    expect(result.findings[0]?.detail).toContain('超出')
    expect(result.stats.budgetBytes).toBe(8)
  })

  it('登录预算被突破（入口没超）⇒ login-budget', () => {
    const dir = makeDist(baseFiles)
    const entryOnly = collectBundleResult(dir, { packages: DEMO_PACKAGES })
    const loginBudget = entryOnly.stats.totalGzipBytes // 登录闭包必然比它大
    const result = collectBundleResult(dir, {
      initialBudgetBytes: INITIAL_JS_GZIP_BUDGET_BYTES,
      loginBudgetBytes: loginBudget,
      packages: DEMO_PACKAGES,
    })
    const rules = result.findings.map((finding) => finding.rule)
    expect(rules).toContain('login-budget')
    expect(rules).not.toContain('bundle-budget')
    expect(result.stats.login.budgetBytes).toBe(loginBudget)
  })

  it('黑名单包的 chunk 进了入口闭包 ⇒ heavy-package 红', () => {
    const dir = makeDist({
      ...baseFiles,
      'static/js/index.js': 'import "./vendor-demo-AbCdEf12.js"',
      'static/js/vendor-demo-AbCdEf12.js': 'export const demo=1',
    })
    const result = collectBundleResult(dir, { packages: DEMO_PACKAGES })
    const finding = result.findings.find((item) => item.rule === 'heavy-package')
    expect(finding?.detail).toContain('入口闭包')
    expect(finding?.detail).toContain('demo-heavy')
    expect(result.stats.packages[0]?.inInitial).toBe(true)
  })

  it('非 loginOnly 的包出现在登录闭包 ⇒ heavy-package 红', () => {
    const dir = makeDist({
      ...baseFiles,
      [LOGIN_CHUNK_FILE]: `${LOGIN_CHUNK};import "./vendor-demo-AbCdEf12.js"`,
      'static/js/vendor-demo-AbCdEf12.js': 'export const demo=1',
    })
    const result = collectBundleResult(dir, { packages: DEMO_PACKAGES })
    const finding = result.findings.find((item) => item.rule === 'heavy-package')
    expect(finding?.detail).toContain('登录闭包')
    expect(result.stats.packages[0]).toMatchObject({ inInitial: false, inLogin: true })
  })

  it('loginOnly 的包只出现在登录闭包 ⇒ 绿（登录页自己的依赖）', () => {
    const dir = makeDist({
      ...baseFiles,
      [LOGIN_CHUNK_FILE]: `${LOGIN_CHUNK};import "./vendor-demo-AbCdEf12.js"`,
      'static/js/vendor-demo-AbCdEf12.js': 'export const demo=1',
    })
    const result = collectBundleResult(dir, {
      packages: [{ pkg: 'demo-heavy', chunk: 'vendor-demo.js', loginOnly: true }],
    })
    expect(result.findings).toEqual([])
    expect(result.stats.packages[0]).toMatchObject({ loginOnly: true, inLogin: true })
  })

  it('黑名单包在产物里没有专属 chunk ⇒ heavy-package-missing（组被删 / 包已不用）', () => {
    const dir = makeDist(baseFiles)
    const result = collectBundleResult(dir, { packages: DEMO_PACKAGES })
    const finding = result.findings.find((item) => item.rule === 'heavy-package-missing')
    expect(finding?.detail).toContain('vendor-demo.js')
    expect(finding?.detail).toContain('LAZY_VENDOR_GROUPS')
  })

  it('.map 残留 ⇒ sourcemap finding（哪怕预算内）', () => {
    const dir = makeDist({
      ...baseFiles,
      'static/js/vendor-demo-AbCdEf12.js': 'export const demo=1',
      'static/js/shared.js.map': '{"version":3}',
      'static/js/app.js.map': '{"version":3}',
    })
    const result = collectBundleResult(dir, { packages: DEMO_PACKAGES })
    const finding = result.findings.find((item) => item.rule === 'sourcemap')
    expect(finding).toBeDefined()
    expect(finding?.detail).toContain('2 个 .map 文件')
    expect(finding?.detail).toContain('sourcemap')
    expect(finding?.detail).toContain('公开产物')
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

describe('parseBundleArgs —— CLI 参数', () => {
  it('缺省：判定模式、产物目录走默认', () => {
    expect(parseBundleArgs([])).toEqual({ report: false })
  })

  it('--report 与位置参数都能解析', () => {
    expect(parseBundleArgs(['--report', 'apps/admin/dist-stage'])).toEqual({
      report: true,
      distDir: 'apps/admin/dist-stage',
    })
  })

  it('未知参数 ⇒ PreconditionError（别把打错的 flag 当目录）', () => {
    expect(() => parseBundleArgs(['--reprot'])).toThrow(PreconditionError)
  })

  it('给了两个目录 ⇒ PreconditionError', () => {
    expect(() => parseBundleArgs(['a', 'b'])).toThrow(/一个/)
  })
})

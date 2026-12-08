import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// 四层 `../` 回到 apps/server/：apps/api/test/architecture → test → api → apps → server。
import {
  checkAssets,
  checkBuildOutput,
  checkEntries,
  checkEntryEsmSyntax,
  checkEsmSpecifiers,
  checkLibArtifacts,
  checkPackageType,
  collectAliasLeaks,
  extractRelativeSpecifiers,
  hasEsmExtension,
  readLibNamesFromTsconfig,
  REQUIRED_ASSETS,
  REQUIRED_ENTRIES,
} from '../../../../infra/scripts/verify-build-assets'

// 构建后断言的逻辑单测（脚本本体在 infra/scripts/，cli 入口 main() 不在此测）。
// 钉五组契约：
//   1. 静态资产：全就位 → 空数组；缺一个 → 只报缺的那个；
//   2. 入口与 lib 产物：清单里的文件缺了就报；
//   3. lib 清单由根 tsconfig paths 推出（不另手抄一份）；
//   4. 产物里残留 `require('@/…')` / `require('@walnut-server/…')` 必须被抓到；
//   5. ESM 三判据（package type / 相对 specifier 扩展名 / 入口 ESM 语法）由
//      checkBuildOutput 接线，构建末尾必跑。

let root: string
let tsconfigPath: string
let packageJsonPath: string
let fixtureCount = 0

const LIB_NAMES = ['bar', 'foo'] as const

beforeEach(() => {
  fixtureCount += 1
  root = join(tmpdir(), `verify-assets-spec-${process.pid}-${fixtureCount}`)
  mkdirSync(root, { recursive: true })

  for (const asset of REQUIRED_ASSETS) {
    mkdirSync(join(root, asset, '..'), { recursive: true })
    writeFileSync(join(root, asset), 'x')
  }

  // P1 起默认构建是 ESM：入口写成 ESM 形态，CJS 形态由 checkEntryEsmSyntax 的用例单独构造。
  for (const entry of REQUIRED_ENTRIES) {
    mkdirSync(join(root, entry, '..'), { recursive: true })
    writeFileSync(join(root, entry), "import { x } from './dep.js'\nexport const main = x\n")
  }

  for (const lib of LIB_NAMES) {
    mkdirSync(join(root, 'libs', lib, 'src'), { recursive: true })
    writeFileSync(join(root, 'libs', lib, 'src', 'index.js'), 'export const x = 1\n')
  }

  packageJsonPath = join(root, 'package.json')
  writeFileSync(packageJsonPath, JSON.stringify({ type: 'module' }))

  tsconfigPath = join(root, 'tsconfig.json')
  writeFileSync(
    tsconfigPath,
    JSON.stringify({
      compilerOptions: {
        paths: {
          '@/*': ['./apps/api/src/*'],
          '@walnut-server/bar': ['./libs/bar/src'],
          '@walnut-server/bar/*': ['./libs/bar/src/*'],
          '@walnut-server/foo': ['./libs/foo/src'],
          '@walnut-server/foo/*': ['./libs/foo/src/*'],
        },
      },
    }),
  )
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('verify-build-assets', () => {
  it('资产全就位 → 空数组', () => {
    expect(checkAssets(root)).toEqual([])
  })

  it('缺一个资产 → 只报缺的那个（不误报其余）', () => {
    rmSync(join(root, 'apps/api/src/public/favicon.ico'))
    expect(checkAssets(root)).toEqual(['apps/api/src/public/favicon.ico'])
  })

  it('根目录不存在 → 全量缺失', () => {
    expect(checkAssets(join(root, '__nope__'))).toEqual([...REQUIRED_ASSETS])
  })

  it('清单必须覆盖 healthcheck 依赖的静态资产（demo.png / favicon.ico）', () => {
    expect(REQUIRED_ASSETS).toContain('apps/api/src/public/images/demo.png')
    expect(REQUIRED_ASSETS).toContain('apps/api/src/public/favicon.ico')
  })

  it('构建入口全就位 → 空数组；删掉 worker 入口 → 只报它', () => {
    expect(checkEntries(root)).toEqual([])
    rmSync(join(root, 'apps/worker/src/main.js'))
    expect(checkEntries(root)).toEqual(['apps/worker/src/main.js'])
  })

  it('lib 清单由 tsconfig paths 推出（含 /* 变体归并、去重、排序）', () => {
    expect(readLibNamesFromTsconfig(tsconfigPath)).toEqual(['bar', 'foo'])
  })

  it('lib 产物入口：全就位 → 空数组；缺一个 → 只报那个', () => {
    expect(checkLibArtifacts(root, LIB_NAMES)).toEqual([])
    rmSync(join(root, 'libs/bar/src/index.js'))
    expect(checkLibArtifacts(root, LIB_NAMES)).toEqual(['bar'])
  })

  it('产物里的 require("@/…") / require("@walnut-server/…") 必须被抓到', () => {
    const clean = join(root, 'apps/api/src/app/clean.js')
    mkdirSync(join(root, 'apps/api/src/app'), { recursive: true })
    writeFileSync(clean, 'const x = require("../libs/foo/src")\nconst y = require("zod")\n')

    expect(collectAliasLeaks(root)).toEqual([])

    writeFileSync(clean, 'const x = require("@walnut-server/foo")\n')
    expect(collectAliasLeaks(root)).toEqual(['apps/api/src/app/clean.js'])

    writeFileSync(clean, "const x = require('@/app/app.module')\n")
    expect(collectAliasLeaks(root)).toEqual(['apps/api/src/app/clean.js'])

    writeFileSync(clean, "const x = from '@walnut-server/foo'\n")
    expect(collectAliasLeaks(root)).toEqual(['apps/api/src/app/clean.js'])
  })

  it('node_modules 下的文件不参与别名扫描（第三方包自带的别名不是本仓的问题）', () => {
    const dependency = join(root, 'node_modules/some-dep/index.js')
    mkdirSync(join(root, 'node_modules/some-dep'), { recursive: true })
    writeFileSync(dependency, 'const x = require("@/whatever")\n')

    expect(collectAliasLeaks(root)).toEqual([])
  })

  it('产物里的 minified `from"@/…"`（无空格）也必须被抓到', () => {
    const clean = join(root, 'apps/api/src/app/minified.js')
    mkdirSync(join(root, 'apps/api/src/app'), { recursive: true })
    writeFileSync(clean, 'export{x}from"@/app/app.module"\n')

    expect(collectAliasLeaks(root)).toEqual(['apps/api/src/app/minified.js'])
  })

  it('checkBuildOutput 全绿；任一类问题都并入同一份清单', () => {
    expect(checkBuildOutput(root, tsconfigPath, packageJsonPath)).toEqual([])

    rmSync(join(root, 'apps/api/src/public/favicon.ico'))
    rmSync(join(root, 'apps/worker/src/main.js'))
    rmSync(join(root, 'libs/foo/src/index.js'))
    writeFileSync(packageJsonPath, JSON.stringify({ type: 'commonjs' }))
    writeFileSync(join(root, 'apps/api/src/leak.js'), 'require("@/app/app.module")\n')
    writeFileSync(join(root, 'apps/api/src/no-ext.js'), "import './dep'\n")

    const problems = checkBuildOutput(root, tsconfigPath, packageJsonPath)
    expect(problems).toContain('缺少必需资产：apps/api/src/public/favicon.ico')
    expect(problems).toContain('缺少构建入口：apps/worker/src/main.js')
    expect(problems).toContain('缺少 lib 产物入口：libs/foo/src/index.js')
    expect(problems).toContain('产物仍含未改写的编译期别名导入：apps/api/src/leak.js')
    expect(problems.join('\n')).toContain('ESM 相对导入缺少扩展名')
    expect(problems.join('\n')).toContain('package.json 的 type 必须是 "module"')
  })
})

// ESM 产物门禁的纯逻辑与单测。P1 起由 checkBuildOutput 接线到 build 末尾
// （聚合用例见上面的 checkBuildOutput 两条）。
describe('产物级 ESM 门禁（P1 已接线）', () => {
  const writeDist = (file: string, content: string): void => {
    mkdirSync(join(root, file, '..'), { recursive: true })
    writeFileSync(join(root, file), content)
  }

  it('hasEsmExtension：只认 Node ESM 可解析的扩展名；目录 / 无扩展名 / .ts 都不行', () => {
    for (const specifier of ['./x.js', './x.mjs', './x.cjs', './x.json', './x.node'])
      expect(hasEsmExtension(specifier), specifier).toBe(true)
    for (const specifier of ['./x', './dir/', './x.ts', '../y'])
      expect(hasEsmExtension(specifier), specifier).toBe(false)
  })

  it('extractRelativeSpecifiers：静态 / re-export / 副作用 / dynamic 都收，裸包跳过', () => {
    const source = [
      "import { a } from './a.js'",
      "export { b } from '../b.js'",
      "import './side-effect.js'",
      "const c = await import('./c.js')",
      "import lodash from 'lodash'",
      "import fs from 'node:fs'",
    ].join('\n')

    expect(extractRelativeSpecifiers(source).sort()).toEqual([
      '../b.js',
      './a.js',
      './c.js',
      './side-effect.js',
    ])
  })

  it('clean 产物 → 空数组', () => {
    writeDist('apps/api/src/app/clean.js', "import './dep.js'\nexport { x } from '../x.mjs'\n")
    expect(checkEsmSpecifiers(root)).toEqual([])
  })

  it('无扩展名相对导入 → 报错（Node ESM 不做扩展名补全）', () => {
    writeDist('apps/api/src/app/no-ext.js', "import './dep'\n")
    const problems = checkEsmSpecifiers(root)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('缺少扩展名')
    expect(problems[0]).toContain('apps/api/src/app/no-ext.js -> ./dep')
  })

  it('目录导入（以 / 结尾）→ 报「目录导入不可解析」', () => {
    writeDist('apps/api/src/app/dir.js', "export * from './dir/'\n")
    const problems = checkEsmSpecifiers(root)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('目录导入不可解析')
    expect(problems[0]).toContain('./dir/')
  })

  it('minified 形态（from"./dep" / import("./dep")）同样被抓', () => {
    writeDist('apps/api/src/app/min.js', 'export{x}from"./dep"\nconst y=await import("./other")\n')
    const problems = checkEsmSpecifiers(root)
    expect(problems).toHaveLength(2)
    expect(problems.join('\n')).toContain('./dep')
    expect(problems.join('\n')).toContain('./other')
  })

  it('public/** 豁免（静态资源目录不参与 ESM specifier 扫描）', () => {
    writeDist('apps/api/src/public/bundle.js', "import './no-extension'\n")
    expect(checkEsmSpecifiers(root)).toEqual([])
  })

  it('checkPackageType：type=module 通过；commonjs / 缺文件都报', () => {
    const manifest = join(root, 'package.json')
    writeFileSync(manifest, JSON.stringify({ type: 'module' }))
    expect(checkPackageType(manifest)).toEqual([])

    writeFileSync(manifest, JSON.stringify({ type: 'commonjs' }))
    expect(checkPackageType(manifest)[0]).toContain('必须是 "module"')

    expect(checkPackageType(join(root, '__missing__.json'))[0]).toContain('缺少 package.json')
  })

  it('checkEntryEsmSyntax：CJS 入口报错；换成 ESM 后全绿；缺入口也报', () => {
    // beforeEach 的入口是 ESM；这里先换成 CJS（`exports.x = 1`）：既没有 import/export，
    // 也残留 CJS 语法
    for (const entry of REQUIRED_ENTRIES) writeDist(entry, 'exports.x = 1\n')

    const problems = checkEntryEsmSyntax(root)
    // 数量跟着 REQUIRED_ENTRIES 走（加迁移入口时不该再挂一条只看数字的断言）
    expect(problems.filter((problem) => problem.includes('残留 CJS 语法'))).toHaveLength(
      REQUIRED_ENTRIES.length,
    )
    expect(problems.filter((problem) => problem.includes('不是 ESM 语法'))).toHaveLength(
      REQUIRED_ENTRIES.length,
    )

    for (const entry of REQUIRED_ENTRIES)
      writeDist(entry, "import { x } from './dep.js'\nexport const main = x\n")
    expect(checkEntryEsmSyntax(root)).toEqual([])

    expect(checkEntryEsmSyntax(root, ['apps/api/src/__missing__.js'])).toEqual([
      '缺少构建入口：apps/api/src/__missing__.js',
    ])
  })
})
